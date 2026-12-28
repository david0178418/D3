import { isDeepStrictEqual } from "node:util"
import { z } from "zod"
import { digest } from "./storage"
import { fieldsFor, validRows, type AppRow, type Values } from "./applications"
import { records } from "./bindings"
import { currentField } from "./layout-data"
import type { DataResource } from "./shared"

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
	definition: z.uuid().optional(),
	fields: z.record(z.string(), z.object({
		hash: z.string().length(64),
		clock: clockSchema.optional(),
	})).optional(),
}))
type Clocks = z.infer<typeof recordClocks>
const fieldClock = function (entry: Clocks[string], key: string) {
	return entry.fields?.[key]?.clock ?? entry.clock
}

// Field clocks must follow a renamed field, never a new one that reuses
// its old name. Unversioned clocks describe the original definition.
const alignClock = function (source: DataResource, row: AppRow, stamp?: Clocks[string]) {
	if (!stamp?.fields || !source.definitions ||
		stamp.definition === source.definitions.at(-1)?.id) return stamp
	const prior = stamp.definition ?
		source.definitions.find((d) => d.id === stamp.definition) : source.definitions[0]
	const renamed = Object.entries(stamp.fields).flatMap(([name, value]) => {
		const field = prior && currentField(source, prior, row.collection ?? "self", name)
		return field ? [[field.name, value] as const] : []
	})
	return { ...stamp, fields: Object.fromEntries(renamed) }
}

const fieldHashes = function (row: AppRow) {
	return Object.entries(row.values).map(([key, value]) => [key, digest(JSON.stringify(value))] as const)
}

// Two desktops can independently receive the same creation before syncing.
// Its seed values precede every edit on either desktop. Starting from them
// also tracks rows deleted before the first capture.
const initialClocks = function (source: DataResource): Clocks {
	const initial = byId(source.history[0]?.rows ?? [])
	const baseline: Clocks = Object.fromEntries([...initial.values()].map(row => [row.id, {
		clock: {}, definition: source.definitions?.[0]?.id,
		fields: Object.fromEntries(fieldHashes(row).map(([key, hash]) => [key, { hash }])),
	}]))
	// An edit and a subsequent undo before the first capture are still a
	// local decision. Only untouched seed fields get the shared baseline.
	for (const change of source.history.slice(1)) {
		if (change.reset) {
			for (const stamp of Object.values(baseline)) stamp.fields = {}
			break
		}
		const removed = change.removed && baseline[change.removed]
		if (removed) removed.fields = {}
		for (const row of change.rows) {
			const fields = baseline[row.id]?.fields
			const seed = initial.get(row.id)
			if (!fields || !seed) continue
			for (const name of Object.keys(fields))
				if (row.values[name] !== seed.values[name]) delete fields[name]
		}
	}
	return baseline
}

