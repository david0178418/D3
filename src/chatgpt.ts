import type { Preview } from "./chatgpt-progress"
import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { z } from "zod"
import { accessToken, account, activeClientId, ChatGPTAuthError, registrations, signIn } from "./chatgpt-auth"
import { ChatGPTError, PlanLimit, readReply, request } from "./chatgpt-responses"
import { planCatalog, planModels, restorePlan, updatePlan } from "./chatgpt-models"
import { providerHome } from "./provider-cli"
import { modelSelection, selectedModel, visibleMenu, type Effort } from "./providers"

const cache = join(providerHome("ChatGPT"), "models.json")
type Catalog = z.infer<typeof planCatalog>

// No network on launch. A saved choice is valid only for this registration.
// Never substitute a new model when a previously chosen one disappears.
const restore = function () {
	try {
		const saved = planCatalog.parse(JSON.parse(readFileSync(cache, "utf8")))
		if (saved.clientId === activeClientId()) return restorePlan(saved)
	} catch {
		// Missing or unreadable cache. The desktop can request a fresh catalog.
	}
}
let current = restore()
const save = function (next: Catalog) {
	writeFileSync(cache, JSON.stringify(next), { mode: 0o600 })
	current = next
}
export const clearModels = function () {
	current = undefined
}
export const chatgptStatus = function (desktop: boolean) {
	const plan = current?.clientId === activeClientId() ? current : undefined
	return {
		account: account(),
		registrations: desktop ? registrations() : [],
		...visibleMenu(plan ?? { models: [] }, desktop),
		paused: plan?.paused,
	}
}
export const connectChatGPT = async function (clientId: string | undefined, signal: AbortSignal, onLink: (url: string) => void) {
	const welcome = await signIn(clientId, signal, onLink)
	clearModels()
	try {
		const active = activeClientId()
		if (active) save({ clientId: active, models: [] })
		await refreshModels(signal)
		return { welcome }
	} catch (error) {
		const warning = error instanceof ChatGPTError || error instanceof ChatGPTAuthError
			? error.message : "Could not load ChatGPT models. Refresh models to try again."
		return { welcome, warning }
	}
}

const listing = z.object({ models: z.array(z.unknown()) })
export const refreshModels = async function (signal: AbortSignal) {
	const clientId = activeClientId()
	if (!clientId) throw new ChatGPTError("Connect ChatGPT on the desktop first.")
	const lifetime = AbortSignal.any([signal, AbortSignal.timeout(30_000)])
	const response = await request(await accessToken(lifetime), lifetime).catch(pauseOnLimit)
	const models = planModels(listing.parse(await response.json()).models)
	lifetime.throwIfAborted()
	if (clientId !== activeClientId()) throw new ChatGPTError("ChatGPT account changed.")
	save(updatePlan(current?.clientId === clientId ? current : { clientId, models: [] }, models))
	if (!models.length) throw new ChatGPTError("No eligible models for this ChatGPT account or workspace.")
}
export const selectModel = function (model: string, effort?: Effort) {
	const choice = current && modelSelection(current.models, model, effort)
	if (!current || current.clientId !== activeClientId() || !choice)
		throw new ChatGPTError("Refresh models and choose an available ChatGPT model.")
	save({ ...current, ...choice, paused: false, needsSelection: false })
}

let notifyPause: (() => void) | undefined
export const onPlanLimit = function (notify: () => void) {
	notifyPause = notify
}

const pauseOnLimit = function (error: unknown): never {
	if (error instanceof PlanLimit && current) {
		current = { ...current, selected: undefined, effort: undefined, paused: true }
		notifyPause?.()
		save(current)
	}
	throw error
}

export const chatgptInfer = async function (
	instructions: string, content: string, signal: AbortSignal, images: string[] = [], preview?: Preview,
) {
	const menu = chatgptStatus(false)
	const { selected: model, effort } = menu
	if (images.length && !selectedModel(menu)?.vision)
		throw new ChatGPTError("Refresh ChatGPT models and select a model with image input.")
	if (!model) throw new ChatGPTError("Choose a ChatGPT model on the desktop first.")
	const token = await accessToken(signal)
	try {
		const response = await request(token, signal, {
			model, instructions, store: false, stream: true,
			reasoning: effort && { effort },
			input: [{ role: "user", content: images.length ? [
				{ type: "input_text", text: content },
				...images.map(image_url => ({ type: "input_image", image_url, detail: "auto" })),
			] : content }],
		})
		return await readReply(response, signal, preview)
	} catch (error) {
		signal.throwIfAborted()
		pauseOnLimit(error)
	}
}
