import {
	fieldsFor, fieldsSchema, validRows, withDefaults, type AppOutput, type AppRow,
	type Collection, type Definition, type Field, type Values,
} from "./applications"
import { canEdit, Denied, legacyValues, records, sourceFields } from "./bindings"
import { builtinProgram } from "./builtin-program"
import { acceptsForm, compatible, definitionAt, layoutDefinition, layoutStamp, projectRows } from "./layout-data"
import { latest, type Application, type DataResource, type Item, type Resource, type Task } from "./shared"

type Proposal = NonNullable<Task["proposal"]>
type Plan = NonNullable<Proposal["plan"]>
const id = function () { return crypto.randomUUID() }
const identify = function (fields: Field[]) {
	return fields.map((field) => ({ ...field, id: field.id ?? id() }))
}

export const seedCollections = function (seeds: AppOutput["collections"]) {
	const rows: AppRow[] = []
	const collections = seeds?.map(({ name, fields, records }): Collection => {
		for (const values of records) rows.push({
			id: id(), version: 1, collection: name, values: withDefaults(fields, values),
		})
		return { id: id(), name, fields: identify(fields) }
	})
	return { rows, collections }
}

// The copy has its own row namespace, including all links between collections.
export const independentData = function (source: DataResource, title: string, now: number, at = source.history.length): DataResource {
	const { fields, collections } = definitionAt(source, at)
	const rows = records(source, at)
	const ids = new Map(rows.map((row) => [row.id, id()]))
	const copied = rows.map((row) => {
		const values = { ...row.values }
		for (const field of fieldsFor({ fields, collections }, row.collection) ?? []) {
			const value = values[field.name]
			if (field.references && typeof value === "string") {
				const mapped = ids.get(value)
				if (!mapped) throw new Denied("An entry is missing its related record.")
				values[field.name] = mapped
			}
		}
		return { ...row, id: ids.get(row.id) ?? id(), version: 1, values }
	})
	if (!validRows({ fields, collections }, copied)) throw new Denied("Check the related entries before copying.")
	return {
		kind: "data", title: title + " · data", id: id(), life: { pinned: false }, updated: now,
		fields, collections, receipts: [], history: [{ rows: copied }],
	}
}

const convert = function (value: Values[string] | undefined, field: Field) {
	if (value === undefined || typeof value === field.type) return value
	if (field.type === "string") return String(value)
	if (typeof value !== "string") return
	const text = value.trim()
	if (field.type === "number" && /^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(text) && Number.isFinite(Number(text)))
		return Number(text)
	if (field.type === "boolean" && /^(true|false)$/i.test(text)) return text.toLowerCase() === "true"
}

