import { fieldsFor, type Definition, type Field, type Mutation } from "./applications"
import { canEdit, Denied, records } from "./bindings"
import { resolvePath } from "./grants"
import { collectionOf, currentField, projectMutation } from "./layout-data"
import type { OwnerWrite } from "./owner-protocol"
import type { Delivery } from "./resource-protocol"
import type { DataResource, Item } from "./shared"

type Intent = {
	mutation: Mutation
	definition?: string
	bases?: Delivery["bases"]
	destination?: string
}
export const inputFields = function (source: DataResource, name: string, definition?: Definition) {
	const fields = fieldsFor(definition ?? source, name)
	if (!fields) throw new Denied("This collection changed. Review the original records.")
	return fields
}

// Old queues predate stable field IDs. Only the first definition can describe
// those names. Never match against a later field that reused an old name.
export const originalDefinition = function (source: DataResource, id?: string) {
	if (!id) return source.definitions?.[0]
	if (source.replica?.layout?.id === id) return source.replica.layout
	const original = source.definitions?.find((d) => d.id === id)
	if (!original) throw new Denied("This desktop does not have the original fields. Review the change.")
	return original
}

export const structureChanged = function (source: DataResource, definition?: string) {
	return !!source.definitions?.length &&
		originalDefinition(source, definition)?.id !== source.definitions.at(-1)?.id
}

export const deliverySource = function (items: Item[], id: string) {
	return items.find((i): i is DataResource => i.id === id && i.kind === "data")
}

const sameFields = function (expected: Field[], fields: Field[], legacy: boolean) {
	return expected.length === fields.length && expected.every((field, index) => {
		const draft = fields[index]
		return draft?.name === field.name && field.type === draft.type &&
			(field.id === draft.id || (legacy && !draft.id)) &&
			field.optional === draft.optional && field.default === draft.default && field.references === draft.references
	})
}

// A new definition can advance the layout version. Recheck the exact same
// chain of apps, input and copy against today's grants before using a receipt.
// A code-only replacement still requires the existing explicit review.
export const ownerSource = function (items: Item[], request: OwnerWrite, now: number) {
	const { path, source, mutation, fields, definition } = request
	const item = deliverySource(items, source)
	if (!item || !canEdit(item)) throw new Denied("This item is missing or no longer editable.")
	if (item.replica && item.replica.expires <= now)
		throw new Denied("This invitation has expired.")
	const original = originalDefinition(item, definition)
	const expected = inputFields(item, mutation.name, original)
	if (!sameFields(expected, fields, !definition))
		throw new Denied("The field definitions changed. Review the latest records.")
	const current = structureChanged(item, definition) ? path.map((part) => {
		const app = items.find((i) => i.id === part.id)
		return app?.kind === "application" && part.version < app.history.length
			? { ...part, version: app.history.length } : part
	}) : path
	const binding = resolvePath(items, current, undefined, now).find((b) => b.name === mutation.name)
	if (!binding?.writable || binding.source !== item)
		throw new Denied("View access changed. Check the original input.")
	return item
}

export class ChooseDestination extends Denied {
	constructor(readonly destinations: { id: string; label: string }[]) {
		super(destinations.length ? "Where should this entry go?" :
			"Create a destination in the updated app before retrying this entry.")
	}
}

const placeInsert = function (
	data: DataResource, mutation: Extract<Mutation, { op: "insert" }>, destination?: string,
) {
	const missing = inputFields(data, mutation.name).filter((field) =>
		field.references && !field.optional && field.default === undefined &&
		!Object.hasOwn(mutation.values, field.name))
	const field = missing[0]
	if (!field?.references || missing.length !== 1) {
		if (destination) throw new Denied("The destination changed. Review this entry again.")
		return mutation
	}
	const parents = records(data).filter((r) => (r.collection ?? "self") === field.references)
	const selected = destination ? parents.find((row) => row.id === destination) :
		parents.length === 1 && parents[0]
	if (!selected) {
		const fields = inputFields(data, field.references)
		throw new ChooseDestination(parents.map(({ id, values }, i) => {
			const label = fields.filter((f) => !f.references).map((f) => values[f.name])
				.find((v) => typeof v === "string" && v.trim())
			return { id, label: (i + 1) + ". " + String(label || field.references).slice(0, 220) }
		}))
	}
	return { ...mutation, values: { ...mutation.values, [field.name]: selected.id } }
}

// Translate at delivery, never by replacing the queued intent. The original
// remains the receipt key through another revision, restart or lost response.
export const replay = function (source: DataResource, request: Intent) {
	const { mutation, definition, bases = [], destination } = request
	const original = originalDefinition(source, definition)
	if (!original || !structureChanged(source, definition))
		return { mutation, bases }
	const name = collectionOf(mutation.name)
	if (name && source.collections?.find((c) => c.name === name)?.id !==
		original.collections?.find((c) => c.name === name)?.id)
		throw new Denied("This collection changed. Review the entry before applying.")
	// A queued patch can survive retirement of an unrelated field. An insert
	// or deletion still requires the whole previous record to be compatible.
	const rename = function (key: string) {
		const field = currentField(source, original, mutation.name, key)
		if (!field) throw new Denied("This field changed. Review its value before applying.")
		return field.name
	}
	const mapped = mutation.op === "update" ? {
		...mutation,
		values: Object.fromEntries(Object.entries(mutation.values).map(([key, value]) => [rename(key), value])),
	} : projectMutation(source, mutation, original)
	return {
		mutation: mapped.op === "insert" ? placeInsert(source, mapped, destination) : mapped,
		bases: bases.map(({ field, version }) => ({ field: rename(field), version })),
	}
}
