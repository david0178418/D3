import { openDB, type DBSchema } from "idb"
import { withDefaults, type Mutation, type Program } from "../applications"
import { storedView } from "../resource-views"
import { collectionOf } from "../layout-data"
import { visitResult, type EditDelivery, type GuestEdit, type GuestWrite, type Visit } from "../guest-protocol"
import { guestCall, MissingHistory, RequestDenied } from "./api"
import { managedAccount } from "./managed-session"

type Pending = GuestWrite & { error?: string; destinations?: { id: string; label: string }[] }
export type GuestCache = Omit<Visit, "selected" | "receipt"> & {
	associating?: boolean
	device: string
	id: string
	pending: Pending[]
	edits: (EditDelivery & { error?: string })[]
	pins: string[]
	last: string
	lastInvite?: string
	personal: Record<string, Program>
	previousPersonal?: Record<string, Program>
	personalDefinition?: Record<string, string>
}
interface Guests extends DBSchema {
	guests: { key: string; value: GuestCache }
}
const database = function () {
	return openDB<Guests>("d3-companion-guests", 1, {
		upgrade(db) { db.createObjectStore("guests") },
	})
}
const blank = function (id: string): GuestCache {
	return {
		id, device: crypto.randomUUID(), access: [], associated: false,
		workspace: { readUntil: 0, editUntil: 0 }, catalog: [], contents: [],
		pending: [], edits: [], pins: [], last: "", personal: {},
	}
}
export const guestEvent = "d3-guest-change"
const notify = function () {
	window.dispatchEvent(new Event(guestEvent))
	try {
		localStorage.setItem(guestEvent, crypto.randomUUID())
	} catch {
		// A full localStorage must not turn a committed IDB edit into a failure.
	}
}

const prune = function (copy: GuestCache) {
	const now = Date.now()
	copy.catalog = copy.catalog.filter((entry) => entry.readUntil > now)
	const readable = new Map(copy.catalog.map((entry) => [entry.key, entry]))
	copy.pins = copy.pins.filter((key) => readable.has(key))
	copy.contents = copy.contents.filter(({ key }) => readable.has(key))
	copy.pending = copy.pending.filter((write) => readable.has(write.key))
	copy.edits = (copy.edits ?? []).filter(({ action }) => action.op === "editTemplate"
		? readable.has("template:" + action.id)
		: copy.workspace.readUntil > now && (action.op === "create" || action.op === "useTemplate" ||
			copy.catalog.some((item) => item.id === action.id)))
	for (const edit of copy.edits) {
		const access = edit.action.op === "editTemplate" ? readable.get("template:" + edit.action.id) : copy.workspace
		if (!access || access.editUntil <= now) edit.error = "Editing is no longer allowed."
	}
	for (const key of Object.keys(copy.personal)) if (!readable.has(key)) {
		delete copy.personal[key]
		delete copy.previousPersonal?.[key]
		delete copy.personalDefinition?.[key]
	}
	for (const write of copy.pending) {
		const entry = readable.get(write.key)
		const content = copy.contents.find((c) => c.key === write.key)
		const input = content?.inputs.find((i) => i.name === write.mutation.name)
		if ((entry && entry.editUntil <= now) || (content && !input?.writable)) {
			write.error = "This content is now read-only."
			delete write.destinations
		}
	}
	for (const content of copy.contents) {
		const entry = readable.get(content.key)
		if (!entry || entry.editUntil <= now) {
			if (content.inputs.some((input) => input.writable)) content.tag = ""
			for (const input of content.inputs) input.writable = false
		}
	}
	return copy
}