// A history replay can interleave branches, so its common prefix isn't a
// causal ancestor. Track the last edit of each field, including edits which
// restore an earlier value, and retain deletion clocks for missing rows.
export const trackRecords = function (source: DataResource, clock: Clock, prior = initialClocks(source), other?: Clocks) {
	if (source.replica) return
	const rows = byId(records(source))
	const result: Clocks = {}
	for (const id of new Set([...rows.keys(), ...Object.keys(prior), ...Object.keys(other ?? {})])) {
		const row = rows.get(id)
		const a = row ? alignClock(source, row, prior[id]) : prior[id]
		const b = row ? alignClock(source, row, other?.[id]) : other?.[id]
		const merged = other && (a || b) ? union(a?.clock ?? {}, b?.clock ?? {}) : undefined
		if (!row) {
			result[id] = { clock: merged ?? (a && !a.fields ? a.clock : clock) }
			continue
		}
		const hashes = fieldHashes(row)
		const unchanged = a?.fields && hashes.every(([key, hash]) => a.fields?.[key]?.hash === hash)
		const revision = merged ?? (unchanged ? a.clock : clock)
		const fields = Object.fromEntries(hashes.map(([key, hash]) => {
			const left = a?.fields?.[key] && fieldClock(a, key)
			const right = b?.fields?.[key] && fieldClock(b, key)
			const changed = other ? union(left ?? {}, right ?? {}) :
				a?.fields?.[key]?.hash === hash ? left : clock
			return [key, { hash, clock: changed && !same(changed, revision) ? changed : undefined }]
		}))
		result[id] = {
			clock: revision, fields,
			definition: source.definitions?.at(-1)?.id,
		}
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
		if (x.collection !== y.collection || !same(x.file, y.file)) return
		// An absent optional value is unknown. Adding it on one peer
		// should not conflict with a change to another field.
		const chosen = { ...y.values, ...x.values }
		const other = { ...x.values, ...y.values }
		for (const [key, value] of Object.entries(x.values)) {
			const prior = before?.values[key]
			const next = y.values[key]
			if (next === undefined || next === value) continue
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
		primary.push({ ...x, values: chosen, version })
		alternative.push({ ...y, values: other, version })
	}
	if (primary.length > 500 || alternative.length > 500) return
	return { primary, alternative: same(primary, alternative) ? undefined : alternative }
}

const structure = function (item: DataResource) {
	const { updated, receipts, history, ...metadata } = item
	return metadata
}

const withRows = function (item: DataResource, rows: AppRow[]): DataResource | undefined {
	if (!validRows(item, rows)) return
	const data = { ...item, history: [...item.history] }
	const final = byId(rows)
	const replay = byId(records(data))
	for (const id of replay.keys()) if (!final.has(id)) data.history.push({ removed: id, rows: [] })
	const changed = rows.filter((row) => !same(row, replay.get(row.id)))
	if (changed.length) data.history.push({ rows: changed })
	return data
}

// Choosing the other branch is a fresh edit. Keep later independent edits
// and advance row versions so previously opened forms cannot overwrite it.
export const resolveRecords = function (atConflict: AppRow[], choice: DataResource, current: DataResource) {
	if (!same(structure(choice), structure(current))) return
	const rows = mergeRows(atConflict, records(choice), records(current))
	if (rows) return withRows({ ...current, updated: Date.now() }, rows.primary)
}

export const combinedReceipts = function (a: DataResource, b: DataResource) {
	const receipts = new Map(a.receipts.map((r) => [r.operation, r]))
	for (const r of b.receipts) {
		const prior = receipts.get(r.operation)
		if (prior && !same(prior, r)) {
			if (prior.digest !== r.digest || (prior.row && r.row && prior.row.id !== r.row.id)) return
			// A lost reply can send the same change to both desktops. The
			// sender needs the row to retire its operation. Confirm only the
			// earlier field base and never advance an outstanding delete.
			const row = prior.row ?? r.row
			const version = prior.row && r.row ? Math.min(prior.row.version, r.row.version) : row?.version
			receipts.set(r.operation, {
				operation: r.operation, digest: r.digest,
				row: row && version !== undefined ? { id: row.id, version, changed: false } : undefined,
			})
			continue
		}
		receipts.set(r.operation, r)
	}
	return [...receipts.values()]
}

// Translate through a known ancestor only. A field that no longer fits,
// a missing parent or an ambiguous insert needs a whole-app choice.
const alignRows = function (target: DataResource, prior: DataResource, stamps: Clocks) {
	const definitions = target.definitions
	const existing = prior.definitions?.at(-1)
	const before = existing ? definitions?.find((d) => d.id === existing.id) : definitions?.[0]
	if (!before || before.id === definitions?.at(-1)?.id) return
	if (!existing && !same(before.fields.map(({ name, type }) => ({ name, type })),
		prior.fields.map(({ name, type }) => ({ name, type })))) return
	const rowsById = byId(records(target))
	const rows: AppRow[] = []
	const clocks = { ...stamps }
	for (const row of records(prior)) {
		const oldFields = fieldsFor(before, row.collection)
		const current = fieldsFor(target, row.collection)
		if (!oldFields || !current) return
		const values: Values = {}
		for (const old of oldFields) {
			const value = row.values[old.name]
			if (!Object.hasOwn(row.values, old.name) || value === undefined) continue
			const field = currentField(target, before, row.collection ?? "self", old.name)
			if (!field) return
			values[field.name] = value
		}
		for (const field of current) {
			if (Object.hasOwn(values, field.name) || field.optional) continue
			const parents = field.references ? [...rowsById.values()].filter((row) =>
				(row.collection ?? "self") === field.references) : []
			const value = rowsById.get(row.id)?.values[field.name] ?? field.default ??
				(parents.length === 1 ? parents[0]?.id : undefined)
			if (value === undefined) return
			values[field.name] = value
		}
		const stamp = alignClock(target, row, stamps[row.id])
		if (stamp) clocks[row.id] = stamp
		rows.push({ ...row, values })
	}
	return { rows, clocks }
}

export const mergeRecords = function (a: DataResource, b: DataResource, left: Clocks, right: Clocks) {
	if (a.replica || b.replica) return
	// The same creation ID with different seed records is a competing
	// adoption, not a retry. Keep both versions for the owner to review.
	if (!same(a.history[0], b.history[0])) return
	const revised = !same(structure(a), structure(b))
	const aligned = revised ? alignRows(a, b, right) : undefined
	if (revised && !aligned) return
	const merged = mergeRows([], records(a), aligned?.rows ?? records(b), { left, right: aligned?.clocks ?? right })
	const receipts = combinedReceipts(a, b)
	if (!merged || !receipts) return
	const common = { updated: Math.max(a.updated, b.updated), receipts }
	let offset = 0
	while (offset < Math.min(a.history.length, b.history.length) && same(a.history[offset], b.history[offset]))
		offset++
	const materialize = function (rows: AppRow[]): DataResource | undefined {
		// The old branch uses different fields. Append only its translated
		// changes, never splice old records behind the new definition.
		if (revised) return withRows({ ...a, ...common }, rows)
		return withRows({ ...a, ...common, history: [...a.history, ...b.history.slice(offset)] }, rows)
	}
	const primary = materialize(merged.primary)
	const alternative = merged.alternative && materialize(merged.alternative)
	if (!primary || (merged.alternative && !alternative)) return
	return { primary, alternative }
}
