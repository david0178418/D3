import { isDeepStrictEqual } from "node:util"
import { z } from "zod"
import { digest } from "./storage"
import type { AppRow } from "./applications"
import { sourceRows } from "./bindings"
import { type DataResource, latest, type Resource, viewSchema } from "./shared"

type Source = DataResource | Resource
const same = function (a: unknown, b: unknown) {
	return isDeepStrictEqual(a, b) || JSON.stringify(a) === JSON.stringify(b)
}

export const clockSchema = z.record(z.uuid(), z.int().positive())
type Clock = z.infer<typeof clockSchema>
export const dominates = function (a: Clock, b: Clock) {
	return Object.entries(b).every(([id, version]) => (a[id] ?? 0) >= version)
}
export const union = function (a: Clock, b: Clock) {
	const combined = { ...a }
	for (const [id, value] of Object.entries(b)) combined[id] = Math.max(value, combined[id] ?? 0)
	return combined
}

// The absence of fields marks a removed row. A field normally shares its
// row's clock. Store a separate clock only when a sibling field changed.
export const recordClocks = z.record(z.uuid(), z.object({
	clock: clockSchema,
	fields: z.record(z.string(), z.object({
		hash: z.string().length(64),
		clock: clockSchema.optional(),
	})).optional(),
}))
type Clocks = z.infer<typeof recordClocks>
const fieldClock = function (entry: Clocks[string], key: string) {
	return entry.fields?.[key]?.clock ?? entry.clock
}

// A history replay can interleave branches, so its common prefix isn't a
// causal ancestor. Track the last edit of each field, including edits which
// restore an earlier value, and retain deletion clocks for missing rows.
export const trackRecords = function (source: Source, clock: Clock, prior: Clocks = {}, other?: Clocks) {
	if (source.kind === "data" ? !!source.replica : !source.rowHistory || latest(source).kind === "compare") return
	const rows = byId(sourceRows(source))
	const result: Clocks = {}
	for (const id of new Set([...rows.keys(), ...Object.keys(prior), ...Object.keys(other ?? {})])) {
		const row = rows.get(id)
		const a = prior[id]
		const b = other?.[id]
		const merged = other && (a || b) ? union(a?.clock ?? {}, b?.clock ?? {}) : undefined
		if (!row) {
			result[id] = { clock: merged ?? (a && !a.fields ? a.clock : clock) }
			continue
		}
		const hashes = Object.entries(row.values).map(([key, value]) => [key, digest(JSON.stringify(value))] as const)
		const unchanged = a?.fields && hashes.every(([key, hash]) => a.fields?.[key]?.hash === hash)
		const revision = merged ?? (unchanged ? a.clock : clock)
		const fields = Object.fromEntries(hashes.map(([key, hash]) => {
			const left = a?.fields?.[key] && fieldClock(a, key)
			const right = b?.fields?.[key] && fieldClock(b, key)
			const changed = other ? union(left ?? {}, right ?? {}) :
				a?.fields?.[key]?.hash === hash ? left : clock
			return [key, { hash, clock: changed && !same(changed, revision) ? changed : undefined }]
		}))
		result[id] = { clock: revision, fields }
	}
	return result
}

const byId = function (rows: AppRow[]) {
	return new Map(rows.map((row) => [row.id, row]))
}