// All mutations re-read the latest copy under one IDB transaction. Network
// calls never hold that transaction open, so a slow reconnect cannot block
// an offline edit or overwrite another tab's queue.
const persist = async function (id: string, change: (copy: GuestCache) => void, expected?: string, trim = false) {
	const db = await database()
	try {
		const tx = db.transaction("guests", "readwrite")
		const copy = await tx.store.get(id) ?? blank(id)
		if (copy.account && copy.account !== managedAccount()) throw Error("Sign in to the original guest account.")
		if (expected && copy.device !== expected) throw Error("Guest access changed.")
		change(copy)
		prune(copy)
		if (trim) {
			const keep = new Set(neededGuest(copy))
			copy.contents = copy.contents.filter((content) => keep.has(content.key))
		}
		await Promise.all([tx.store.put(copy, id), tx.done])
		notify()
		return copy
	} finally {
		db.close()
	}
}
const update = async function (id: string, change: (copy: GuestCache) => void, expected?: string) {
	try {
		return await persist(id, change, expected)
	} catch (error) {
		if (!(error instanceof DOMException) || error.name !== "QuotaExceededError") throw error
		try {
			return await persist(id, change, expected, true)
		} catch (error) {
			if (!(error instanceof DOMException) || error.name !== "QuotaExceededError") throw error
			throw Error("Storage full. This change could not be saved. Unpin unused content or free space and retry.")
		}
	}
}
export const clearGuestRecent = async function (id: string) {
	await persist(id, () => {}, undefined, true)
}
export const guestCopies = async function () {
	const db = await database()
	try {
		return (await db.getAll("guests")).filter((g) => !g.account || g.account === managedAccount()).map(prune)
	} finally {
		db.close()
	}
}
export const readGuest = async function (id: string) {
	const db = await database()
	try {
		const copy = await db.get("guests", id)
		if (!copy) return
		if (copy.account && copy.account !== managedAccount()) return
		if (copy.catalog.some((entry) => entry.readUntil <= Date.now()))
			return update(id, () => {}, copy.device)
		return prune(copy)
	} finally {
		db.close()
	}
}

const blockedGuest = function ({ error, mutation, operation }: Pending, blocked: Set<string>) {
	const row = mutation.op === "insert" ? operation : mutation.id
	if (!error && !blocked.has(row) && (mutation.op === "remove" ||
		!Object.values(mutation.values).some((value) => typeof value === "string" && blocked.has(value))))
		return false
	blocked.add(row)
	return true
}

export const projectGuest = function (cache: GuestCache) {
	const copy = structuredClone(cache)
	const blocked = new Set<string>()
	for (const entry of copy.pending) {
		if (blockedGuest(entry, blocked)) continue
		const { mutation, operation, source, definition } = entry
		for (const input of copy.contents.flatMap((c) => c.inputs)) {
			if (input.source !== source || input.definition !== definition ||
				collectionOf(input.name) !== collectionOf(mutation.name)) continue
			if (mutation.op === "insert") {
				if (!input.rows.some((row) => row.id === operation))
					input.rows.push({ id: operation, values: withDefaults(input.fields, mutation.values), version: 1 })
			} else if (mutation.op === "remove") input.rows = input.rows.filter((r) => r.id !== mutation.id)
			else {
				const row = input.rows.find((r) => r.id === mutation.id)
				if (row) { Object.assign(row.values, mutation.values); row.version++ }
			}
		}
	}
	return copy
}

