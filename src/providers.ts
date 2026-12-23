export const clouds = ["Codex", "Grok"] as const
export type Cloud = (typeof clouds)[number]

export const isCloud = function (model: string): model is Cloud {
	return clouds.some((provider) => provider === model)
}

export const destination = function (model: string) {
	if (model === "Codex") return "Codex (OpenAI, online)"
	if (model === "Grok") return "Grok Build (Cursor SDK, online)"
	return model + " in Ollama on this computer"
}
