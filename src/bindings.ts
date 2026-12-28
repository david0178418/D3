import type { Application, DataResource, Item } from "./shared"
import type { AppContext, AppRow, Field, Reference } from "./applications"
import { Denied } from "./denied"
export { Denied }

export const canBind = function (item: Item) {
	if (item.kind === "data") return !item.replica || item.replica.expires > Date.now()
	return item.kind === "application"
}

export const canEdit = function (item: Item) {
	return item.kind === "data" && (!item.replica || item.replica.access === "edit")
}

// Only a root owns data. An absent dataset on a valid stateless root differs
// from a broken reference, which must fail approval.
export const viewSource = function (items: Item[], rootId: string): DataResource | undefined {
	const root = items.find((item) => item.id === rootId)
	if (root?.kind === "application" && !root.personalFor) {
		if (!root.data && !root.received) return
		const source = items.find((item) => item.id === root.data)
		if (source?.kind === "data" && !!source.replica === !!root.received) return source
	}
	throw new Denied("Choose an available app.")
}

// Record requests and direct invitations require a dataset.
export const resourceSource = function (items: Item[], rootId: string): DataResource {
	const source = viewSource(items, rootId)
	if (!source)
		throw new Denied("Choose an app with available records.")
	return source
}

// Version one holds the initial records. Subsequent versions store only
// the changed record or deletion, preserving insertion order on replay.
export const records = function (data: DataResource, version = data.history.length) {
	const rows = new Map<string, AppRow>()
	for (const change of data.history.slice(0, version)) {
		if (change.reset) rows.clear()
		if (change.removed) rows.delete(change.removed)
		for (const row of change.rows) rows.set(row.id, row)
	}
	if (data.replica && version === data.history.length) {
		// Reestablish the owner's ordering after concurrent inserts, followed
		// by any new rows that still have local-only IDs.
		const ordered: AppRow[] = []
		for (const { id } of data.replica.versions) {
			const row = rows.get(id)
			if (row) ordered.push(row)
			rows.delete(id)
		}
		return [...ordered, ...rows.values()]
	}
	return Array.from(rows.values())
}

export const currentProgram = function (app: Application) {
	const code = app.history.at(-1)
	if (!code) throw new Denied("Missing app version.")
	return code
}

// Approval and inference see the same values. A file travels through the
// permission-checked runtime binding, never through ordinary model context.
const projectedRecords = function (rows: AppRow[]) {
	return {
		records: rows.map(({ values }) => values),
		...(rows.some(row => row.file) && { hasFiles: true }),
	}
}

export const dataContext = function (
	item: DataResource,
	name: string,
	access: "read" | "edit" | "model",
): AppContext {
	if (!canBind(item)) throw new Denied("This input is no longer available.")
	if (access === "edit" && !canEdit(item)) throw new Denied("This item is read-only.")
	return {
		name, access, title: item.title, kind: "data", fields: publicFields(item.fields),
		...projectedRecords(records(item).filter(row => !row.collection)),
	}
}

export const publicFields = function (fields: Field[]) {
	return fields.map(({ id, ...field }) => field)
}

export const ownContext = function (data: DataResource, access: "read" | "edit"): AppContext[] {
	const sources = [dataContext(data, "self", access)]
	if (data.collections) {
		const rows = records(data)
		for (const collection of data.collections) sources.push({
			name: collection.name, access, title: collection.name, kind: "data", fields: publicFields(collection.fields),
			...projectedRecords(rows.filter(row => row.collection === collection.name)),
		})
	}
	return sources.map((s) => s.records.length <= 8 ? s : { ...s, total: s.records.length, records: s.records.slice(0, 8) })
}

export const modelContext = function (items: Item[], references: Reference[], app?: Application) {
	const selected = new Set(references.map((r) => r.id + (r.access === "view" ? "/view" : "/data")))
	if (
		selected.size !== references.length ||
		new Set(references.map((r) => r.name)).size !== references.length
	)
		throw new Denied("Select each dataset or view once with a unique name.")
	const sources = references.map(({ id, name, access }): AppContext => {
		const item = items.find((i) => i.id === id)
		if (!item || !canBind(item) || item.kind === "task")
			throw new Denied("A selected item is unavailable. Review the inputs.")
		if (access === "view") {
			if (item.kind === "data" || item.defaultView) throw new Denied("Choose a view to embed.")
			return { name, access, title: item.title, kind: "view", fields: [], records: [] }
		}
		if (item.kind === "application") throw new Denied("Choose the app’s data to access its entries.")
		return dataContext(item, name, access)
	})
	if (!app) return { sources }
	if (app.received || app.personalFor) throw new Denied("Only the owner can change this view.")
	const data = viewSource(items, app.id)
	if (data && selected.has(data.id + "/data"))
		throw new Denied("This view already has access to its own records.")
	if (data) sources.unshift(...ownContext(data, "edit"))
	return {
		sources,
		previous: { program: currentProgram(app), fields: data ? publicFields(data.fields) : [] },
	}
}

// This first, optional model call receives only owner-approved catalog entries.
// Its numbered suggestions carry no permission to read or edit records.
export const catalog = function (items: Item[], ids: string[]) {
	return ids.map((id, index) => {
		const item = items.find((i) => i.id === id)
		if (!item || !canBind(item) || item.kind === "task")
			throw new Denied("A catalog entry is unavailable. Review the selection again.")
		return {
			number: index + 1,
			title: item.title,
			kind: item.kind,
			fields: item.kind === "application" ? [] : publicFields(item.fields),
		}
	})
}
