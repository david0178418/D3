import { z } from "zod"
import { effortSchema, modelMenu, modelSelection, modelSlug, type Effort, type ModelOption } from "./providers"

export const planCatalog = modelMenu.extend({
	clientId: z.string(),
	paused: z.boolean().optional(),
	needsSelection: z.boolean().optional(),
})
type Catalog = z.infer<typeof planCatalog>

const visible = z.object({
	slug: modelSlug,
	display_name: z.string().min(1),
	visibility: z.literal("list"),
	input_modalities: z.array(z.string()).nullish(),
	supported_reasoning_levels: z.array(z.unknown()).nullish(),
})
const level = z.union([effortSchema, z.object({ effort: effortSchema }).transform(entry => entry.effort)])
// Some plan listings and older caches contain only a slug and display name.
// Don't send reasoning parameters to an unknown model without advertised support.
const knownLevels = function (slug: string): Effort[] {
	if (/^gpt-6(?:\.\d+)?-(astra|sol|terra|luna)$/.test(slug)) return ["low", "medium", "high", "xhigh", "max"]
	if (/^gpt-5(?:\.\d+)?(?:-mini|-codex|-sol|-terra|-luna)?$/.test(slug)) return ["low", "medium", "high"]
	return []
}
export const planModels = function (entries: unknown[]): ModelOption[] {
	return entries.flatMap((entry) => {
		const item = visible.safeParse(entry)
		if (!item.success) return []
		const { slug, display_name, supported_reasoning_levels } = item.data
		const efforts = supported_reasoning_levels?.flatMap((value) => {
			const parsed = level.safeParse(value)
			return parsed.success ? [parsed.data] : []
		}) ?? knownLevels(slug)
		return [{ slug, name: display_name, efforts, vision: item.data.input_modalities?.includes("image") }]
	})
}

export const updatePlan = function (current: Catalog, models: ModelOption[]): Catalog {
	const { clientId, paused, needsSelection, selected, effort } = current
	const next = { clientId, models, paused, needsSelection }
	if (paused || needsSelection) return next
	if (selected) {
		const choice = modelSelection(models, selected, effort)
		return choice ? { ...next, ...choice } : { ...next, needsSelection: true }
	}
	const preferred = ["gpt-6.2-sol", "gpt-6.1-sol", "gpt-6-sol", "gpt-6.1-terra", "gpt-6-luna"]
		.map(slug => models.find(model => model.slug === slug)).find(Boolean)
	const initial = preferred ?? models.find(model => model.efforts?.includes("medium")) ?? models[0]
	return initial ? { ...next, ...modelSelection(models, initial.slug) } : next
}

export const restorePlan = function (saved: Catalog) {
	return updatePlan(saved, saved.models.map(model => ({ ...model, efforts: model.efforts ?? knownLevels(model.slug) })))
}
