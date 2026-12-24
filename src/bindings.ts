import { latest, type Application, type DataResource, type Item, type Resource, type View } from "./shared"
import type { AppContext, AppRow, Field, Reference, Values } from "./applications"

export class Denied extends Error {}

export const canBind = function (item: Item) {
	if (item.kind === "data") return !item.replica
	if (item.kind === "application") return !item.received && !item.personalFor
	return item.kind === "resource" && !item.temporary
}

export const canEdit = function (item: Item) {
	return (
		(item.kind === "data" && (!item.replica || item.replica.access === "edit")) ||
		(item.kind === "resource" &&
			!item.fixed &&
			!item.temporary &&
			!item.choice &&
			latest(item).kind !== "compare")
	)
}

// Only library roots can authorize a personal view or a record request.
// Never follow another binding, a live alias or a transient conversation reply.
export const resourceSource = function (items: Item[], rootId: string): DataResource | Resource {
	const root = items.find((item) => item.id === rootId)
	if (root?.kind === "resource" && !root.temporary && latest(root).kind !== "compare") return root
	if (root?.kind === "application" && !root.personalFor) {
		const source = items.find((item) => item.id === root.data)
		if (source?.kind === "data" && !!source.replica === !!root.received) return source
	}
	throw new Denied("Choose an available saved resource.")
}

// Version one holds the initial records. Subsequent versions store only
// the changed record or deletion, preserving insertion order on replay.
export const records = function (data: DataResource, version = data.history.length) {
	const rows = new Map<string, AppRow>()
	for (const change of data.history.slice(0, version)) {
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
		if (!row) throw new Denied("This resource needs a record index.")
		return { ...row, values }
	})
}

// Use the identical projection for approval and inference. No histories, pixels,
// invitations, unrelated items or storage IDs cross this boundary.
const context = function (item: Item | undefined, name: string, access: Reference["access"]): AppContext {
	if (!item || !canBind(item) || item.kind === "task" || item.kind === "live")
		throw new Denied("A selected resource is unavailable. Review the inputs.")
	if (access === "edit" && !canEdit(item)) throw new Denied("This resource is read-only.")
	if ((access === "view") !== (item.kind === "application"))
		throw new Denied("Use an application as a view and select its data separately.")
	const base = { name, access, title: item.title }
	if (item.kind === "application") return { ...base, kind: "application", fields: [], records: [] }
	const fields = sourceFields(item)
	if (item.kind === "data")
		return { ...base, kind: "data", fields, records: records(item).map((row) => row.values) }
	const view = latest(item)
	return { ...base, kind: view.kind, fields, records: view.kind === "compare" ? [] : legacyValues(view) }
}

export const modelContext = function (items: Item[], references: Reference[], app?: Application) {
	if (
		new Set(references.map((r) => r.id)).size !== references.length ||
		new Set(references.map((r) => r.name)).size !== references.length
	)
		throw new Denied("Select each source once with a unique name.")
	const sources = references.map((ref) =>
		context(
			items.find((item) => item.id === ref.id),
			ref.name,
			ref.access,
		),
	)
	if (!app) return { sources }
	const data = items.find((item) => item.id === app.data)
	if (data?.kind !== "data") throw new Denied("Application data unavailable.")
	return {
		sources: [context(data, "self", "edit"), ...sources],
		previous: { program: currentProgram(app), fields: data.fields },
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
			fields: item.kind === "application" ? [] : sourceFields(item),
		}
	})
}
