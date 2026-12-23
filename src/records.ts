import {
	type AppInput,
	type AppRequest,
	type AppRow,
	matches,
	type Mutation,
	type ViewPath,
} from "./applications"
import { canEdit, Denied, legacyValues, sourceFields, sourceRows } from "./bindings"
import { latest, type Application, type Item, type Resource, viewSchema } from "./shared"
import { digest } from "./storage"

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

const resolvePath = function (items: Item[], path: ViewPath) {
	const ancestors: Application[] = []
	for (const { id, version } of path) {
		const app = items.find((item) => item.id === id)
		if (app?.kind !== "application" || app.history.length !== version)
			throw new Denied("The application changed or is unavailable. Reopen it.")
		if (
			ancestors.some(
				(parent) => parent.id === id || !parent.bindings.some((b) => b.id === id && b.access === "view"),
			)
		)
			throw new Denied("This nested view is unavailable or circular.")
		ancestors.push(app)
	}
	const app = ancestors.pop()
	if (!app) throw new Denied("Open an application first.")
	const bindings = [{ name: "self", id: app.data, access: "edit" }, ...app.bindings]
	return bindings
		.filter((b) => b.access === "read" || b.access === "edit")
		.map((b) => {
			const item = items.find((i) => i.id === b.id)
			const source =
				item?.kind === "data" || (item?.kind === "resource" && !item.temporary) ? item : undefined
			const grants = ancestors.map((parent) => parent.bindings.find((grant) => grant.id === b.id)?.access)
			const allowed = grants.every((g) => g === "read" || g === "edit")
			const writable = !!source && b.access === "edit" && grants.every((g) => g === "edit") && canEdit(source)
			return { name: b.name, writable, source: allowed ? source : undefined }
		})
}

export const readInputs = function (items: Item[], path: ViewPath): AppInput[] {
	return resolvePath(items, path).map(({ name, writable, source }) =>
		source
			? { name, writable, rows: sourceRows(source) }
			: { name, writable: false, rows: [], error: "Resource unavailable or access removed." },
	)
}

const changedRows = function (rows: AppRow[], mutation: Mutation) {
	if (mutation.op === "insert") {
		if (rows.length >= 500) throw new Denied("This resource already contains 500 records.")
		return [...rows, { id: crypto.randomUUID(), version: 1, values: mutation.values }]
	}
	const row = rows.find((r) => r.id === mutation.id)
	if (!row || row.version !== mutation.version)
		throw new Denied("Conflict. This record changed or was removed. Review the latest value and retry.")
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
export const writeRecord = function (items: Item[], request: AppRequest, now: number) {
	const { write, path } = request
	if (!write) throw new Denied("Missing operation.")
	const { operation, mutation } = write
	const target = resolvePath(items, path).find((b) => b.name === mutation.name)
	if (!target?.writable || !target.source) throw new Denied("Write access denied for this resource.")
	const source = target.source
	const fingerprint = digest(JSON.stringify([path, mutation]))
	const prior = source.receipts?.find((r) => r.operation === operation)
	if (prior) {
		if (prior.digest !== fingerprint) throw new Denied("Conflict. This operation ID was already used.")
		return
	}
	const before = sourceRows(source)
	const next = changedRows(before, mutation)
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
