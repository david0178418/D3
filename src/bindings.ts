import { builtinProgram } from "./builtin-program"
import { latest, type Application, type DataResource, type Item, type Resource, type View } from "./shared"
import type { AppContext, AppRow, Field, Reference, Values } from "./applications"

export class Denied extends Error {}

export const canBind = function (item: Item) {
	if (item.kind === "data") return !item.replica || item.replica.expires > Date.now()
	return item.kind === "application" || item.kind === "resource"
}

export const canEdit = function (item: Item) {
	return (
		(item.kind === "data" && (!item.replica || item.replica.access === "edit")) ||
		(item.kind === "resource" && !item.fixed && !item.choice && latest(item).kind !== "compare")
	)
}

// Only a root owns data. An absent dataset on a valid stateless root differs
// from a broken reference, which must fail approval.
export const viewSource = function (items: Item[], rootId: string): DataResource | Resource | undefined {
	const root = items.find((item) => item.id === rootId)
	if (root?.kind === "resource") return root
	if (root?.kind === "application" && !root.personalFor) {
		if (!root.data && !root.received) return
		const source = items.find((item) => item.id === root.data)
		if (source?.kind === "data" && !!source.replica === !!root.received) return source
	}
	throw new Denied("Choose an available item.")
}

// Record requests and direct invitations operate on saved datasets only.
export const resourceSource = function (items: Item[], rootId: string): DataResource | Resource {
	const root = items.find((item) => item.id === rootId)
	const source = viewSource(items, rootId)
	if (
		!source ||
		(root?.kind === "application" && root.temporary) ||
		(source.kind === "resource" && (source.temporary || latest(source).kind === "compare"))
	)
		throw new Denied("Choose an available saved item.")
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
	if (!code) throw new Denied("Missing application version.")
	return code
}

const legacyFields: Record<View["kind"], Field[]> = {
	list: [
		{ name: "label", type: "string" },
		{ name: "group", type: "string" },
		{ name: "done", type: "boolean" },
	],
	chart: [
		{ name: "label", type: "string" },
		{ name: "value", type: "number" },
	],
	document: [{ name: "text", type: "string" }],
	compare: [{ name: "image", type: "string" }],
}

export const legacyValues = function (view: View): Values[] {
	switch (view.kind) {
		case "list":
			return view.rows
		case "chart":
			return view.bars
		case "document":
			return [{ text: view.text }]
		case "compare":
			return view.images.map((image) => ({ image }))
	}
}

export const sourceFields = function (item: Resource | DataResource) {
	return item.kind === "data" ? item.fields : legacyFields[latest(item).kind]
}

export const sourceRows = function (item: Resource | DataResource): AppRow[] {
	if (item.kind === "data") return records(item)
	return legacyValues(latest(item)).map((values, index) => {
		const row = item.rowHistory?.at(-1)?.[index]
		if (!row) throw new Denied("This item needs a record index.")
		return { ...row, values }
	})
}

// Approval and inference see the same values. Keep row metadata, histories,
// comparison pixels and invitation credentials out of that projection.
export const dataContext = function (
	item: Resource | DataResource,
	name: string,
	access: "read" | "edit" | "model",
): AppContext {
	if (!canBind(item)) throw new Denied("This input is no longer available.")
	if (access === "edit" && !canEdit(item)) throw new Denied("This item is read-only.")
	const base = { name, access, title: item.title }
	const fields = publicFields(sourceFields(item))
	if (item.kind === "data")
		return { ...base, kind: "data", fields, records: records(item).filter((r) => !r.collection).map((row) => row.values) }
	const view = latest(item)
	return { ...base, kind: view.kind, fields, records: view.kind === "compare" ? [] : legacyValues(view) }
}

export const publicFields = function (fields: Field[]) {
	return fields.map(({ id, ...field }) => field)
}

export const ownContext = function (data: DataResource | Resource, access: "read" | "edit"): AppContext[] {
	const sources = [dataContext(data, "self", access)]
	if (data.kind === "data" && data.collections) {
		const rows = records(data)
		for (const collection of data.collections) sources.push({
			name: collection.name, access, title: collection.name, kind: "data", fields: publicFields(collection.fields),
			records: rows.filter((row) => row.collection === collection.name).map((row) => row.values),
		})
	}
	return sources.map((s) => s.records.length <= 8 ? s : { ...s, total: s.records.length, records: s.records.slice(0, 8) })
}

export const modelContext = function (items: Item[], references: Reference[], app?: Application | Resource) {
	const selected = new Set(references.map((r) => r.id + (r.access === "view" ? "/view" : "/data")))
	if (
		selected.size !== references.length ||
		new Set(references.map((r) => r.name)).size !== references.length
	)
		throw new Denied("Select each dataset or view once with a unique name.")
	const sources = references.map(({ id, name, access }): AppContext => {
		const item = items.find((i) => i.id === id)
		if (!item || !canBind(item) || item.kind === "task" || item.kind === "live")
			throw new Denied("A selected item is unavailable. Review the inputs.")
		if (access === "view") {
			if (item.kind === "data" || item.defaultView) throw new Denied("Choose a view to embed.")
			return { name, access, title: item.title, kind: "view", fields: [], records: [] }
		}
		if (item.kind === "application") throw new Denied("Choose the item’s data to access its entries.")
		return dataContext(item, name, access)
	})
	if (!app) return { sources }
	if (app.kind === "resource" && (latest(app).kind !== "list" || !canEdit(app) || app.defaultView))
		throw new Denied("Choose an editable list.")
	if (app.kind === "application" && (app.received || app.personalFor)) throw new Denied("Only the owner can change this view.")
	const data = viewSource(items, app.id)
	if (data && selected.has(data.id + "/data"))
		throw new Denied("This view already has access to its own records.")
	if (data) sources.unshift(...ownContext(data, "edit"))
	return {
		sources,
		previous: { program: app.kind === "resource" ? builtinProgram(app, true) : currentProgram(app), fields: data ? publicFields(sourceFields(data)) : [] },
	}
}

// This first, optional model call receives only owner-approved catalog entries.
// Its numbered suggestions carry no permission to read or edit records.
export const catalog = function (items: Item[], ids: string[]) {
	return ids.map((id, index) => {
		const item = items.find((i) => i.id === id)
		if (!item || !canBind(item) || item.kind === "task" || item.kind === "live")
			throw new Denied("A catalog entry is unavailable. Review the selection again.")
		return {
			number: index + 1,
			title: item.title,
			kind: item.kind === "resource" ? latest(item).kind : item.kind,
			fields: item.kind === "application" ? [] : publicFields(sourceFields(item)),
		}
	})
}
