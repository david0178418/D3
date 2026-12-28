import { v5 } from "uuid"
import { pin, seedCollections } from "./app-evolution"
import {
	applicationDefinitionSchema, fieldsFor, validRows, withDefaults, type AppOutput, type Reference,
} from "./applications"
import { Denied, modelContext, publicFields, viewSource } from "./bindings"
import { definitionAt } from "./layout-data"
import type { Application, DataResource, State } from "./shared"

// Retrying a creation on another desktop must address the same datasets,
// rows and views, including any edits queued against the first attempt.
export const creationIds = function (operation: string) {
	let index = 0
	return function () { return v5("app/" + index++, operation) }
}

// Generated apps and templates follow the same creation path.
// Extra views reuse the owner's data, including the absence of a dataset.
export const createApplication = function (
	state: Pick<State, "items">,
	definition: Pick<AppOutput, "title" | "fields" | "program" | "records" | "collections">,
	now: number,
	references: Reference[] = [],
	personalFor?: string,
	makeId: () => string = () => crypto.randomUUID(),
): Application {
	const { title, program, fields, records, collections } = applicationDefinitionSchema.parse(definition)
	const base = function (title: string) {
		return { id: makeId(), title, updated: now, life: { pinned: false } }
	}
	if (collections?.length && (personalFor || !fields.length))
		throw new Denied("Only an app that owns its records can add collections.")
	// Revalidate after generation in case a selected resource disappeared.
	modelContext(state.items, references)
	let dataId: string | undefined
	if (personalFor) {
		const source = viewSource(state.items, personalFor)
		if (records.length || JSON.stringify(fields) !== JSON.stringify(source ? publicFields(source.fields) : []))
			throw new Denied("A personal view cannot replace records or change their fields.")
		dataId = source?.id
	} else if (fields.length) {
		const seeds = seedCollections(collections, makeId)
		const data: DataResource = {
			...base(title + " · data"),
			kind: "data",
			fields,
			receipts: [],
			collections: seeds.collections,
			history: [{ rows: [
				...records.map((values) => ({ id: makeId(), version: 1, values: withDefaults(fields, values) })),
				...seeds.rows,
			] }],
		}
		const initial = data.history[0]?.rows ?? []
		for (const row of initial) {
			for (const field of fieldsFor(data, row.collection) ?? []) {
				const value = row.values[field.name]
				if (!field.references || typeof value !== "string" || !/^@\d+$/.test(value)) continue
				const linked = initial.filter(r => (r.collection ?? "self") === field.references)[Number(value.slice(1)) - 1]
				if (linked) row.values[field.name] = linked.id
			}
		}
		if (!validRows(data, initial)) throw new Denied("Check the initial entries and their links.")
		state.items.push(data)
		dataId = data.id
	}
	const app: Application = {
		...base(title),
		kind: "application",
		data: dataId,
		personalFor,
		history: [program],
		disconnected: [],
		bindings: references.filter((ref) => ref.access !== "model"),
	}
	for (const { id, name } of [{ id: dataId, name: "self" }, ...app.bindings]) {
		const source = state.items.find((item) => item.id === id)
		if (source?.kind === "data" && source.definitions)
			pin(app, name, 1, definitionAt(source).id, source.history.length)
	}
	state.items.push(app)
	return app
}
