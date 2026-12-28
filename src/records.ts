import { type AppRequest, type AppRow, type ViewPath, fieldsFor, withDefaults, validRows, matches, type Mutation } from "./applications"
import type { Delivery } from "./resource-protocol"
import { canEdit, Denied, legacyValues, sourceFields, sourceRows } from "./bindings"
import { latest, type DataResource, type Share, type Item, type Resource, viewSchema } from "./shared"
import { definitionAt, collectionOf, projectMutation } from "./layout-data"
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

export { indexView } from "./view-edits"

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
			if (!prior && change?.reset) return false
			if (!prior) continue
			const fields = fieldsFor(definitionAt(source, i + 1), row.collection)
			if (keys.some((key) => {
				const field = fieldsFor(source, row.collection)?.find((f) => f.name === key)
				const original = fields?.find((f) => field?.id ? f.id === field.id : f.name === key)
				return !original || original.type !== field?.type || prior.values[original.name] !== row.values[key]
			})) return false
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
	operation: string,
) {
	if (mutation.op === "insert") {
		if (rows.length >= 500) throw new Denied("This item has reached the limit of 500 entries.")
		// An interrupted insert may be retried against another full replica.
		// Derive the row identity from the operation so both receipts agree.
		if (rows.some(r => r.id === operation)) throw new Denied("This record already exists.")
		const collection = collectionOf(mutation.name)
		const fields = source.kind === "data" ? fieldsFor(source, mutation.name) : sourceFields(source)
		if (!fields) throw new Denied("Choose an available collection.")
		return [...rows, { id: operation, version: 1, values: withDefaults(fields, mutation.values),
			...(collection && { collection }) }]
	}
	const row = rows.find((r) => r.id === mutation.id && r.collection === collectionOf(mutation.name))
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
	if (!next.success) throw new Denied("This change doesn’t fit the original item.")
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
	const target = resolvePath(items, path, share, now).find((b) => b.name === mutation.name)
	if (!target?.writable || !target.source) throw new Denied("Edit access denied for this item.")
	const mapped = target.source.kind === "data" ? projectMutation(target.source, mutation, target.definition) : mutation
	writeSource(target.source, operation, mapped, now, path, [], "resource", { mutation })
}

export const writeFingerprint = function (
	scope: ViewPath | string, mutation: Mutation, bases: Delivery["bases"] = [], definition?: string, destination?: string,
) {
	if (definition || destination) return digest(JSON.stringify([scope, mutation, bases, definition, destination]))
	return digest(JSON.stringify(bases.length ? [scope, mutation, bases] : [scope, mutation]))
}

export const writeSource = function (
	source: DataResource | Resource,
	operation: string,
	mutation: Mutation,
	now: number,
	scope: ViewPath | string,
	bases: Delivery["bases"] = [],
	receipt: "resource" | "workspace" = "resource",
	intent?: { mutation: Mutation; bases?: Delivery["bases"]; definition?: string; destination?: string },
) {
	if (!canEdit(source)) throw new Denied("Edit access denied for this item.")
	// Keep the original view-path receipt format for existing applications.
	const fingerprint = writeFingerprint(scope, intent?.mutation ?? mutation, intent ? intent.bases : bases,
		intent?.definition, intent?.destination)
	const prior = source.receipts?.find((r) => r.operation === operation)
	if (prior) {
		if (prior.digest !== fingerprint) throw new Denied("Conflict. This operation ID was already used.")
		return prior.row
	}
	const before = sourceRows(source)
	const next = changedRows(source, before, mutation, bases, operation)
	if (source.kind === "data" && source.replica?.builtin) validatedView(source.replica.builtin, next)
	const fields = sourceFields(source)
	if (source.kind === "data" && !validRows(source, next))
		throw new Denied("Invalid record. Check the fields and linked entries. Move related entries before removing their parent.")
	if (source.kind === "resource" && !next.every((r) => !r.collection && matches(fields, r.values)))
		throw new Denied("Invalid record. Check the field names and value types.")
	// Keep the small-workspace host responsive even if a program writes in a loop.
	if (JSON.stringify(source).length + JSON.stringify(next).length > 16_000_000)
		throw new Denied("This item has reached its local history limit. Export your work in Settings.")
	if (next !== before && source.kind === "data") {
		source.history.push(
			mutation.op === "remove"
				? { rows: [], removed: mutation.id }
				: { rows: next.filter((r, i) => r !== before[i]) },
		)
	} else if (next !== before && source.kind === "resource") replaceView(source, next)
	source.updated = now
	const changed = mutation.op === "insert" ? next.at(-1) : next.find((r) => r.id === mutation.id)
	const row = changed && { id: changed.id, version: changed.version, changed: next !== before }
	// Same-owner changes have an atomic SQLite receipt. Duplicating it in
	// every resource snapshot would consume the history budget even for no-ops.
	if (receipt === "resource") {
		source.receipts ??= []
		source.receipts.push({ operation, digest: fingerprint, row })
	}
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
