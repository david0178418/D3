import { z } from "zod"
import { appRequestSchema, rowSchema } from "./applications"

export const requestContext = z.strictObject({
	id: z.uuid(), version: z.int().positive(), records: z.boolean(),
})
export type RequestContext = z.infer<typeof requestContext>

const kind = z.enum(["records", "view", "revise", "import", "create", "template"])
export const recordChange = z.strictObject({
	op: z.enum(["insert", "update", "remove"]),
	collection: z.string().max(40).optional(),
	record: z.int().min(0).max(500).optional(),
	cells: z.array(z.strictObject({ field: z.string().max(40), value: rowSchema.shape.values.valueType })).max(32),
})
export const suggestedStep = z.strictObject({
	kind, target: z.int().min(0).max(6),
	request: z.string().trim().min(1).max(8000),
	changes: z.array(recordChange).max(500).optional(),
})
export const requestStep = z.strictObject({
	id: z.uuid(), kind, target: z.uuid().optional(),
	requestIndex: z.int().nonnegative().optional(),
	request: suggestedStep.shape.request,
	status: z.enum(["pending", "review", "done", "declined", "failed"]),
	error: z.string().optional(),
	recordVersion: z.int().positive().optional(),
	recordStamp: z.string().length(64).optional(),
	edits: z.array(appRequestSchema.shape.write.unwrap().extend({ record: z.int().min(0).max(500).optional() })).max(500).optional(),
})
export type RequestStep = z.infer<typeof requestStep>

export const designShape = z.strictObject({
	kind: z.string(), purpose: z.array(z.string()), structure: z.array(z.array(z.string())),
	interactions: z.array(z.string()), additionalViews: z.int().nonnegative().optional(), setup: z.boolean().optional(),
})
export type DesignShape = z.infer<typeof designShape>
