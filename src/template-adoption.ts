import { v5 } from "uuid"
import { type AppRow, fieldsFor } from "./applications"
import { Denied } from "./bindings"
import { createApplication, creationIds } from "./create-application"
import type { State } from "./shared"
import { templateStructure, type TemplateDesign } from "./templates"

const uuid = function () { return crypto.randomUUID() }

// Re-key every row in one pass, including references into reusable setup.
// An adoption starts at version 1 with no prior app, trial or receipt history.
export const freshRows = function (design: TemplateDesign, rows: AppRow[], makeId: (id: string) => string = uuid): AppRow[] {
	const schema = templateStructure(design)
	const ids = new Map(rows.map((r) => [r.id, makeId(r.id)]))
	const remap = function (id: unknown) {
		const next = typeof id === "string" && ids.get(id)
		if (!next) throw new Denied("A linked entry is missing. Review this template.")
		return next
	}
	return rows.map((row) => {
		const values = { ...row.values }
		for (const field of fieldsFor(schema, row.collection) ?? [])
			if (field.references && Object.hasOwn(values, field.name)) values[field.name] = remap(values[field.name])
		return { ...row, version: 1, id: remap(row.id), values }
	})
}

export const adoptDesign = function (
	state: Pick<State, "items">, design: TemplateDesign, entries: AppRow[], now: number, id: string,
) {
	const nextId = creationIds(id)
	const reserved = new Set(state.items.map((item) => item.id))
	if (reserved.has(id)) throw new Denied("This trial has already been used.")
	reserved.add(id)
	const allocate = function (key = nextId()) {
		if (reserved.has(key)) throw new Denied("The app needs unique identifiers.")
		reserved.add(key)
		return key
	}
	const { fields, program, title, collections, views, setup = [] } = design
	const app = createApplication(state, {
		fields, program, title, records: [],
		collections: collections?.map((group) => ({ ...group, records: [] })),
	}, now, [], undefined, allocate)
	app.id = id
	app.icon = design.icon
	const data = state.items.find((item) => item.id === app.data)
	if (data?.kind === "data") {
		// An edited trial can replace or reorder entries after a lost reply.
		// A replacement must never inherit the deleted entry's identity.
		const rows = freshRows(design, [...setup, ...entries], row => allocate(v5("row/" + row, id)))
		data.history = [{ rows }]
	}
	for (const view of views) createApplication(state, { ...view, fields, records: [] }, now, [], id, allocate)
	return id
}
