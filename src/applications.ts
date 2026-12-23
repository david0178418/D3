import { z } from "zod"

const fieldName = z
	.string()
	.regex(/^[a-zA-Z][a-zA-Z0-9_]{0,39}$/)
	.refine((key) => key !== "constructor" && key !== "prototype")
const field = z.strictObject({ name: fieldName, type: z.enum(["string", "number", "boolean"]) })
export const fieldsSchema = z
	.array(field)
	.min(1)
	.max(32)
	.refine((fields) => new Set(fields.map((f) => f.name)).size === fields.length, "Repeated field")
export type Field = z.infer<typeof field>
const scalar = z.union([z.string().max(100_000), z.number(), z.boolean()])
const values = z.record(fieldName, scalar)
export type Values = z.infer<typeof values>

export const matches = function (fields: Field[], row: Values) {
	return (
		Object.keys(row).length === fields.length &&
		fields.every((f) => Object.hasOwn(row, f.name) && typeof row[f.name] === f.type)
	)
}

export const programSchema = z.strictObject({
	html: z.string().max(100_000),
	css: z.string().max(100_000),
	js: z.string().trim().min(1).max(200_000),
})
export type Program = z.infer<typeof programSchema>
export const appOutputSchema = z
	.strictObject({
		title: z.string().trim().min(1).max(200),
		reply: z.string().trim().min(1).max(4000),
		program: programSchema,
		fields: fieldsSchema,
		records: z.array(values).max(500),
	})
	.refine(({ fields, records }) => records.every((row) => matches(fields, row)), "Check the initial records")
export type AppOutput = z.infer<typeof appOutputSchema>

const id = z.uuid()
const version = z.int().positive()
export const rowSchema = z.strictObject({ id, version, values })
export type AppRow = z.infer<typeof rowSchema>
export type AppInput = { name: string; writable: boolean; rows: AppRow[]; error?: string }
export const referenceSchema = z.strictObject({
	id,
	name: z.string().regex(/^source[1-9][0-9]?$/),
	access: z.enum(["read", "edit", "view", "model"]),
})
export type Reference = z.infer<typeof referenceSchema>
export type AppContext = {
	name: string
	title: string
	kind: string
	fields: Field[]
	records: Values[]
	access: Reference["access"]
}

const name = z.string().regex(/^(self|source[1-9][0-9]?)$/)
export const mutationSchema = z.discriminatedUnion("op", [
	z.strictObject({ op: z.literal("insert"), name, values }),
	z.strictObject({ op: z.literal("update"), name, id, version, values }),
	z.strictObject({ op: z.literal("remove"), name, id, version }),
])
export type Mutation = z.infer<typeof mutationSchema>

export const pathSchema = z.array(z.strictObject({ id, version })).min(1).max(6)
export type ViewPath = z.infer<typeof pathSchema>
export const appRequestSchema = z.strictObject({
	path: pathSchema,
	write: z.strictObject({ operation: id, mutation: mutationSchema }).optional(),
})
export type AppRequest = z.infer<typeof appRequestSchema>
