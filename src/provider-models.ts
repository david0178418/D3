import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { z } from "zod"
import { providerHome } from "./provider-cli"
import {
	effortSchema, modelSelection, modelSlug, visibleMenu,
	type Cloud, type Effort, type ModelOption, type ProviderModels,
} from "./providers"

type Service = Exclude<Cloud, "ChatGPT">
const levels: Effort[] = ["low", "medium", "high", "xhigh", "max"]
const grokLevels: Effort[] = ["low", "medium", "high", "xhigh"]
const options: Record<Service, [ModelOption, ...ModelOption[]]> = {
	Claude: [
		{ slug: "claude-sonnet-5-6", name: "Sonnet 5.6", efforts: levels },
		{ slug: "claude-haiku-5-5", name: "Haiku 5.5", efforts: levels },
		{ slug: "claude-opus-5-6", name: "Opus 5.6", efforts: levels },
		{ slug: "claude-fable-5-2", name: "Fable 5.2", efforts: levels },
	],
	Codex: [
		{ slug: "gpt-6.2-sol", name: "GPT-6.2 Sol", efforts: levels },
		{ slug: "gpt-6-luna", name: "GPT-6 Luna", efforts: levels },
		{ slug: "gpt-6.1-terra", name: "GPT-6.1 Terra", efforts: levels },
		{ slug: "gpt-6.3-astra", name: "GPT-6.3 Astra", efforts: levels },
	],
	Grok: [
		{ slug: "grok-4.7", name: "Grok 4.7", efforts: grokLevels },
		{ slug: "grok-4.7-fast", name: "Grok 4.7 Fast", efforts: grokLevels },
		{ slug: "default", name: "Grok Build Auto" },
	],
}

const preference = z.object({ selected: modelSlug, effort: effortSchema.optional() })
type Selection = z.infer<typeof preference>
const file = function (provider: Service) {
	return join(providerHome(provider === "Grok" ? "GrokBuild" : provider), "model.json")
}

const restore = function (provider: Service): Selection {
	const path = file(provider)
	const models = options[provider]
	if (existsSync(path)) {
		try {
			const saved = preference.parse(JSON.parse(readFileSync(path, "utf8")))
			const selection = modelSelection(models, saved.selected, saved.effort)
			if (selection) return selection
		} catch {
			// Damaged preferences should not prevent opening provider settings.
		}
	}
	return { selected: models[0].slug, effort: "medium" }
}

// A review and its execution must see the same selection for the entire
// provider session. Read the connection's preferences just once.
const choices = new Map<Service, Selection>()
export const choiceFor = function (provider: Service) {
	const saved = choices.get(provider)
	if (saved) return saved
	const initial = restore(provider)
	choices.set(provider, initial)
	return initial
}
export const forgetChoice = function (provider: Service) {
	choices.delete(provider)
}

export const menusFor = function (connected: Cloud[], desktop: boolean) {
	const menus: ProviderModels = {}
	for (const provider of connected) {
		if (provider === "ChatGPT") continue
		menus[provider] = visibleMenu({ models: options[provider], ...choiceFor(provider) }, desktop)
	}
	return menus
}

export const chooseModel = function (provider: Service, slug: string, effort?: Effort) {
	const selection = modelSelection(options[provider], slug, effort)
	if (!selection) return false
	writeFileSync(file(provider), JSON.stringify(selection), { mode: 0o600 })
	choices.set(provider, selection)
	return true
}
