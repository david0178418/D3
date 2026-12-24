import { type AppRequest, type AppRow, type ViewPath, matches, type Mutation } from "./applications"
import type { Delivery } from "./resource-protocol"
import { canEdit, Denied, legacyValues, sourceFields, sourceRows } from "./bindings"
import { latest, type DataResource, type Share, type Item, type Resource, viewSchema } from "./shared"
import { resolvePath } from "./grants"
import { digest } from "./storage"

export { readInputs } from "./grants"
export class RecordConflict extends Denied {
	constructor(
		message: string,
		readonly latest?: AppRow,
		readonly fields: string[] = [],
	) {
		super(message)
	}
}

// Old views have positional rows. Assign identities on first binding, then
// maintain them through edits by the existing renderer and guest invitations.
export const indexView = function (resource: Resource, previous?: AppRow[]) {
	const version = resource.history.length
	const view = latest(resource)
	// The original preview UI saves Undo as an edit of the preceding view.
	// Restore its identities, including deleted rows, with fresh revisions.
	const restored =
		JSON.stringify(view) === JSON.stringify(resource.history.at(-3)) ? resource.rowHistory?.at(-2) : undefined
	const rows = legacyValues(view).map((values, index) => {
		const original = restored?.[index]
		const prior = original ? previous?.find((r) => r.id === original.id) : previous?.[index]
		const id = original?.id ?? prior?.id ?? crypto.randomUUID()
		const unchanged = prior && JSON.stringify(values) === JSON.stringify(prior.values)
		return { id, version: unchanged ? prior.version : version }
	})
	resource.rowHistory ??= []
	resource.rowHistory.push(rows)
}

// Accept an older patch only when its exact base exists and none of its
// fields changed since then. A delete or an undo across deletion must conflict.
const independentPatch = function (source: DataResource | Resource, row: AppRow, mutation: Mutation) {
	if (mutation.op !== "update" || mutation.version >= row.version) return false
	const keys = Object.keys(mutation.values)
	if (source.kind === "data") {
		for (let i = source.history.length - 1; i >= 0; i--) {
			const change = source.history[i]
			if (change?.removed === row.id) return false
			const prior = change?.rows.find((r) => r.id === row.id)
			if (!prior) continue
			if (keys.some((key) => prior.values[key] !== row.values[key])) return false
			if (prior.version === mutation.version) return true
		}
	} else {
		// Legacy view indexing can start after the first saved version.
		const history = source.rowHistory ?? []
		for (let i = 1; i <= history.length; i++) {
			const rows = history.at(-i)
			const view = source.history.at(-i)
			if (!rows || !view) return false
			const index = rows.findIndex((r) => r.id === row.id)
			const values = legacyValues(view)[index]
			if (!values || keys.some((key) => values[key] !== row.values[key])) return false
			if (rows[index]?.version === mutation.version) return true
		}
	}
	return false
}

const changedRows = function (
	source: DataResource | Resource,
	rows: AppRow[],
	mutation: Mutation,
	bases: Delivery["bases"],
) {
	if (mutation.op === "insert") {
		if (rows.length >= 500) throw new Denied("This resource already contains 500 records.")
		return [...rows, { id: crypto.randomUUID(), version: 1, values: mutation.values }]
	}
	const row = rows.find((r) => r.id === mutation.id)
	if (!row)
		throw new RecordConflict(
			"Conflict. This record changed or was removed. Review the latest value and retry.",
		)
	if (mutation.op === "remove" && mutation.version !== row.version)
		throw new RecordConflict("Conflict. Review the latest record before deleting.", row)
	if (mutation.op === "update") {
		const conflicts = Object.entries(mutation.values)
			.filter(([key, value]) => {
				const version = bases.find((b) => b.field === key)?.version ?? mutation.version
				return (
					version !== row.version &&
					!independentPatch(source, row, {
						...mutation,
						version,
						values: { [key]: value },
					})
				)
			})
			.map(([key]) => key)
		if (conflicts.length) throw new RecordConflict("Conflict. Review the latest values.", row, conflicts)
	}
	if (mutation.op === "remove") return rows.filter((r) => r !== row)
	if (!Object.keys(mutation.values).length) throw new Denied("Supply at least one changed field.")
	if (Object.entries(mutation.values).every(([key, value]) => row.values[key] === value)) return rows
	return rows.map((r) =>
		r === row ? { ...row, version: row.version + 1, values: { ...row.values, ...mutation.values } } : r,
	)
}

