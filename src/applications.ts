import { z } from "zod"
import { fileSchema, stringifyRecovery } from "./files"

const fieldName = z
	.string()
	.regex(/^[a-zA-Z][a-zA-Z0-9_]{0,39}$/)
	.refine((key) => key !== "constructor" && key !== "prototype")
const scalar = z.union([z.string().max(100_000), z.number(), z.boolean()])
const collectionName = fieldName.refine((name) => name !== "self" && !/^source[0-9]+$/.test(name))
const field = z.strictObject({
	name: fieldName,
	type: z.enum(["string", "number", "boolean"]),
	id: z.uuid().optional(),
	optional: z.boolean().optional(),
	default: scalar.optional(),
	references: fieldName.optional(),
}).refine((f) => (f.default === undefined || typeof f.default === f.type) &&
	(!f.references || (f.type === "string" && f.default === undefined)))
// A view can own no data. A stored dataset still requires a real schema.
export const appFieldsSchema = z
	.array(field)
	.max(32)
	.refine((fields) => new Set(fields.map((f) => f.name)).size === fields.length, "Repeated field")
export const fieldsSchema = appFieldsSchema.min(1)
export type Field = z.infer<typeof field>
const values = z.record(fieldName, scalar)
export type Values = z.infer<typeof values>

export const matches = function (fields: Field[], row: Values) {
	return (
		Object.keys(row).every((key) => fields.some((f) => f.name === key)) &&
		fields.every((f) => Object.hasOwn(row, f.name) ? typeof row[f.name] === f.type : !!f.optional)
	)
}

export const withDefaults = function (fields: Field[], row: Values): Values {
	const values = { ...row }
	for (const field of fields)
		if (!Object.hasOwn(values, field.name) && field.default !== undefined) values[field.name] = field.default
	return values
}

export const collectionSchema = z.strictObject({ id: z.uuid(), name: collectionName, fields: fieldsSchema })
export type Collection = z.infer<typeof collectionSchema>
export const collectionsSchema = z.array(collectionSchema).max(12)
export const definitionSchema = z.strictObject({
	id: z.uuid(), from: z.int().positive(), fields: fieldsSchema, collections: collectionsSchema.optional(),
})
export type Definition = z.infer<typeof definitionSchema>
export type Structure = Pick<Definition, "fields" | "collections">

export const fieldsFor = function (data: Structure, name = "self") {
	return name === "self" || /^source[1-9][0-9]?$/.test(name)
		? data.fields
		: data.collections?.find((collection) => collection.name === name)?.fields
}

export const validStructure = function (data: Structure) {
	const collections = data.collections ?? []
	const all = [data.fields, ...collections.map((c) => c.fields)].flat()
	const ids = all.flatMap((f) => f.id ? [f.id] : [])
	return new Set(collections.map((c) => c.name)).size === collections.length &&
		new Set(collections.map((c) => c.id)).size === collections.length &&
		new Set(ids).size === ids.length &&
		all.every((field) => !field.references || field.references === "self" ||
			collections.some((c) => c.name === field.references))
}

export const validRows = function (data: Structure, rows: AppRow[]) {
	const byId = new Map(rows.map((r) => [r.id, r.collection ?? "self"]))
	return byId.size === rows.length && rows.length <= 500 && validStructure(data) && rows.every((row) => {
		const fields = fieldsFor(data, row.collection)
		return !!fields && matches(fields, row.values) && fields.every((f) => {
			if (!f.references || !Object.hasOwn(row.values, f.name)) return true
			const value = row.values[f.name]
			return typeof value === "string" && byId.get(value) === f.references
		})
	})
}

export const seedsSchema = z.array(z.strictObject({
	name: collectionName, fields: fieldsSchema, records: z.array(values).max(500),
})).max(12)
export const changeSchema = z.strictObject({
	mode: z.enum(["revise", "copy"]),
	assumption: z.string().trim().max(500).optional(),
	retire: z.array(fieldName).max(32).optional(),
	mappings: z.array(z.strictObject({
		to: fieldName, from: fieldName.optional(),
		split: z.strictObject({ separator: z.string().min(1).max(32), index: z.int().min(0).max(32) }).optional(),
		parentIndex: z.int().min(0).max(499).optional(),
	})).max(32).optional(),
})
export type Change = z.infer<typeof changeSchema>

export const programSchema = z.strictObject({
	html: z.string().max(100_000),
	css: z.string().max(100_000),
	js: z.string().trim().min(1).max(200_000),
})
export type Program = z.infer<typeof programSchema>
export const applicationDefinitionSchema = z
	.strictObject({
		title: z.string().trim().min(1).max(200),
		program: programSchema,
		fields: appFieldsSchema,
		records: z.array(values).max(500),
		collections: seedsSchema.optional(),
	})
	.refine(
		({ fields, records }) =>
			!records.length || (fields.length > 0 && records.every((row) => matches(fields, withDefaults(fields, row)))),
		"Check the initial records",
	)
export const appOutputSchema = applicationDefinitionSchema.safeExtend({
	reply: z.string().trim().min(1).max(4000),
	change: changeSchema.optional(),
	question: z.string().trim().min(1).max(500).optional(),
})
export type AppOutput = z.infer<typeof appOutputSchema>

const id = z.uuid()
const version = z.int().positive()
export const rowSchema = z.strictObject({ id, version, values, collection: collectionName.optional(), file: fileSchema.optional() })
export type AppRow = z.infer<typeof rowSchema>

// A change to metadata or a schema reset can repeat the same immutable asset
// over many row versions. Count its contents once, as in desktop storage.
export const fitsHistory = function (source: object, projected?: AppRow[]) {
	return stringifyRecovery([source, projected]).length <= 16_000_000
}
export type AppInput = { name: string; writable: boolean; rows: AppRow[]; error?: string }
export const referenceSchema = z.strictObject({
	id,
	name: z.string().regex(/^source[1-9][0-9]?$/),
	access: z.enum(["read", "edit", "view", "model"]),
})
export type Reference = z.infer<typeof referenceSchema>
export type AppContext = {
	hasFiles?: boolean
	name: string
	title: string
	kind: string
	total?: number
	fields: Field[]
	records: Values[]
	access: Reference["access"]
}

const name = fieldName
export const mutationSchema = z.discriminatedUnion("op", [
	z.strictObject({ op: z.literal("insert"), name, values }),
	z.strictObject({ op: z.literal("update"), name, id, version, values }),
	z.strictObject({ op: z.literal("remove"), name, id, version }),
])
export type Mutation = z.infer<typeof mutationSchema>

export const pathSchema = z
	.array(z.strictObject({ id, version, copy: id.optional() }))
	.min(1)
	.max(6)
export type ViewPath = z.infer<typeof pathSchema>
export const appRequestSchema = z.strictObject({
	path: pathSchema,
	write: z.strictObject({ operation: id, mutation: mutationSchema }).optional(),
})
export type AppRequest = z.infer<typeof appRequestSchema>