const migrate = function (data: DataResource, proposal: Proposal, plan: Plan, now: number) {
	const previous: Definition = data.definitions?.at(-1) ?? {
		id: data.id, from: 1, fields: identify(data.fields),
		collections: data.collections?.map((c) => ({ ...c, fields: identify(c.fields) })),
	}
	const { mappings = [], retire = [], mode } = plan.change
	const added = seedCollections(plan.collections)
	const collections = [...previous.collections ?? [], ...added.collections ?? []]
	const before = records(data)
	const oldFields = previous.fields
	const input = function (key: string) { return oldFields.find((field) => field.name === key) }
	const targets = new Set(proposal.fields.map((field) => field.name))
	if (new Set(mappings.map((m) => m.to)).size !== mappings.length ||
		mappings.some((m) => !targets.has(m.to) || (m.from && !input(m.from))) ||
		retire.some((key) => !input(key) || targets.has(key)))
		throw new Denied("The suggested fields do not match the original app. Ask for a revised plan.")
	const used = new Set<string>()
	const descriptions: string[] = []
	const fields: Field[] = []
	const rows: AppRow[] = before.map((row) => row.collection ? row : { ...row, values: {} })
	for (const requested of proposal.fields) {
		const field: Field = { ...requested, id: id() }
		const mapping = mappings.find((m) => m.to === field.name)
		const original = input(mapping?.from ?? field.name)
		const simple = original && !mapping?.split && mapping?.parentIndex === undefined &&
			original.type === field.type && original.references === field.references
		if (simple && original.id && !used.has(original.name) && !retire.includes(original.name) &&
			(original.name === field.name || !targets.has(original.name))) {
			field.id = original.id
			used.add(original.name)
			if (field.name !== original.name) descriptions.push("Rename " + original.name + " to " + field.name + ".")
		} else if (!original) descriptions.push("Add " + field.name + ".")
		const parent = mapping?.parentIndex === undefined ? undefined :
			added.rows.filter((row) => row.collection === field.references)[mapping.parentIndex]
		if (mapping?.parentIndex !== undefined && (!field.references || !parent || mapping.from || mapping.split))
			throw new Denied("Choose a new related entry to group the existing records.")
		if (parent) descriptions.push("Group existing entries under " + Object.values(parent.values).join(" · ") + ".")
		let unknown = 0
		for (const [index, row] of rows.entries()) {
			if (row.collection) continue
			const old = before[index]?.values
			const raw = original && old && Object.hasOwn(old, original.name) ? old[original.name] : undefined
			const split = mapping?.split
			const part = !split ? raw : typeof raw === "string" && raw.includes(split.separator)
				? raw.split(split.separator)[split.index]?.trim() : undefined
			const value = parent?.id ?? convert(part, field)
			if (value === undefined) {
				field.optional = true
				if (raw !== undefined) unknown++
			} else row.values[field.name] = value
		}
		if (unknown) descriptions.push(unknown + " entries have an unknown " + field.name +
			". Their original values remain in " + (mode === "copy" ? "the original app." : "record history."))
		fields.push(field)
	}
	for (const old of oldFields) {
		if (used.has(old.name) || retire.includes(old.name)) continue
		if (mode === "copy" || targets.has(old.name)) {
			descriptions.push("The original " + old.name + " stays in " + (mode === "copy" ? "the source app." : "record history."))
			continue
		}
		// Omitting a control does not authorize deleting its saved values.
		fields.push({ ...old, optional: true })
		descriptions.push("Keep " + old.name + " in the records even when hidden.")
		for (const [index, row] of rows.entries()) {
			const values = before[index]?.values
			if (row.collection || !values || !Object.hasOwn(values, old.name)) continue
			const value = values[old.name]
			if (value !== undefined) row.values[old.name] = value
		}
	}
	const next: Definition = {
		id: id(), from: data.history.length + 1, fields, collections: collections.length ? collections : undefined,
	}
	const all = [...rows, ...added.rows]
	if (!fieldsSchema.safeParse(fields).success || collections.length > 12 || !validRows(next, all))
		throw new Denied("The proposed fields or links do not fit these entries. Keep the original app and revise the request.")
	const updated: DataResource = {
		...data, fields, collections: next.collections, updated: now,
		definitions: [...data.definitions ?? [previous], next],
		history: [...data.history, { reset: true, rows: all }],
	}
	if (JSON.stringify(updated).length > 16_000_000)
		throw new Denied("This change would exceed the local history limit. Export your work in Settings.")
	return { updated, previous, next, descriptions }
}

export const pin = function (app: Application, name: string, version: number, definition: string, at: number) {
	app.schemas ??= []
	app.schemas = app.schemas.filter((entry) => entry.name !== name || entry.version !== version)
	app.schemas.push({ name, version, definition, at })
	app.schemas.sort((a, b) => a.version - b.version)
}

const fromList = function (resource: Resource, now: number): { app: Application; data: DataResource } {
	if (!canEdit(resource) || latest(resource).kind !== "list" || resource.defaultView)
		throw new Denied("Only an editable checklist can become an app.")
	const { title, life, task, temporary, preferredView } = resource
	const data: DataResource = {
		id: id(), kind: "data", life: { pinned: false }, updated: now, convertedFrom: resource.id,
		title: title + " · data", fields: sourceFields(resource), receipts: resource.receipts ?? [],
		history: resource.history.map((view, index) => {
			const indexed = resource.rowHistory?.at(index - resource.history.length)
			return {
				reset: true,
				rows: legacyValues(view).map((values, i) => ({
					...(indexed?.[i] ?? { id: id(), version: index + 1 }), values,
				})),
			}
		}),
	}
	return { data, app: {
		id: resource.id, kind: "application", data: data.id, title, life, task, temporary, preferredView,
		history: [builtinProgram(resource, true, "restored")], updated: now, bindings: [], disconnected: [],
	} }
}

const owner = function (items: Item[], root: Application | Resource, now: number) {
	if (root.kind === "resource") return fromList(root, now)
	const data = items.find((item) => item.id === root.data)
	if (root.personalFor || root.received || root.defaultView || data?.kind !== "data" || data.replica)
		throw new Denied("Only the owner can change this app’s records.")
	return { app: structuredClone(root), data }
}

// Keep prior aliases for the existing code. A newly generated program sees the
// same current field names that were shown during provider approval.
const bindVersion = function (items: Item[], app: Application, name: string, source?: string) {
	const data = items.find((i) => i.id === source)
	if (data?.kind !== "data") return
	const schema = definitionAt(data)
	if (!data.replica || data.definitions) {
		if (!layoutStamp(app, name, 1)) pin(app, name, 1, schema.id, data.history.length)
		const prior = layoutStamp(app, name)
		pin(app, name, app.history.length, prior?.definition ?? schema.id, data.history.length)
		pin(app, name, app.history.length + 1, schema.id, data.history.length)
	}
}