export const queueGuest = async function (frame: GuestCache, key: string, mutation: Mutation) {
	const original = frame.catalog.find((e) => e.key === key)
	const viewed = frame.contents.find((c) => c.key === key)?.inputs.find((i) => i.name === mutation.name)
	if (!original || !viewed?.writable) throw Error("This input is read-only.")
	await update(frame.id, (copy) => {
		const entry = copy.catalog.find((e) => e.key === key)
		const input = copy.contents.find((c) => c.key === key)?.inputs.find((i) => i.name === mutation.name)
		if (!entry || entry.editUntil <= Date.now() || !input?.writable) throw Error("This input is read-only.")
		if (entry.version !== original.version || viewed.source !== input.source || viewed.definition !== input.definition)
			throw Error("This view changed. Check the latest records before saving.")
		// The frame uses incrementing optimistic versions for its own drafts.
		// They can collide with an unrelated owner version while this device
		// is offline. Send only the last confirmed base for each field.
		let intent = mutation
		if (mutation.op !== "insert") {
			const projected = projectGuest(copy).contents.find((c) => c.key === key)?.inputs
				.find((i) => i.name === mutation.name)?.rows.find((row) => row.id === mutation.id)
			const seen = viewed.rows.find((row) => row.id === mutation.id)
			if (projected?.version !== mutation.version || JSON.stringify(seen) !== JSON.stringify(projected))
				throw Error("This record changed. Review the latest values before saving.")
			const confirmed = input.rows.find((row) => row.id === mutation.id)
			if (!confirmed && !copy.pending.some((w) => w.operation === mutation.id && w.mutation.op === "insert"))
				throw Error("The original record is unavailable.")
			intent = { ...mutation, version: confirmed?.version ?? 1 }
		}
		copy.pending.push({
			key, version: entry.version, source: input.source, definition: input.definition,
			mutation: intent, operation: crypto.randomUUID(),
			bases: intent.op === "update" ?
				Object.keys(intent.values).map((field) => ({ field, version: intent.version })) : [],
		})
	}, frame.device)
}
export const queueWorkspaceEdit = async function (id: string, action: GuestEdit) {
	await update(id, (copy) => {
		const access = action.op === "editTemplate"
			? copy.catalog.find((entry) => entry.key === "template:" + action.id) : copy.workspace
		if (!access || access.editUntil <= Date.now()) throw Error("Editing is no longer allowed.")
		copy.edits ??= []
		copy.edits.push({ operation: crypto.randomUUID(), action })
	})
}

export const chooseGuest = async function (id: string, key: string) {
	await update(id, (copy) => { copy.last = key })
}
export const pinGuest = async function (id: string, key: string) {
	await update(id, (copy) => {
		copy.pins = copy.pins.includes(key) ? copy.pins.filter((k) => k !== key) : [...copy.pins, key]
	})
}
export const savePersonal = async function (id: string, key: string, program?: Program) {
	await update(id, (copy) => {
		if (!program) {
			delete copy.personal[key]
			delete copy.previousPersonal?.[key]
			delete copy.personalDefinition?.[key]
			return
		}
		const original = copy.personal[key]
		if (original) {
			copy.previousPersonal ??= {}
			copy.previousPersonal[key] = original
		}
		copy.personal[key] = program
		copy.personalDefinition ??= {}
		copy.personalDefinition[key] = copy.contents.find((item) => item.key === key)?.inputs[0]?.definition ?? ""
	})
}
export const placeGuest = async function (id: string, operation: string, destination?: string) {
	await update(id, (copy) => {
		const pending = copy.pending.find((p) => p.operation === operation)
		if (!pending?.destinations || (pending.destinations.length && !pending.destinations.some((d) => d.id === destination)))
			throw Error("This entry changed. Review its destination again.")
		pending.destination = destination
		delete pending.error
		delete pending.destinations
	})
}
export const discardGuest = async function (id: string, operation: string) {
	await update(id, (copy) => {
		const blocked = new Set<string>()
		for (const write of copy.pending) {
			if (write.operation === operation) blocked.add(write.mutation.op === "insert" ? operation : write.mutation.id)
			else if (!write.error && blockedGuest(write, blocked))
				write.error = "An earlier edit was discarded. Review this entry before entering it again."
		}
		copy.pending = copy.pending.filter((p) => p.operation !== operation)
		copy.edits = copy.edits.filter((p) => p.operation !== operation)
	})
}

