import { openDB, type DBSchema } from "idb"
import { z } from "zod"
import { matches, rowSchema, type Mutation, type ViewPath } from "../applications"
import { canEdit, sourceFields, sourceRows } from "../bindings"
import { resolvePath } from "../grants"
import { latest, viewSchema, workspaceSchema, type Workspace, type Action, type Result } from "../shared"
import {
	ownerWriteSchema,
	ownerReceiptSchema,
	ownerActionSchema,
	prepareCreation,
	ownerActionBase,
	projectOwnerAction,
	isOwnerAction,
} from "../owner-protocol"
import { portable, privateCopy, pruneExpired } from "./expiration"
import { call, RequestDenied, AuthError, RecordConflict } from "./api"

const entrySchema = z.object({
	request: z.union([ownerWriteSchema, ownerActionSchema]),
	original: rowSchema.optional(),
	time: z.number(),
	received: z.boolean(),
	fields: z.array(z.string()).optional(),
	error: z.string().optional(),
	conflict: z.boolean().optional(),
})
export const copySchema = z.object({
	format: z.literal("D3-owner-1"),
	confirmed: workspaceSchema,
	pending: z.array(entrySchema),
})
export type Copy = z.infer<typeof copySchema>
export type Entry = z.infer<typeof entrySchema>
type Request = Entry["request"]
interface BrowserDB extends DBSchema {
	copies: { key: string; value: Copy }
}
const database = function () {
	return openDB<BrowserDB>("d3-owner", 1, {
		upgrade(db) {
			db.createObjectStore("copies")
		},
	})
}
const active = "d3-owner-key"
const lastCheckpoint = "d3-last-checkpoint"
export const forgetCopy = function () {
	localStorage.removeItem(active)
	localStorage.removeItem(lastCheckpoint)
}
const local = new WeakSet<Workspace>()
const projected = new WeakSet<Workspace>()
export const hasCopy = function (w: Workspace) {
	return projected.has(w)
}
export const isLocal = function (w: Workspace) {
	return local.has(w)
}
const same = function (a: unknown, b: unknown) {
	return JSON.stringify(a) === JSON.stringify(b)
}
const identity = function (w: Workspace) {
	const { workspaceId, deviceId, checkpoint } = w
	if (!workspaceId || !deviceId || !checkpoint) throw Error("Connect to an updated desktop first.")
	return { workspaceId, deviceId, checkpoint }
}
const keyFor = function (w: Workspace) {
	const { workspaceId, deviceId } = identity(w)
	return workspaceId + "/" + deviceId
}
const target = function (w: Workspace, source: string) {
	const item = w.items.find((i) => i.id === source)
	if (item?.kind !== "resource" && item?.kind !== "data") throw Error("Resource removed or unavailable.")
	return item
}
export const sourceOf = function (r: Request) {
	if ("source" in r) return r.source
	if (r.action.op === "run") return r.action.task ?? r.operation
	return "id" in r.action ? r.action.id : "settings"
}
export const currentRow = function (w: Workspace, e: Entry) {
	const r = e.request
	if (!("mutation" in r) || r.mutation.op === "insert") return
	const id = r.mutation.id
	try {
		return sourceRows(target(w, r.source)).find((row) => row.id === id)
	} catch {
		return
	}
}
const validateBinding = function (w: Workspace, r: z.infer<typeof ownerWriteSchema>) {
	const item = target(w, r.source)
	if (item.kind === "data" && item.replica && item.replica.expires <= Date.now())
		throw Error("Invitation expired.")
	if (!canEdit(item) || !same(r.fields, sourceFields(item)))
		throw Error("Access or fields changed. Review this change.")
	if (r.path) {
		const input = resolvePath(w.items, r.path).find((i) => i.name === r.mutation.name)
		if (!input?.writable || input.source?.id !== r.source) throw Error("View access changed.")
	}
	return item
}
const apply = function (w: Workspace, e: Entry): Result {
	const r = e.request
	if ("action" in r) return projectOwnerAction(w, r, e.time)
	const item = validateBinding(w, r)
	const m = r.mutation
	const rows = sourceRows(item)
	const old = currentRow(w, e)
	if (m.op !== "insert" && !old) throw Error("This record was deleted.")
	const next =
		m.op === "remove"
			? undefined
			: {
					id: old?.id ?? r.operation,
					version: (old?.version ?? 0) + 1,
					values: { ...old?.values, ...m.values },
				}
	if (next && !matches(r.fields, next.values)) throw Error("Invalid record fields.")
	if (m.op === "insert" && rows.length >= 500) throw Error("Resource full.")
	if (item.kind === "data")
		item.history.push(next ? { rows: [next] } : { rows: [], removed: m.op === "remove" ? m.id : undefined })
	else {
		const after = next
			? old
				? rows.map((row) => (row.id === next.id ? next : row))
				: [...rows, next]
			: rows.filter((row) => row.id !== old?.id)
		const values = after.map((row) => row.values)
		const kind = latest(item).kind
		item.history.push(
			viewSchema.parse(
				kind === "list"
					? { kind, rows: values }
					: kind === "chart"
						? { kind, bars: values }
						: { kind, ...values[0] },
			),
		)
		item.rowHistory?.push(after.map(({ id, version }) => ({ id, version })))
	}
	item.updated = e.time
	return {}
}
export const project = function (copy: Copy, online?: Workspace) {
	let w = structuredClone(pruneExpired(online ?? copy.confirmed))
	for (const e of copy.pending) {
		if (e.error) continue
		try {
			const draft = "action" in e.request ? structuredClone(w) : w
			apply(draft, e)
			w = draft
		} catch {
			/* Keep rejected intent separate from the readable snapshot. */
		}
	}
	if (!online) local.add(w)
	projected.add(w)
	return w
}
const prune = function (copy: Copy) {
	copy.confirmed = pruneExpired(copy.confirmed)
	copy.pending = copy.pending.filter(
		(e) => !e.received || copy.confirmed.items.some((i) => i.id === sourceOf(e.request)),
	)
	return copy
}
// Each transaction reads the latest queue, including edits made in another tab
// while this tab was fetching the desktop snapshot.
const update = async function (key: string, change: (copy: Copy) => void, initial?: Workspace) {
	const db = await database()
	try {
		const tx = db.transaction("copies", "readwrite")
		const saved = await tx.store.get(key)
		const copy = saved ? copySchema.parse(saved) : undefined
		if (!copy && !initial) throw Error("No working copy. Reconnect to rebuild it.")
		const next: Copy = copy ?? {
			format: "D3-owner-1",
			confirmed: workspaceSchema.parse(initial),
			pending: [],
		}
		if (initial) next.confirmed = privateCopy(initial)
		if (keyFor(next.confirmed) !== key || localStorage.getItem(active) !== key) throw new AuthError()
		change(prune(next))
		await Promise.all([tx.store.put(next, key), tx.done])
		return next
	} finally {
		db.close()
	}
}
export const readCopy = async function () {
	const key = localStorage.getItem(active)
	if (!key || !localStorage.getItem("desktop")) return
	const db = await database()
	try {
		const saved = await db.get("copies", key)
		if (!saved || key !== localStorage.getItem(active)) return
		const copy = copySchema.parse(saved)
		if (keyFor(copy.confirmed) !== key) throw new AuthError()
		if (localStorage.getItem("d3-incomplete") === key) {
			// A refresh failed after the desktop may have revoked access. Use
			// only owned data until a complete authorized download succeeds.
			copy.confirmed = portable(copy.confirmed)
			return prune(copy)
		}
		const before = copy.confirmed.items.length
		prune(copy)
		return before !== copy.confirmed.items.length ? update(key, () => {}) : copy
	} finally {
		db.close()
	}
}
const enqueue = async function (w: Workspace, request: Request) {
	let result: Result = {}
	await update(keyFor(w), (copy) => {
		const view = project(copy)
		const source = sourceOf(request)
		const item = view.items.find((i) => i.id === source)
		const e: Entry = {
			request,
			time: Date.now(),
			received:
				(item?.kind === "data" && !!item.replica) ||
				(item?.kind === "application" &&
					!!(item.received || view.items.some((i) => i.id === item.data && i.kind === "data" && i.replica))),
		}
		if ("mutation" in request) {
			e.original = currentRow(w, e)
			const m = request.mutation
			if (m.op !== "insert" && e.original?.version !== m.version) throw Error("Review the changed row.")
			if (m.op !== "insert") {
				const prior = copy.pending.find(
					(p) =>
						"mutation" in p.request &&
						p.request.source === source &&
						p.request.mutation.op === "update" &&
						p.request.mutation.id === m.id,
				)?.request
				if (prior && "mutation" in prior && prior.mutation.op === "update") {
					// An optimistic version is never a confirmed desktop base.
					m.version = prior.mutation.version
					if (m.op === "update")
						request.bases = Object.keys(m.values).map((field) => ({
							field,
							version: prior.bases?.find((b) => b.field === field)?.version ?? m.version,
						}))
				}
			}
			if (!same(e.original, currentRow(view, e)))
				throw Error("Another tab changed this row. Review it first.")
		} else if (request.base !== ownerActionBase(view, request.action))
			throw Error("Review the latest version first.")
		result = apply(view, e)
		copy.pending.push(e)
	})
	window.dispatchEvent(new Event("d3-saved"))
	return result
}
export const queueRow = async function (w: Workspace, source: string, mutation: Mutation, path?: ViewPath) {
	const item = target(w, source)
	await enqueue(
		w,
		ownerWriteSchema.parse({
			...identity(w),
			operation: crypto.randomUUID(),
			source,
			fields: sourceFields(item),
			mutation,
			path,
		}),
	)
}
export const enqueueMutation = async function (w: Workspace, path: ViewPath, mutation: Mutation) {
	const source = resolvePath(w.items, path).find((i) => i.name === mutation.name)?.source
	if (!source) throw Error("Input unavailable.")
	await queueRow(w, source.id, mutation, path)
}
export const queueAction = async function (w: Workspace, action: Action) {
	if (!isOwnerAction(action)) throw Error("Reconnect to the desktop to review and perform this action.")
	return enqueue(
		w,
		ownerActionSchema.parse({
			...identity(w),
			operation: crypto.randomUUID(),
			...prepareCreation(action),
			action,
			base: ownerActionBase(w, action),
		}),
	)
}
export const snapshot = async function (revision = "") {
	const knownCheckpoint = localStorage.getItem(active)
		? (localStorage.getItem(lastCheckpoint) ?? undefined)
		: undefined
	const data = await call("/workspace", {
		revision,
		knownCheckpoint,
		onlineProviders: true,
		claudeCode: true,
		chatgptPlan: true,
	})
	return data ? workspaceSchema.parse(data) : undefined
}
// Acknowledgement and ID remapping must be published with the replacement
// snapshot. A failed download or transaction leaves the exact retry intact.
const acknowledge = function (copy: Copy, e: Entry, receipt: z.infer<typeof ownerReceiptSchema>) {
	const r = e.request
	copy.pending = copy.pending.filter((p) => p.request.operation !== r.operation)
	if (!("mutation" in r) || !receipt.row) return
	const row = receipt.row
	const before = r.mutation
	for (const next of copy.pending) {
		const q = next.request
		if (!("mutation" in q) || q.source !== r.source || q.mutation.op === "insert") continue
		const m = q.mutation
		if (before.op === "insert" && m.id === r.operation) {
			m.id = row.id
			m.version = row.version
			if (next.original) next.original.id = row.id
		} else if (before.op === "update" && m.id === row.id && m.op === "remove") {
			if (
				row.version === before.version + Number(row.changed) &&
				same(next.original?.values, currentRow(copy.confirmed, next)?.values)
			)
				m.version = row.version
		} else if (before.op === "update" && m.id === row.id && m.op === "update") {
			// Advance only fields written by this operation. Independent fields
			// still need their original bases even if a concurrent patch merged.
			q.bases = Object.keys(m.values).map((field) => ({
				field,
				version: Object.hasOwn(before.values, field)
					? row.version
					: (q.bases?.find((b) => b.field === field)?.version ?? m.version),
			}))
		}
	}
}
export const refreshCopy = async function (w: Workspace) {
	const key = keyFor(w)
	localStorage.setItem(active, key)
	let copy = await update(
		key,
		(c) => {
			if (w.historyMissing)
				for (const entry of c.pending) {
					entry.error =
						"The desktop was restored or replaced. Check its history before manually re-entering this edit."
					delete entry.conflict
					delete entry.fields
				}
		},
		w,
	)
	localStorage.removeItem("d3-incomplete")
	localStorage.setItem(lastCheckpoint, identity(w).checkpoint)
	const blocked = new Set<string>()
	for (const operation of copy.pending.map((p) => p.request.operation)) {
		const e = copy.pending.find((p) => p.request.operation === operation)
		if (!e) continue
		const r = e.request
		const source = sourceOf(r)
		const blockedInput =
			("mutation" in r && r.path?.some((view) => blocked.has(view.id))) ||
			("action" in r && r.action.op === "run" && r.action.source && blocked.has(r.action.source))
		if (e.error || blocked.has(source) || blockedInput) {
			blocked.add(source)
			continue
		}
		if (key !== localStorage.getItem(active) || r.workspaceId + "/" + r.deviceId !== key)
			throw new AuthError()
		let receipt: z.infer<typeof ownerReceiptSchema> = {}
		try {
			if ("mutation" in r) {
				try {
					validateBinding(w, r)
				} catch (err) {
					throw new RequestDenied(String(err))
				}
				receipt = ownerReceiptSchema.parse(await call("/owner-write", r))
			} else await call("/owner-action", r)
		} catch (err) {
			if (!(err instanceof RequestDenied)) throw err
			blocked.add(source)
			copy = await update(key, (c) => {
				const entry = c.pending.find((p) => p.request.operation === r.operation)
				if (entry) {
					entry.error = err.message
					entry.conflict = err instanceof RecordConflict
					if (err instanceof RecordConflict) entry.fields = err.fields
				}
			})
			continue
		}
		const fresh = await snapshot()
		if (!fresh || keyFor(fresh) !== key) throw new AuthError()
		if (fresh.historyMissing) throw Error("History changed during delivery.")
		w = fresh
		copy = await update(key, (c) => acknowledge(c, e, receipt), fresh)
		localStorage.setItem(lastCheckpoint, identity(fresh).checkpoint)
	}
	return { copy, w }
}
export const resolveEntry = async function (copy: Copy, e: Entry, mine: boolean) {
	await update(keyFor(copy.confirmed), (c) => {
		const index = c.pending.findIndex((p) => p.request.operation === e.request.operation)
		const current = c.pending[index]
		if (!current?.error || !same(entrySchema.parse(e), current)) throw Error("Review the updated queue.")
		const r = current.request
		if (!mine) {
			for (const dependent of c.pending.slice(index + 1)) {
				const q = dependent.request
				const versioned = "action" in q && ("version" in q.action || q.action.op === "run")
				const usesView = "mutation" in q && q.path?.some((v) => v.id === sourceOf(r))
				const usesSource = "action" in q && q.action.op === "run" && q.action.source === sourceOf(r)
				if ((sourceOf(q) === sourceOf(r) && versioned) || usesView || usesSource) {
					dependent.error =
						"An earlier change was discarded. Review the current version and re-enter this action."
					delete dependent.conflict
					delete dependent.fields
				}
			}
			if (current.fields?.length && "mutation" in r && r.mutation.op === "update") {
				const remaining = Object.entries(r.mutation.values).filter(
					([field]) => !current.fields?.includes(field),
				)
				if (remaining.length) {
					r.mutation.values = Object.fromEntries(remaining)
					r.operation = crypto.randomUUID()
					r.bases = r.bases?.filter((b) => !current.fields?.includes(b.field))
					delete current.error
					delete current.conflict
					delete current.fields
					return
				}
			}
			c.pending.splice(index, 1)
			return
		}
		if (!("mutation" in r) || r.mutation.op === "insert" || !current.conflict)
			throw Error("Review the resource and edit again.")
		const row = currentRow(c.confirmed, current)
		if (!row || !same(row, currentRow(copy.confirmed, e))) throw Error("Review the latest desktop value.")
		validateBinding(c.confirmed, r)
		r.operation = crypto.randomUUID()
		r.mutation.version = row.version
		delete r.bases
		current.original = row
		delete current.error
		delete current.conflict
		delete current.fields
	})
	localStorage.setItem("d3-change", crypto.randomUUID())
}
export const backup = function (copy: Copy): Copy {
	const confirmed = portable(copy.confirmed)
	const ids = new Set(confirmed.items.map((i) => i.id))
	for (const { request: r } of copy.pending) {
		if ("action" in r && r.creation) {
			ids.add(r.creation.resource)
			ids.add(r.operation)
		}
	}
	return {
		...copy,
		confirmed,
		pending: copy.pending.filter(({ request: r, received }) => {
			if (received) return false
			if ("action" in r && r.action.op === "run")
				return (!r.action.source || ids.has(r.action.source)) && (!r.action.task || ids.has(r.action.task))
			return ids.has(sourceOf(r)) || sourceOf(r) === "settings"
		}),
	}
}
export const recover = async function (copy: Copy, file: Copy) {
	await update(keyFor(copy.confirmed), (c) => {
		if (c.confirmed.workspaceId !== file.confirmed.workspaceId || c.pending.length)
			throw Error("Finish pending work in this workspace first.")
		const { deviceId, workspaceId } = identity(c.confirmed)
		c.pending = backup(file).pending.map((e) => {
			if (e.request.workspaceId !== workspaceId) throw Error("Wrong workspace.")
			return { ...e, request: { ...e.request, deviceId } }
		})
	})
	localStorage.setItem("d3-change", crypto.randomUUID())
}
