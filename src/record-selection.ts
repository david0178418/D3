import { z } from "zod"
import { appRequestSchema } from "./applications"
import { Denied, legacyValues, publicFields, records, sourceFields } from "./bindings"
import { latest, type DataResource, type Resource } from "./shared"

// Review and inference share this projection. Record numbers identify positions
// in this snapshot only. Neither storage IDs nor old versions leave D3.
export const recordInput = function (source: DataResource | Resource, prompt: string) {
	if (source.kind === "resource" && (source.temporary || latest(source).kind === "compare"))
		throw new Denied("Choose a saved list, chart, document or application.")
	const values = source.kind === "data" ? records(source).filter((r) => !r.collection).map((r) => r.values) : legacyValues(latest(source))
	return {
		request: prompt,
		fields: publicFields(sourceFields(source)),
		records: values.map((values, index) => ({ record: index + 1, values })),
	}
}

export const promptRequest = z.strictObject({
	id: z.uuid(),
	mode: z.enum(["query", "edit"]),
	prompt: z.string().trim().min(1).max(8000),
	model: z.string().trim().min(1).max(200),
	revision: z.string(),
	providerSession: z.uuid(),
})

const edit = appRequestSchema.shape.write.unwrap().extend({ record: z.int().positive().optional() })
export const selectionSchema = z.strictObject({ id: z.uuid(), edits: z.array(edit).min(1).max(1000) })
export const promptResult = z.strictObject({
	reply: z.string().trim().min(1).max(8000),
	selection: selectionSchema.optional(),
})
export type Selection = z.infer<typeof selectionSchema>