export const neededGuest = function (copy: GuestCache, projected = copy.pending.length ? projectGuest(copy) : copy) {
	const needed = new Set([copy.last, ...copy.pending.map((p) => p.key), ...copy.pins].filter(Boolean))
	const allowed = new Map(copy.catalog.map(entry => [entry.key, entry]))
	// Keep both the confirmed placement and any pending replacement. A
	// rejected offline edit can still revert to the last confirmed child.
	const contents = projected === copy ? copy.contents : [...copy.contents, ...projected.contents]
	for (const key of needed) {
		const entry = allowed.get(key)
		for (const alias of entry?.aliases ?? []) needed.add("view:" + alias.target.viewId)
		for (const input of contents.flatMap(c => c.key === key ? c.inputs : []))
			for (const { values } of input.rows) {
				const ref = storedView(values, input.fields)
				if (ref && allowed.get("view:" + ref.viewId)?.resource === ref.resourceId)
					needed.add("view:" + ref.viewId)
			}
	}
	return [...needed].filter((key) => allowed.has(key))
}
const merge = function (cache: GuestCache, reply: Visit) {
	if (cache.account && reply.account !== cache.account) throw Error("Sign in again to confirm access.")
	const old = cache.catalog
	cache.checkpoint = reply.checkpoint
	cache.access = reply.access
	cache.associated ||= reply.associated || !!(cache.associating && reply.account && reply.access.length)
	delete cache.associating
	cache.workspace = reply.workspace
	cache.catalog = reply.catalog
	if (reply.account && reply.access.length) cache.account = reply.account
	if (!cache.catalog.some((e) => e.key === cache.last)) cache.last = reply.selected ?? cache.catalog[0]?.key ?? ""
	const changed = new Set(reply.contents.map((c) => c.key))
	cache.contents = [...reply.contents, ...cache.contents.filter((c) => {
		const before = old.find((e) => e.key === c.key)
		const after = reply.catalog.find((e) => e.key === c.key)
		return !changed.has(c.key) && before && after && before.version === after.version && before.bindings === after.bindings
	})]
	prune(cache)
	const needed = new Set(neededGuest(cache))
	let recent = 0
	cache.contents = cache.contents.filter((content) => needed.has(content.key) || ++recent <= 20)
	const receipt = reply.receipt
	const placement = reply.placement
	if (placement) {
		const pending = cache.pending.find((write) => write.operation === placement.operation)
		if (pending) {
			pending.error = placement.destinations.length ? "Where should this entry go?" :
				"Create a destination in the updated app before retrying."
			pending.destinations = placement.destinations
		}
	}
	if (!receipt) return
	const confirmed = cache.pending.find((write) => write.operation === receipt.operation)
	cache.pending = cache.pending.filter((write) => write.operation !== receipt.operation)
	cache.edits = cache.edits.filter((edit) => edit.operation !== receipt.operation)
	if (!confirmed || !receipt.assigned || !receipt.version) return
	const before = confirmed.mutation
	const version = receipt.version
	for (const next of cache.pending) {
		const mutation = next.mutation
		if (next.source !== confirmed.source || mutation.op === "insert") continue
		if (before.op === "insert" && mutation.id === receipt.operation) {
			mutation.id = receipt.assigned
			mutation.version = version
			next.bases = []
		} else if (before.op === "update" && mutation.id === receipt.assigned &&
			next.definition === confirmed.definition) {
			if (!next.bases) mutation.version = Math.min(mutation.version, before.version)
			if (mutation.op === "update") {
				next.bases = Object.keys(mutation.values).map((field) => ({
					field, version: Object.hasOwn(before.values, field) ? version :
						next.bases?.find((base) => base.field === field)?.version ?? mutation.version,
				}))
			} else if (receipt.changed && version === mutation.version + 1) mutation.version = version
		}
	}
}

const exchange = async function (cache: GuestCache, invite: string, options: {
	code?: string; write?: GuestWrite; edit?: EditDelivery
}, requested?: string) {
	const account = managedAccount()
	const present = new Set(cache.contents.map((content) => content.key))
	const missingFirst = neededGuest(cache).sort((a, b) => Number(present.has(a)) - Number(present.has(b)))
	const keys = requested ? [requested, ...missingFirst.filter(key => key !== requested)] : missingFirst
	const reads = keys.slice(0, 64).map((key) => ({
		key, known: cache.contents.find((content) => content.key === key)?.tag,
	}))
	const result = visitResult.parse(await guestCall(cache.id, invite, {
		device: cache.device, invite, reads, knownAccess: cache.access, checkpoint: cache.checkpoint, ...options,
	}))
	if (managedAccount() !== account || result.account !== account)
		throw Error("Account changed. Reopen this shared workspace.")
	return update(cache.id, (latest) => {
		merge(latest, result)
		if (result.access.includes(invite)) {
			if ((options.code || latest.lastInvite !== invite) && result.selected) latest.last = result.selected
			latest.lastInvite = invite
		}
	}, cache.device)
}

