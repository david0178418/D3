import { z } from "zod"
import { choiceSchema, viewSchema } from "../shared"

export const ready = "d3-view-ready"
export const inputSchema = z.strictObject({
	revision: z.number().int(),
	view: viewSchema,
	choice: choiceSchema.optional(),
	editable: z.boolean(),
	rowIds: z.array(z.uuid()).optional(),
	decidable: z.boolean(),
	busy: z.boolean(),
})
export type Input = z.infer<typeof inputSchema>

export const replySchema = z.discriminatedUnion("type", [
	z.strictObject({ type: z.literal("remove"), revision: z.int(), index: z.int().nonnegative().lt(500) }),
	z.strictObject({ type: z.literal("height"), height: z.number().int().positive() }),
	z.strictObject({ type: z.literal("choose"), revision: z.number().int(), choice: choiceSchema }),
	z.strictObject({
		type: z.literal("item"),
		revision: z.number().int(),
		index: z.number().int().nonnegative().lt(500),
		row: z.strictObject({
			label: z.string().trim().min(1).max(200),
			group: z.string().trim().max(200),
			done: z.boolean(),
		}),
	}),
])
export type Reply = z.infer<typeof replySchema>
