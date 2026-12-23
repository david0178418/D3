import { z } from "zod"
import { rowSchema, type ViewPath, type AppInput } from "../applications"
import { AuthError, call, RequestDenied } from "./api"

export type Invitation = { id: string; code: string }

export const inputsSchema = z.array(
	z.strictObject({
		name: z.string(),
		writable: z.boolean(),
		error: z.string().optional(),
		// Read-only image records may exceed the editable string limit.
		rows: z.array(
			rowSchema.extend({ values: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])) }),
		),
	}),
)
const results = z.array(
	z.object({
		index: z.int().nonnegative(),
		version: z.string(),
		inputs: inputsSchema.optional(),
		error: z.string().optional(),
	}),
)

type Watch = {
	path: ViewPath
	seen: string
	receive: (inputs?: AppInput[], error?: string) => void
	connection: (offline: boolean) => void
}

// Multiplex nested views so they cannot exhaust the browser's connections
// to the desktop and starve writes. Each invitation has an independent feed.
const feeds = new Map<string, ReturnType<typeof feed>>()
const feed = function (guest?: Invitation) {
	const watches = new Set<Watch>()
	let active: AbortController | undefined
	let timer: number | undefined
	const poll = async function () {
		const controller = new AbortController()
		active = controller
		const batch = Array.from(watches).slice(0, 64)
		const paths = batch.map(({ path, seen }) => ({ path, seen }))
		let delay = 0
		try {
			const response = await call(
				guest ? "/guest/changes" : "/changes",
				guest ? { ...guest, watches: paths } : paths,
				AbortSignal.any([controller.signal, AbortSignal.timeout(18000)]),
			)
			if (controller.signal.aborted) return
			const updates = results.parse(response)
			for (const watch of batch) watch.connection(false)
			for (const change of updates) {
				const watch = batch[change.index]
				if (!watch) continue
				watch.seen = change.version
				watch.receive(change.inputs, change.error)
			}
		} catch (error) {
			if (controller.signal.aborted) return
			delay = 1200
			for (const watch of batch) {
				if (error instanceof RequestDenied || error instanceof AuthError) {
					watch.seen = ""
					watch.receive(undefined, error.message || "Access revoked.")
				} else watch.connection(true)
			}
		} finally {
			if (!controller.signal.aborted) {
				for (const watch of batch) {
					watches.delete(watch)
					watches.add(watch)
				}
				timer = window.setTimeout(poll, delay)
			}
		}
	}
	const restart = function () {
		active?.abort()
		clearTimeout(timer)
		if (watches.size) timer = window.setTimeout(poll)
	}
	return { watches, restart }
}

export const subscribe = function (guest: Invitation | undefined, watch: Watch) {
	const key = JSON.stringify(guest) ?? "owner"
	const channel = feeds.get(key) ?? feed(guest)
	feeds.set(key, channel)
	channel.watches.add(watch)
	channel.restart()
	return {
		refresh() {
			watch.seen = ""
			channel.restart()
		},
		close() {
			channel.watches.delete(watch)
			channel.restart()
			if (!channel.watches.size) feeds.delete(key)
		},
	}
}