export const stageLayout = function (items: Item[], root: Application, proposal: Proposal, now: number) {
	const app = structuredClone(root)
	app.bindings.push(...proposal.additions ?? [])
	for (const { name, id } of app.bindings) bindVersion(items, app, name, id)
	bindVersion(items, app, "self", app.data)
	app.history.push(proposal.program)
	app.updated = now
	return { app, items: items.map((item) => item === root ? app : item), descriptions: [] }
}

// Copy the names the running program expects, even after restoring an earlier
// layout. Keep newer fields too, with the current snapshot in record history.
export const copyAliases = function (original: Application, source: DataResource | undefined,
	copy: Application, data: DataResource | undefined) {
	for (const { name } of copy.bindings) {
		const stamp = layoutStamp(original, name)
		if (stamp) pin(copy, name, 1, stamp.definition, stamp.at)
	}
	if (!data || !source) return
	const earlier = layoutDefinition(original, source, "self")
	if (!earlier) return
	const projected = ["self", ...earlier.collections?.map((c) => c.name) ?? []]
		.flatMap((name) => projectRows(data, name, earlier))
	if (!validRows(earlier, projected))
		throw new Denied("Restore the current layout before copying this app.")
	data.definitions = [{ ...earlier, from: 1 }, { ...definitionAt(data), from: 2 }]
	data.history = [{ rows: projected }, { rows: records(data), reset: true }]
	pin(copy, "self", 1, earlier.id, 1)
}

// Construct an unpublished projection for the sandbox. Apply reruns the same
// bounded operations over the revalidated local rows, never provider-supplied rows.
export const stage = function (items: Item[], proposal: Proposal, now: number) {
	const { plan } = proposal
	const root = items.find((item) => item.id === proposal.app)
	if (!plan || (root?.kind !== "resource" && root?.kind !== "application") || root.history.length !== proposal.version)
		throw new Denied("This app changed. Discard the proposal and try again.")
	const { app, data } = owner(items, root, now)
	const { updated, previous, next, descriptions } = migrate(data, proposal, plan, now)
	app.bindings = [...app.bindings, ...proposal.additions ?? []]
	if (plan.change.mode === "copy") {
		const copy = independentData(updated, plan.title, now)
		if (root.kind === "application" && root.bindings.length)
			descriptions.push("Existing connections stay with " + root.title + ".")
		for (const collection of previous.collections ?? [])
			descriptions.push("Include a copy of " + collection.name + " and all its fields.")
		const result: Application = {
			kind: "application", id: id(), title: plan.title, data: copy.id, life: { pinned: false }, updated: now,
			history: [proposal.program], bindings: proposal.additions ?? [], disconnected: [],
		}
		return { app: result, data: copy, items: [...items, result, copy], descriptions }
	}

	for (const { name, id } of app.bindings) bindVersion(items, app, name, id)
	const oldId = root.kind === "resource" ? root.id : data.id
	if (items.some((i) => i.kind === "live" && i.source === root.id))
		throw new Denied("This list has a live shortcut. Remove the shortcut or request a separate app first.")
	const projected = items.map((item): Item => {
		if (item === root) return app
		if (item === data) return updated
		if (item.kind !== "application") return item
		const aliases = item.bindings.filter((b) => b.id === oldId && b.access !== "view").map((b) => b.name)
		if (item.data === oldId) aliases.push("self")
		if (!aliases.length) return item
		const consumer = structuredClone(item)
		if (consumer.data === oldId) consumer.data = data.id
		for (const ref of consumer.bindings) if (ref.id === oldId && ref.access !== "view") ref.id = data.id
		for (const name of aliases) {
			if (!layoutStamp(consumer, name, 1)) pin(consumer, name, 1, previous.id, data.history.length)
			const schema = updated.definitions?.find((s) => s.id === layoutStamp(consumer, name)?.definition)
			const writable = name === "self" || consumer.bindings.some((b) => b.name === name && b.access === "edit")
			if (!schema || !compatible(updated, schema, name) || (writable && !acceptsForm(updated, schema, name)))
				throw new Denied(item.title + " still needs a field that would change. Keep that field, revise the connected layout first or request a separate app.")
		}
		descriptions.push(item.title + " keeps using its existing fields.")
		return consumer
	})
	if (root.kind === "resource") projected.push(updated)
	// Keep each earlier view associated with the definition it actually used.
	if (!layoutStamp(app, "self", 1)) pin(app, "self", 1, previous.id, data.history.length)
	const prior = layoutStamp(app)
	pin(app, "self", app.history.length, prior?.definition ?? previous.id, data.history.length)
	app.history.push(proposal.program)
	pin(app, "self", app.history.length, next.id, next.from)
	app.updated = now
	return { app, data: updated, items: projected, descriptions }
}