export const syncGuest = async function (id: string, invite: string, code?: string, requested?: string) {
	if (!navigator.locks) throw Error("Guest sync needs Web Locks. Open D3 in a current browser over HTTPS.")
	return navigator.locks.request("d3-guest/" + id, async () => {
		let cache = await readGuest(id) ?? await update(id, () => {})
		const account = managedAccount()
		// Bind the local copy before exchanging a device grant. If the reply is
		// lost, signing out must still clear the user's guest data.
		if (account && !cache.account && (code || cache.access.length))
			cache = await update(id, (copy) => {
				copy.account = account
				copy.associating = copy.access.length > 0
			}, cache.device)
		// Always revalidate the complete set before delivering any intent.
		let current = await exchange(cache, invite, { code }, requested)
		// Each response can reveal another level of embedded references.
		for (let depth = 0; depth < 6; depth++) {
			if (!neededGuest(current).some((key) => !current.contents.some((c) => c.key === key))) break
			current = await exchange(current, invite, {})
		}
		const pending = [...current.pending, ...current.edits].map((p) => p.operation)
		const blocked = new Set<string>()
		let changed = false
		for (const operation of pending) {
			const write = current.pending.find((w) => w.operation === operation)
			if (write && blockedGuest(write, blocked)) continue
			const edit = current.edits.find((e) => e.operation === operation && !e.error)
			if (!write && !edit) continue
			try {
				current = await exchange(current, invite, { write, edit })
				changed ||= !!edit
			} catch (e) {
				if (!(e instanceof RequestDenied) || e instanceof MissingHistory) throw e
				current = await update(id, (copy) => {
					const queued = [...copy.pending, ...copy.edits].find((p) => p.operation === operation)
					if (queued) queued.error = e.message
				}, current.device)
			}
			const rejected = current.pending.find((w) => w.operation === operation)
			if (rejected) blockedGuest(rejected, blocked)
		}
		return changed ? exchange(current, invite, {}) : current
	})
}

export const associateGuests = async function () {
	const guests = (await guestCopies()).filter((c) => (!c.account || c.associating) && c.access.length)
	const results = await Promise.allSettled(guests.map(async (cache) => {
		const invite = cache.access[0]
		return invite && (await syncGuest(cache.id, invite)).account
	}))
	return results.filter((r) => r.status === "fulfilled" && !!r.value).length
}

export const clearManagedGuests = async function (beforeRemove?: () => Promise<void>) {
	const account = managedAccount()
	if (!account) { await beforeRemove?.(); return true }
	const guests = (await guestCopies()).filter((copy) => copy.account === account)
	await Promise.allSettled(guests.map((copy) => {
		const invite = copy.access[0]
		if (invite && (copy.pending.length || copy.edits.length)) return syncGuest(copy.id, invite)
	}))
	const db = await database()
	try {
		const collected = (await db.getAll("guests")).filter((g) => g.account === account)
		const count = collected.reduce((sum, c) => sum + c.pending.length + c.edits.length, 0)
		if (count && !window.confirm("Discard " + count + " undelivered guest edits and sign out? These changes will be lost. Cancel to keep them.")) return false
		await beforeRemove?.()
		const approved = new Set(collected.flatMap((g) => [...g.pending, ...g.edits].map((p) => p.operation)))
		const tx = db.transaction("guests", "readwrite")
		const copies = (await tx.store.getAll()).filter((g) => g.account === account)
		if (copies.some((g) => [...g.pending, ...g.edits].some((p) => !approved.has(p.operation)))) return false
		for (const copy of copies) await tx.store.delete(copy.id)
		await tx.done
		notify()
		return true
	} finally {
		db.close()
	}
}