const mergeRows = function (
	base: AppRow[], left: AppRow[], right: AppRow[], clocks?: { left: Clocks; right: Clocks },
) {
	const original = byId(base)
	const a = byId(left)
	const b = byId(right)
	const primary: AppRow[] = []
	const alternative: AppRow[] = []
	for (const id of new Set([...a.keys(), ...b.keys()])) {
		const before = original.get(id)
		const x = a.get(id)
		const y = b.get(id)
		const l = clocks?.left[id]
		const r = clocks?.right[id]
		if (!x || !y) {
			const row = x ?? y
			if (!row) continue
			const removal = x ? r : l
			const edit = x ? l : r
			if (clocks && !edit?.fields) return
			if (removal && edit && dominates(removal.clock, edit.clock)) continue
			if (!clocks && same(row.values, before?.values)) continue
			// Concurrent deletion and edit produce two choices. A new row or
			// a causally later restoration belongs to both projections.
			const keep = clocks ? !removal || (edit && dominates(edit.clock, removal.clock)) : !before
			if (x || keep) primary.push(row)
			if (y || keep) alternative.push(row)
			continue
		}
		const chosen = { ...x.values }
		const other = { ...y.values }
		for (const [key, value] of Object.entries(x.values)) {
			const prior = before?.values[key]
			const next = y.values[key]
			if (next === undefined) return
			if (clocks) {
				if (!l?.fields?.[key] || !r?.fields?.[key]) return
				const left = fieldClock(l, key)
				const right = fieldClock(r, key)
				if (!dominates(left, right) && dominates(right, left)) chosen[key] = next
				if (!dominates(right, left) && dominates(left, right)) other[key] = value
			} else {
				if (value === prior) chosen[key] = next
				if (next === prior) other[key] = value
			}
		}
		const version = Math.max(x.version, y.version) + Number(!same(x.values, y.values))
		primary.push({ id, values: chosen, version })
		alternative.push({ id, values: other, version })
	}
	if (primary.length > 500 || alternative.length > 500) return
	return { primary, alternative: same(primary, alternative) ? undefined : alternative }
}

const structure = function (item: Source) {
	const { updated, receipts, history, ...metadata } = item
	if ("rowHistory" in metadata) delete metadata.rowHistory
	return metadata
}

const withRows = function (item: Source, rows: AppRow[]): Source | undefined {
	if (item.kind === "data") {
		const data = { ...item, history: [...item.history] }
		const final = byId(rows)
		const replay = byId(sourceRows(data))
		for (const id of replay.keys()) if (!final.has(id)) data.history.push({ removed: id, rows: [] })
		const changed = rows.filter((row) => !same(row, replay.get(row.id)))
		if (changed.length) data.history.push({ rows: changed })
		return data
	}
	if (!item.rowHistory) return
	const kind = latest(item).kind
	const values = rows.map((r) => r.values)
	const view = viewSchema.safeParse(
		kind === "document" && rows.length === 1 ? { kind, ...values[0] } :
			kind === "list" ? { kind, rows: values } : { kind, bars: values },
	)
	if (!view.success) return
	return {
		...item, history: [...item.history, view.data],
		rowHistory: [...item.rowHistory, rows.map(({ id, version }) => ({ id, version }))],
	}
}

// Choosing the other branch is a fresh edit. Keep later independent edits
// and advance row versions so previously opened forms cannot overwrite it.
export const resolveRecords = function (atConflict: AppRow[], choice: Source, current: Source) {
	const rows = mergeRows(atConflict, sourceRows(choice), sourceRows(current))
	if (rows) return withRows({ ...current, updated: Date.now() }, rows.primary)
}

export const mergeRecords = function (a: Source, b: Source, left: Clocks, right: Clocks) {
	if (!same(structure(a), structure(b))) return
	if ((a.kind === "data" && a.replica) || (a.kind === "resource" && latest(a).kind === "compare")) return
	const merged = mergeRows([], sourceRows(a), sourceRows(b), { left, right })
	if (!merged) return
	const receipts = new Map((a.receipts ?? []).map((r) => [r.operation, r]))
	for (const r of b.receipts ?? []) {
		if (receipts.has(r.operation) && !same(receipts.get(r.operation), r)) return
		receipts.set(r.operation, r)
	}
	const common = { updated: Math.max(a.updated, b.updated), receipts: [...receipts.values()] }
	let offset = 0
	while (offset < Math.min(a.history.length, b.history.length) && same(a.history[offset], b.history[offset]))
		offset++
	const materialize = function (rows: AppRow[]): Source | undefined {
		if (a.kind === "data" && b.kind === "data")
			return withRows({ ...a, ...common, history: [...a.history, ...b.history.slice(offset)] }, rows)
		if (a.kind !== "resource" || b.kind !== "resource" || !a.rowHistory || !b.rowHistory) return
		return withRows({
			...a, ...common,
			history: [...a.history, ...b.history.slice(offset)],
			rowHistory: [...a.rowHistory, ...b.rowHistory.slice(b.rowHistory.length - b.history.length + offset)],
		}, rows)
	}
	const primary = materialize(merged.primary)
	const alternative = merged.alternative && materialize(merged.alternative)
	if (!primary || (merged.alternative && !alternative)) return
	return { primary, alternative }
}
