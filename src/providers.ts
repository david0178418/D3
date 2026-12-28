import { z } from "zod"

export const signIns = ["ChatGPT", "Claude", "Grok"] as const
export const clouds = [...signIns, "Codex"] as const
export type Cloud = (typeof clouds)[number]

export const effortSchema = z.enum(["none", "minimal", "low", "medium", "high", "xhigh", "max"])
export type Effort = z.infer<typeof effortSchema>
export const modelSlug = z.string().min(1).max(200)
export const modelOption = z.object({
	slug: modelSlug,
	name: z.string().min(1),
	vision: z.boolean().optional(),
	efforts: z.array(effortSchema).optional(),
})
export type ModelOption = z.infer<typeof modelOption>
export const modelMenu = z.object({
	models: z.array(modelOption),
	selected: modelSlug.optional(),
	effort: effortSchema.optional(),
})
export type ModelMenu = z.infer<typeof modelMenu>
export const otherProviders = z.enum(clouds).exclude(["ChatGPT"])
export const providerModels = z.partialRecord(otherProviders, modelMenu)
export type ProviderModels = z.infer<typeof providerModels>

export const defaultEffort = function (model: ModelOption) {
	return model.efforts?.includes("medium") ? "medium" : model.efforts?.[0]
}

export const modelSelection = function (models: readonly ModelOption[], slug: string, effort?: Effort) {
	const model = models.find(candidate => candidate.slug === slug)
	if (!model || (effort && !model.efforts?.includes(effort))) return
	return { selected: slug, effort: effort ?? defaultEffort(model) }
}

export const selectedModel = function (menu?: ModelMenu) {
	return menu?.models.find(model => model.slug === menu.selected)
}

// The executing desktop alone manages its account choices. Paired devices
// and other desktops need just the active model and effort for review.
export const visibleMenu = function (menu: ModelMenu, desktop: boolean): ModelMenu {
	if (desktop) return { models: menu.models, selected: menu.selected, effort: menu.effort }
	const model = selectedModel(menu)
	return {
		selected: model?.slug,
		effort: model && menu.effort,
		models: model ? [{ slug: model.slug, name: model.name, ...(model.vision && { vision: true }) }] : [],
	}
}

export const isCloud = function (model: string): model is Cloud {
	return clouds.some((provider) => provider === model)
}

export const destination = function (model: string) {
	if (model === "ChatGPT") return "ChatGPT (OpenAI, online)"
	if (model === "Codex") return "Codex (OpenAI, online)"
	if (model === "Grok") return "Grok Build (Cursor SDK, online)"
	if (model === "Claude") return "Claude (Anthropic, online)"
	return model + " in Ollama on this computer"
}