const validatedView = function (kind: string, rows: AppRow[]) {
	const values = rows.map((r) => r.values)
	const next = viewSchema.safeParse(
		kind === "list"
			? { kind, rows: values }
			: kind === "chart"
				? { kind, bars: values }
				: kind === "document" && values.length === 1
					? { kind, ...values[0] }
					: undefined,
	)
	if (!next.success) throw new Denied("This change is incompatible with the original resource.")
	return next.data
}

const replaceView = function (resource: Resource, rows: AppRow[]) {
	resource.history.push(validatedView(latest(resource).kind, rows))
	resource.rowHistory?.push(rows.map(({ id, version }) => ({ id, version })))
}

// Resolve all permissions before consulting a receipt, including after a
// reconnect. Commit the receipt and change together in the workspace transaction.
export const writeRecord = function (items: Item[], request: AppRequest, now: number, share?: Share) {
	const { write, path } = request
	if (!write) throw new Denied("Missing operation.")
	const { operation, mutation } = write
	const target = resolvePath(items, path, share).find((b) => b.name === mutation.name)
	if (!target?.writable || !target.source) throw new Denied("Write access denied for this resource.")
	writeSource(target.source, operation, mutation, now, path)
}

export const writeSource = function (
	source: DataResource | Resource,
	operation: string,
	mutation: Mutation,
	now: number,
	scope: ViewPath | string,
	bases: Delivery["bases"] = [],
) {
	if (!canEdit(source)) throw new Denied("Write access denied for this resource.")
	// Keep the original view-path receipt format for existing applications.
	const fingerprint = digest(JSON.stringify(bases.length ? [scope, mutation, bases] : [scope, mutation]))
	const prior = source.receipts?.find((r) => r.operation === operation)
	if (prior) {
		if (prior.digest !== fingerprint) throw new Denied("Conflict. This operation ID was already used.")
		return prior.row
	}
	const before = sourceRows(source)
	const next = changedRows(source, before, mutation, bases)
	if (source.kind === "data" && source.replica?.builtin) validatedView(source.replica.builtin, next)
	const fields = sourceFields(source)
	if (!next.every((r) => matches(fields, r.values)))
		throw new Denied("Invalid record. Check the field names and value types.")
	// Keep the small-workspace host responsive even if a program writes in a loop.
	if (JSON.stringify(source).length + JSON.stringify(next).length > 16_000_000)
		throw new Denied("This resource has reached its local history limit. Export your work in Settings.")
	if (next !== before && source.kind === "data") {
		source.history.push(
			mutation.op === "remove"
				? { rows: [], removed: mutation.id }
				: { rows: next.filter((r, i) => r !== before[i]) },
		)
	} else if (next !== before && source.kind === "resource") replaceView(source, next)
	source.updated = now
	source.receipts ??= []
	const changed = mutation.op === "insert" ? next.at(-1) : next.find((r) => r.id === mutation.id)
	const row = changed && { id: changed.id, version: changed.version, changed: next !== before }
	source.receipts.push({ operation, digest: fingerprint, row })
	if (source.kind === "data" && source.replica && next !== before) {
		// Enqueue only after validating the local version. The receipt, optimistic
		// change and intent go into the same SQLite workspace transaction.
		const replica = source.replica
		if (row) replica.clock = Math.max(replica.clock, row.version)
		const localId = mutation.op === "insert" ? row?.id : undefined
		let target = mutation
		if (mutation.op !== "insert") {
			const base = replica.versions.find((v) => v.id === mutation.id)
			const prior = base?.previous?.find((b) => mutation.version <= b.through)
			target = { ...mutation, version: prior?.version ?? base?.version ?? 1 }
		}
		replica.pending.push({ operation, mutation: target, localId })
	}
	return row
}
