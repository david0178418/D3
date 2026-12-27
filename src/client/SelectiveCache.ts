import { z } from "zod"
import { closure, homeIds } from "../selective-cache"
import type { Copy, Entry } from "./offline"
import type { Workspace } from "../shared"

export const versionsSchema = z.record(z.uuid(), z.string().length(64))
export const cacheSchema = z.object({
	pins: z.array(z.uuid()),
	recent: z.array(z.uuid()),
	versions: versionsSchema,
})

// A pending write needs its original input AND the entire path through
// which that input was authorized. Preserve rejected entries for review.
const pendingIds = function ({ request: r }: Entry) {
	if ("mutation" in r) {
		const ids = [r.source, ...(r.path?.map((view) => view.id) ?? [])]
		if (r.mutation.op !== "remove") {
			for (const field of ["resourceId", "viewId"]) {
				const id = z.uuid().safeParse(r.mutation.values[field])
				if (id.success) ids.push(id.data)
			}
		}
		return ids
	}
	const action = r.action
	if (action.op === "run") {
		const ids = [action.task ?? r.operation]
		if (action.source) ids.push(action.source)
		if (r.creation) ids.push(r.creation.resource)
		return ids
	}
	if (!("id" in action)) return []
	if (action.op === "copy") return [action.id, r.operation]
	if ((action.op === "setHome" || action.op === "preferView") && action.view) return [action.id, action.view]
	return [action.id]
}

export const protectedRoots = function (copy: Copy) {
	const w = copy.confirmed
	const delivering = new Set(
		w.items.flatMap((i) => (i.kind === "data" && i.replica?.pending.length ? [i.id] : [])),
	)
	for (const item of w.items)
		if (item.kind === "application" && item.data && delivering.has(item.data)) delivering.add(item.id)
	return [...homeIds(w), ...(copy.cache?.pins ?? []), ...copy.pending.flatMap(pendingIds), ...delivering]
}

export const selectionFor = function (copy: Copy | undefined, opened: string[]) {
	const requested = new Set(opened.filter((id) => z.uuid().safeParse(id).success))
	const want = new Set<string>()
	if (copy?.confirmed.index) {
		for (const id of protectedRoots(copy)) want.add(id)
		for (const id of copy.cache?.recent ?? []) requested.add(id)
		for (const id of copy.cache?.pins ?? []) requested.add(id)
	} else if (copy) {
		// A recovery file has no cache metadata. Refresh its original
		// bindings before attempting delivery on a new device.
		for (const entry of copy.pending) for (const id of pendingIds(entry)) want.add(id)
	}
	return { want: [...want], opened: [...requested], known: copy?.cache?.versions }
}

export const remember = function (copy: Copy, ids: string[]) {
	if (!copy.cache) return
	const available = new Set(copy.confirmed.items.map((i) => i.id))
	copy.cache.recent = [...new Set([...ids, ...copy.cache.recent])].filter((id) => available.has(id))
}

export const cacheLayout = function (copy: Copy, active = "") {
	const w = copy.confirmed
	const index = w.index ?? []
	const keep = closure(index, protectedRoots(copy), [...(copy.cache?.pins ?? []), active].filter(Boolean))
	const extraViews = new Set(index.filter((view) => !keep.has(view.id)).map((view) => view.personalFor))
	const recent = (copy.cache?.recent ?? []).filter((id) => !keep.has(id) || extraViews.has(id))
	return { keep, recent }
}

// Keep at most 20 recently opened, unprotected roots. Eviction works on
// complete graphs: an older root can never take another view's inputs with it.
export const trimCache = function (copy: Copy, active: string, evict = 0) {
	const w = copy.confirmed
	if (!w.index || !copy.cache) return false
	const { keep, recent } = cacheLayout(copy, active)
	const count = Math.max(0, Math.min(20, recent.length) - evict)
	const retain = closure(w.index, keep, recent.slice(0, count))
	const items = w.items.filter((item) => retain.has(item.id))
	// Even when a dropped root remains as a dependency, it should not
	// be requested again on its own after that dependency disappears.
	const dropped = new Set(recent.slice(count))
	copy.cache.recent = copy.cache.recent.filter((id) => !dropped.has(id))
	if (items.length !== w.items.length) copy.confirmed = { ...w, items }
	const ids = new Set(items.map((item) => item.id))
	copy.cache.versions = Object.fromEntries(Object.entries(copy.cache.versions).filter(([id]) => ids.has(id)))
	return count > 0
}

export const mergeDownload = function (
	w: Workspace,
	versions: Record<string, string>,
	selection: ReturnType<typeof selectionFor>,
	cached?: Copy,
) {
	if (!w.index) return w
	const wanted = closure(w.index, [...selection.want, ...homeIds(w)], selection.opened)
	const fresh = new Map(w.items.map((item) => [item.id, item]))
	const sameDevice =
		cached && cached.confirmed.workspaceId === w.workspaceId && cached.confirmed.deviceId === w.deviceId
	const previous = new Map(sameDevice ? cached.confirmed.items.map((item) => [item.id, item]) : [])
	const items = w.index.flatMap(({ id }) => {
		const version = versions[id]
		if (!wanted.has(id)) return []
		if (!version) throw new SyntaxError("Incomplete workspace index.")
		const item = fresh.get(id) ?? (cached?.cache?.versions[id] === version ? previous.get(id) : undefined)
		if (!item) throw new SyntaxError("Incomplete item download.")
		return [item]
	})
	return { ...w, items }
}
