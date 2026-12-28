import { z } from "zod"
import { collectionsSchema, definitionSchema, fieldsSchema, mutationSchema, programSchema, rowSchema, validRows } from "./applications"

const id = z.uuid()
const version = z.int().positive()
export const viewRefSchema = z.strictObject({ resourceId: id, viewId: id })
export const embeddedRefs = z
	.array(
		z.strictObject({
			name: z.string().regex(/^source[1-9][0-9]?$/),
			target: viewRefSchema,
		}),
	)
	.max(12)
export const accessSchema = z.enum(["read", "edit"])
export const endedReason = z.enum(["expired", "deleted", "revoked"])
export const credentials = z.strictObject({ id, code: z.string().regex(/^[a-f0-9]{20}$/) })
export const connection = credentials.extend({ origin: z.string(), data: id })
export type Connection = z.infer<typeof connection>

// A queued update can span fields with different acknowledged bases. The
// owner's version numbers stay separate from optimistic local row versions.
const base = z.strictObject({ field: z.string().max(40), version })
export const fieldBases = z.array(base).max(32)
const delivery = z.strictObject({
	operation: id, mutation: mutationSchema, bases: fieldBases,
	definition: id.optional(), destination: id.optional(),
})
export type Delivery = z.infer<typeof delivery>
export const destinations = z.array(z.strictObject({ id, label: z.string().max(240) })).max(500)
export const exchange = credentials.extend({
	write: delivery.optional(),
	seen: z.string().max(64).optional(),
})
const conflict = z.strictObject({
	operation: id,
	fields: z.array(z.string().max(40)).max(32),
	latest: rowSchema.optional(),
	rejected: z.string().max(500).optional(),
	destinations: destinations.optional(),
	mutation: mutationSchema,
})
const builtin = z.enum(["document", "list", "chart"]).optional()
export const replicaSchema = z.object({
	builtin,
	definition: id.optional(),
	layout: definitionSchema.optional(),
	clock: z.int().nonnegative(),
	aliases: z.array(z.object({ local: id, assigned: id })).optional(),
	access: accessSchema,
	expires: z.number(),
	online: z.boolean(),
	error: z.string().optional(),
	seen: z.string().optional(),
	versions: z.array(
		z.object({
			id,
			version,
			bases: z.array(base),
			previous: z.array(z.object({ through: version, version })).optional(),
		}),
	),
	pending: z.array(z.object({
		operation: id, mutation: mutationSchema, localId: id.optional(), destination: id.optional(),
		deferred: z.literal(true).optional(),
	})),
	conflict: conflict.optional(),
})
export type Replica = z.infer<typeof replicaSchema>

const snapshot = z
	.strictObject({
		status: z.literal("active"),
		resourceId: id.optional(),
		viewId: id.optional(),
		embeds: embeddedRefs.optional(),
		builtin,
		access: accessSchema,
		expires: z.number(),
		title: z.string().max(200),
		fields: fieldsSchema,
		definition: id.optional(),
		layout: definitionSchema.optional(),
		initial: z.strictObject({ id, fields: z.array(id).max(32) }).optional(),
		collections: collectionsSchema.optional(),
		rows: z.array(rowSchema).max(500),
		program: programSchema,
		missing: z.array(z.string().max(40)).max(100),
		seen: z.string().max(64),
	})
	.refine((data) => validRows(data, data.rows))
export type Snapshot = z.infer<typeof snapshot>
export const exchangeResult = z.discriminatedUnion("status", [
	snapshot,
	z.strictObject({ status: z.literal("unchanged") }),
	z.strictObject({ status: z.literal("ended"), reason: endedReason, id }),
	z.strictObject({
		status: z.literal("saved"),
		operation: id,
		row: z.object({ id, version, changed: z.boolean() }).optional(),
	}),
	z.strictObject({
		status: z.literal("conflict"),
		latest: rowSchema.optional(),
		rejected: z.string().max(500).optional(),
		destinations: destinations.optional(),
		fields: z.array(z.string().max(40)).max(32),
	}),
])
export type ExchangeResult = z.infer<typeof exchangeResult>
