import { digest } from "./storage"
import { updateNeeded, wire } from "./compatibility"
import { Denied, resourceSource } from "./bindings"
import { credentials, exchangeResult, type Connection, type Delivery } from "./resource-protocol"
import {
	acknowledge,
	addReplica,
	findReplica,
	nextDelivery,
	refreshReplica,
	removeReplica,
	resolveSync,
} from "./replica"
import type { Action, State } from "./shared"

const invitation = function (link: string, code: string) {
	const url = URL.parse(link)
	if (
		!url ||
		!(url.protocol === "https:" || (url.protocol === "http:" && url.hostname === "127.0.0.1")) ||
		link !== url.origin + "/" + url.hash ||
		!url.hash.startsWith("#guest=")
	)
		throw new Denied("Use the original D3 sharing link from a trusted HTTPS or loopback address.")
	const input = credentials.safeParse({ id: url.hash.slice(7), code })
	if (!input.success) throw new Denied("Check the invitation link and access code.")
	return { origin: url.origin, ...input.data }
}

const contact = async function (
	{ origin, id, code }: Omit<Connection, "data">,
	signal: AbortSignal,
	options: { write?: Delivery; seen?: string } = {},
) {
	// No ambient credentials, redirect following or arbitrary API paths.
	const response = await fetch(origin + "/guest/resource", {
		method: "POST",
		redirect: "error",
		credentials: "omit",
		headers: { "Content-Type": "application/json", Origin: origin, "X-D3-Views": "1", "X-D3-Protocol": wire },
		body: JSON.stringify({ id, code, ...options }),
		signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]),
	})
	if (!response.ok) {
		await response.body?.cancel()
		if (response.status === 426) throw new Denied(updateNeeded)
		if (response.status >= 500) throw Error("Host unavailable")
		throw new Denied("The owner did not accept the request. Check the invitation or pending changes.")
	}
	const reader = response.body?.getReader()
	if (!reader) throw Error("Missing response")
	const chunks: Uint8Array[] = []
	let size = 0
	while (true) {
		const part = await reader.read()
		if (part.done) break
		size += part.value.byteLength
		if (size > 68_000_000) {
			await reader.cancel()
			throw new Denied("The shared item is too large.")
		}
		chunks.push(part.value)
	}
	const result = exchangeResult.parse(JSON.parse(Buffer.concat(chunks).toString()))
	if (result.status === "ended" && result.id !== id) throw Error("Invalid invitation")
	return result
}

// Namespace remote IDs by origin. A new invitation for the same resource
// can restore a reference without retaining the revoked copy or credentials.
// The backing data and all operation identities are always fresh.
const localViewId = function (origin: string, resourceId?: string, viewId?: string) {
	if (!resourceId) return
	const key = digest(JSON.stringify([origin, resourceId, viewId ?? resourceId]))
	return [
		key.slice(0, 8),
		key.slice(8, 12),
		"8" + key.slice(13, 16),
		"8" + key.slice(17, 20),
		key.slice(20, 32),
	].join("-")
}

type Commit = <T>(update: (draft: State) => T) => T
type Resolution = Extract<Action, { op: "resolveSync" }>

export const synchronize = function (current: () => State, commit: Commit, signal: AbortSignal) {
	const running = new Map<string, Promise<void>>()
	const visit = async function (c: Connection, resolution?: Resolution) {
		const id = c.data
		const local = () => findReplica(current(), id).replica
		const connected = () => !signal.aborted && current().connections?.some((entry) => entry.data === id)
		try {
			// Always recheck access with credentials alone before disclosing a
			// pending edit, even when retrying a previously submitted operation.
			const before = local()
			const reply = await contact(c, signal, { seen: before.seen })
			if (!connected()) return
			if (reply.status === "ended") return commit((draft) => removeReplica(draft, id, reply.reason))
			if (reply.status !== "active" && reply.status !== "unchanged") throw Error("Invalid response")
			if (reply.status === "active")
				commit((draft) => {
					const { app } = findReplica(draft, id)
					// Before view metadata, a received resource used a random local
					// ID. Preserve existing Home and saved references across re-invites.
					if (!app.upstream && reply.resourceId) {
						const key = localViewId(c.origin, reply.resourceId, reply.viewId)
						if (key) {
							draft.legacyViewIds ??= {}
							draft.legacyViewIds[key] ??= app.id
						}
					}
					refreshReplica(draft, id, reply, Date.now())
				})
			else if (!before.online || before.error)
				commit((draft) => {
					const { replica } = findReplica(draft, id)
					replica.online = true
					delete replica.error
				})
			if (local().access !== "edit") return
			if (resolution) commit((draft) => resolveSync(draft, resolution))
			// Keep the worker bounded. New edits may arrive while awaiting an
			// acknowledgement. Skip blocked rows and deliver independent edits.
			for (let i = 0; i < 100 && connected(); i++) {
				const write = nextDelivery(local())
				if (!write) {
					if (local().pending.length || (i === 0 && !resolution)) return
					const latest = await contact(c, signal)
					if (!connected()) return
					if (latest.status === "ended") commit((draft) => removeReplica(draft, id, latest.reason))
					else if (latest.status === "active")
						commit((draft) => refreshReplica(draft, id, latest, Date.now()))
					return
				}
				const result = await contact(c, signal, { write })
				if (!connected()) return
				if (result.status === "ended") return commit((draft) => removeReplica(draft, id, result.reason))
				if (result.status === "active" && result.access === "read")
					return commit((draft) => refreshReplica(draft, id, result, Date.now()))
				if (result.status !== "saved" && result.status !== "conflict") throw Error("Invalid receipt")
				commit((draft) => acknowledge(draft, id, write, result))
			}
		} catch (error) {
			if (!connected()) return
			const message = error instanceof Denied ? error.message : undefined
			if (local().online || local().error !== message)
				commit((draft) => {
					const { replica } = findReplica(draft, id)
					replica.online = false
					replica.error = message
				})
		}
	}
	const run = function (c: Connection, resolution?: Resolution): Promise<void> {
		const active = running.get(c.data)
		if (active) return resolution ? active.then(() => run(c, resolution)) : active
		const work = visit(c, resolution).finally(() => running.delete(c.data))
		running.set(c.data, work)
		return work
	}
	const timer = setInterval(() => {
		for (const c of current().connections ?? [])
			void run(c).catch(() => console.warn("Could not save shared changes."))
	}, 1500)
	signal.addEventListener("abort", () => clearInterval(timer), { once: true })
	return async function (action: Extract<Action, { op: "receive" | "sync" | "resolveSync" }>) {
		if (action.op === "receive") {
			const c = invitation(action.link, action.code)
			const result = await contact(c, signal).catch((error) => {
				if (error instanceof Denied) throw error
				throw new Denied("Could not reach a compatible D3 owner. Check the link and private network.")
			})
			if (result.status !== "active") throw new Denied("This invitation is no longer active.")
			const key = localViewId(c.origin, result.resourceId, result.viewId)
			return commit((draft) =>
				addReplica(draft, c, result, Date.now(), key && (draft.legacyViewIds?.[key] ?? key)),
			)
		}
		const data = resourceSource(current().items, action.id)
		const c = current().connections?.find((c) => c.data === data.id)
		if (!c) throw new Denied("Open a shared item.")
		await run(c, action.op === "resolveSync" ? action : undefined)
		return {}
	}
}
