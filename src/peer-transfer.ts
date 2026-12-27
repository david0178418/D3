import { z } from "zod"
import { Denied } from "./bindings"
import { digest } from "./storage"

// A single history or attachment set can exceed a tunnel's request limit.
// Bound each POST, stage one transfer per sender and verify the complete
// snapshot before it can enter a workspace transaction.
const width = 1_500_000
export const segment = z.strictObject({
	op: z.literal("part"), id: z.uuid(), hash: z.string().length(64),
	index: z.int().nonnegative(), total: z.int().positive(), text: z.string().max(width),
})
type Segment = z.infer<typeof segment>
const remaining = z.strictObject({ next: z.int().positive() })

export const sendPacket = async function <T extends { id: string }>(
	packet: T,
	send: (body: Segment | { op: "exchange"; packet: T }) => Promise<unknown>,
) {
	const text = JSON.stringify(packet)
	if (text.length <= width) return send({ op: "exchange", packet })
	const hash = digest(text)
	const total = Math.ceil(text.length / width)
	let index = 0
	while (index < total) {
		const reply = await send({
			op: "part", id: packet.id, hash, index, total,
			text: text.slice(index * width, (index + 1) * width),
		})
		if (index + 1 === total) return reply
		const { next } = remaining.parse(reply)
		if (next <= index || next >= total) throw new Denied("Invalid transfer progress. Retry synchronization.")
		index = next
	}
}

type Progress = { id: string; hash: string; parts: string[]; expires: number }
export const staging = function () {
	const pending = new Map<string, Progress>()
	const receive = function (peer: string, part: Segment, complete: (packet: unknown) => unknown) {
		let progress = pending.get(peer)
		if (!progress || progress.id !== part.id || progress.hash !== part.hash) {
			progress = { id: part.id, hash: part.hash, parts: [], expires: 0 }
			pending.set(peer, progress)
		}
		progress.expires = Date.now() + 90_000
		const { parts } = progress
		if (part.index > parts.length || part.index >= part.total)
			throw new Denied("Transfer interrupted. Synchronization will restart.")
		if (part.index === parts.length) parts.push(part.text)
		if (parts.length < part.total) return { next: parts.length }
		pending.delete(peer)
		const text = parts.join("")
		if (digest(text) !== part.hash) throw new Denied("Incomplete workspace transfer.")
		return complete(JSON.parse(text))
	}
	return {
		receive,
		prune() {
			for (const [peer, progress] of pending) if (progress.expires <= Date.now()) pending.delete(peer)
		},
		clear: () => pending.clear(),
		busy: () => pending.size > 0,
	}
}
