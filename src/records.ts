import { type AppRequest, type AppRow, matches, type Mutation } from "./applications"
import { Denied, legacyValues, sourceFields, sourceRows } from "./bindings"
import { latest, type DataResource, type Share, type Item, type Resource, viewSchema } from "./shared"
import { resolvePath } from "./grants"
import { digest } from "./storage"

export { readInputs } from "./grants"
export class RecordConflict extends Denied {}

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

const changedRows = function (source: DataResource | Resource, rows: AppRow[], mutation: Mutation) {
	if (mutation.op === "insert") {
		if (rows.length >= 500) throw new Denied("This resource already contains 500 records.")
		return [...rows, { id: crypto.randomUUID(), version: 1, values: mutation.values }]
	}
	const row = rows.find((r) => r.id === mutation.id)
	if (!row || (row.version !== mutation.version && !independentPatch(source, row, mutation)))
		throw new RecordConflict("Conflict. This record changed or was removed. Review the latest value and retry.")
	if (mutation.op === "remove") return rows.filter((r) => r !== row)
	if (!Object.keys(mutation.values).length) throw new Denied("Supply at least one changed field.")
	if (Object.entries(mutation.values).every(([key, value]) => row.values[key] === value)) return rows
	return rows.map((r) =>
		r === row ? { ...row, version: row.version + 1, values: { ...row.values, ...mutation.values } } : r,
	)
}

const replaceView = function (resource: Resource, rows: AppRow[]) {
	const { kind } = latest(resource)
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
	resource.history.push(next.data)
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
	const source = target.source
	const fingerprint = digest(JSON.stringify([path, mutation]))
	const prior = source.receipts?.find((r) => r.operation === operation)
	if (prior) {
		if (prior.digest !== fingerprint) throw new Denied("Conflict. This operation ID was already used.")
		return
	}
	const before = sourceRows(source)
	const next = changedRows(source, before, mutation)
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
	source.receipts.push({ operation, digest: fingerprint })
}
