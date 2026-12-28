import { fieldsFor, type Definition, type Field, type Mutation, type Values } from "./applications"
import { Denied, sourceRows } from "./bindings"
import type { Application, DataResource, Resource } from "./shared"

export const definitionAt = function (data: DataResource, at = data.history.length): Definition {
	return data.definitions?.findLast((schema) => schema.from <= at) ??
		{ id: data.id, from: 1, fields: data.fields, collections: data.collections }
}

export const layoutStamp = function (app: Application, name = "self", version = app.history.length) {
	return app.schemas?.findLast((s) => s.name === name && s.version <= version)
}

export const layoutDefinition = function (app: Application, data: DataResource, name: string) {
	if (app.received && name === "self" && data.replica?.layout) return data.replica.layout
	const stamp = layoutStamp(app, name)
	if (!stamp || stamp.definition === definitionAt(data).id) return
	const schema = data.definitions?.find((d) => d.id === stamp.definition)
	if (!schema) throw new Denied("This layout needs an earlier version of its data. Choose another layout or revise it.")
	return schema
}

export const currentField = function (
	data: DataResource, definition: Definition | undefined, name: string, key: string,
): Field | undefined {
	const fields = fieldsFor(data, name)
	if (!definition) return fields?.find((field) => field.name === key)
	const previous = fieldsFor(definition, name)?.find((field) => field.name === key)
	if (!previous) return
	const current = fields?.find((f) => previous.id ? previous.id === f.id : f.name === key && !f.id)
	if (current?.type === previous.type && current.references === previous.references) return current
}

export const collectionOf = function (name: string) {
	return name === "self" || /^source[1-9][0-9]?$/.test(name) ? undefined : name
}

const repair = "This layout uses fields that changed. Open the current layout or ask to update this one."

export const compatible = function (data: DataResource, definition: Definition, name = "self") {
	return fieldsFor(definition, name)?.every((field) =>
		!!currentField(data, definition, name, field.name)) ?? false
}

export const acceptsForm = function (data: DataResource, definition: Definition, name = "self") {
	const earlier = fieldsFor(definition, name)
	return !!earlier && !!fieldsFor(data, name)?.every((field) =>
		field.optional || field.default !== undefined || earlier.some((old) =>
			(old.id ? old.id === field.id : old.name === field.name) && !old.optional))
}

export const projectRows = function (source: Resource | DataResource, name: string, definition?: Definition) {
	const rows = sourceRows(source).filter((row) => row.collection === collectionOf(name))
	if (!definition || source.kind === "resource") return rows
	const fields = fieldsFor(definition, name)
	if (!fields || !compatible(source, definition, name)) throw new Denied(repair)
	return rows.map((row) => {
		const values: Values = {}
		for (const field of fields) {
			const current = currentField(source, definition, name, field.name)
			if (!current) throw new Denied(repair)
			const value = row.values[current.name]
			if (Object.hasOwn(row.values, current.name) && value !== undefined) values[field.name] = value
		}
		return { ...row, values }
	})
}

export const projectMutation = function (data: DataResource, mutation: Mutation, definition?: Definition): Mutation {
	if (!definition) return mutation
	if (!compatible(data, definition, mutation.name)) throw new Denied(repair)
	if (mutation.op === "remove") return mutation
	const values: Values = {}
	for (const [key, value] of Object.entries(mutation.values)) {
		const current = currentField(data, definition, mutation.name, key)
		if (!current) throw new Denied(repair)
		values[current.name] = value
	}
	return { ...mutation, values }
}
