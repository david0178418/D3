export const clouds = ["Codex", "Grok", "Claude", "ChatGPT"] as const
export type Cloud = (typeof clouds)[number]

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
