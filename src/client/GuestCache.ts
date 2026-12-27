import { openDB, type DBSchema } from "idb"
import type { Mutation, Program } from "../applications"
import { visitResult, type EditDelivery, type GuestEdit, type GuestWrite, type Visit } from "../guest-protocol"
import { guestCall, MissingHistory, RequestDenied } from "./api"
import { managedAccount } from "./managed-session"

type Pending = GuestWrite & { error?: string }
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
	copy.edits = (copy.edits ?? []).filter(({ action }) =>
		copy.workspace.readUntil > now && (action.op === "create" || copy.catalog.some((item) => item.id === action.id)))
	if (copy.workspace.editUntil <= now)
		for (const edit of copy.edits) edit.error = "Workspace editing is no longer allowed."
	for (const key of Object.keys(copy.personal)) if (!readable.has(key)) delete copy.personal[key]
	for (const write of copy.pending) {
		const entry = readable.get(write.key)
		if (entry && entry.editUntil <= now) write.error = "This content is now read-only."
		else if (entry?.version !== write.version) write.error = "This view changed. Review your edit."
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

export const projectGuest = function (cache: GuestCache) {
	const copy = structuredClone(cache)
	for (const { error, mutation, operation, source } of copy.pending) {
		if (error) continue
		for (const input of copy.contents.flatMap((c) => c.inputs)) {
			if (input.source !== source) continue
			if (mutation.op === "insert") {
				if (!input.rows.some((row) => row.id === operation))
					input.rows.push({ id: operation, values: mutation.values, version: 1 })
			} else if (mutation.op === "remove") input.rows = input.rows.filter((r) => r.id !== mutation.id)
			else {
				const row = input.rows.find((r) => r.id === mutation.id)
				if (row) { Object.assign(row.values, mutation.values); row.version++ }
			}
		}
	}
	return copy
}

export const queueGuest = async function (id: string, key: string, mutation: Mutation) {
	await update(id, (copy) => {
		const entry = copy.catalog.find((e) => e.key === key)
		const input = copy.contents.find((c) => c.key === key)?.inputs.find((i) => i.name === mutation.name)
		if (!entry || entry.editUntil <= Date.now() || !input?.writable) throw Error("This input is read-only.")
		copy.pending.push({ key, version: entry.version, source: input.source, mutation, operation: crypto.randomUUID() })
	})
}
export const queueWorkspaceEdit = async function (id: string, action: GuestEdit) {
	await update(id, (copy) => {
		if (copy.workspace.editUntil <= Date.now()) throw Error("Workspace editing is no longer allowed.")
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
		if (program) copy.personal[key] = program
		else delete copy.personal[key]
	})
}
export const discardGuest = async function (id: string, operation: string) {
	await update(id, (copy) => {
		copy.pending = copy.pending.filter((p) => p.operation !== operation)
		copy.edits = copy.edits.filter((p) => p.operation !== operation)
	})
}

export const neededGuest = function (copy: GuestCache) {
	const needed = new Set([copy.last, ...copy.pending.map((p) => p.key), ...copy.pins].filter(Boolean))
	for (const key of needed) {
		const entry = copy.catalog.find((e) => e.key === key)
		for (const alias of entry?.aliases ?? []) needed.add("view:" + alias.target.viewId)
		for (const input of copy.contents.find((c) => c.key === key)?.inputs ?? [])
			for (const { values } of input.rows)
				if ("viewId" in values && typeof values.viewId === "string" && typeof values.resourceId === "string")
					needed.add("view:" + values.viewId)
	}
	const allowed = new Set(copy.catalog.map((entry) => entry.key))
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
	if (!receipt) return
	cache.pending = cache.pending.filter((write) => write.operation !== receipt.operation)
	cache.edits = cache.edits.filter((edit) => edit.operation !== receipt.operation)
	for (const { mutation } of cache.pending)
		if (receipt.assigned && mutation.op !== "insert" && mutation.id === receipt.operation)
			mutation.id = receipt.assigned
}

const exchange = async function (cache: GuestCache, invite: string, options: {
	code?: string; write?: GuestWrite; edit?: EditDelivery
}) {
	const account = managedAccount()
	const present = new Set(cache.contents.map((content) => content.key))
	const reads = neededGuest(cache).sort((a, b) => Number(present.has(a)) - Number(present.has(b))).slice(0, 64).map((key) => ({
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

export const syncGuest = async function (id: string, invite: string, code?: string) {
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
		let current = await exchange(cache, invite, { code })
		// Each response can reveal another level of embedded references.
		for (let depth = 0; depth < 6; depth++) {
			if (!neededGuest(current).some((key) => !current.contents.some((c) => c.key === key))) break
			current = await exchange(current, invite, {})
		}
		const pending = [...current.pending, ...current.edits].filter((p) => !p.error).map((p) => p.operation)
		let changed = false
		for (const operation of pending) {
			const write = current.pending.find((w) => w.operation === operation && !w.error)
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
