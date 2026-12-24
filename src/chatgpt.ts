import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { z } from "zod"
import { accessToken, account, activeClientId, ChatGPTAuthError, registrations, signIn } from "./chatgpt-auth"
import { ChatGPTError, PlanLimit, readReply, request } from "./chatgpt-responses"
import { providerHome } from "./provider-cli"

const cache = join(providerHome("ChatGPT"), "models.json")
const slug = z.string().min(1).max(200)
const catalog = z.object({
	clientId: z.string(),
	models: z.array(z.object({ slug, name: z.string().min(1) })),
	selected: slug.optional(),
	paused: z.boolean().optional(),
})
type Catalog = z.infer<typeof catalog>

// No network on launch. A saved choice is valid only for this registration.
// Never substitute a new model when a previously chosen one disappears.
const restore = function () {
	try {
		const saved = catalog.parse(JSON.parse(readFileSync(cache, "utf8")))
		if (saved.clientId === activeClientId()) return saved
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
	const list = current?.clientId === activeClientId() ? current?.models ?? [] : []
	const selected = current?.paused ? undefined : list.find((model) => model.slug === current?.selected)
	return {
		account: account(),
		registrations: desktop ? registrations() : [],
		models: desktop ? list : selected ? [selected] : [],
		selected: selected?.slug,
		paused: current?.paused,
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
const visible = z.object({ slug, display_name: z.string().min(1), visibility: z.literal("list") })
export const refreshModels = async function (signal: AbortSignal) {
	const clientId = activeClientId()
	if (!clientId) throw new ChatGPTError("Connect ChatGPT on the desktop first.")
	const lifetime = AbortSignal.any([signal, AbortSignal.timeout(30_000)])
	const response = await request(await accessToken(lifetime), lifetime).catch(pauseOnLimit)
	const models = listing.parse(await response.json()).models.flatMap((entry) => {
		const item = visible.safeParse(entry)
		return item.success ? [{ slug: item.data.slug, name: item.data.display_name }] : []
	})
	lifetime.throwIfAborted()
	if (clientId !== activeClientId()) throw new ChatGPTError("ChatGPT account changed.")
	const selected = current?.clientId === clientId ? current.selected : undefined
	save({ clientId, models, paused: current?.paused, selected: models.some((m) => m.slug === selected) ? selected : undefined })
	if (!models.length) throw new ChatGPTError("No eligible models for this ChatGPT account or workspace.")
}
export const selectModel = function (model: string) {
	if (!current || current.clientId !== activeClientId() || !current.models.some((m) => m.slug === model))
		throw new ChatGPTError("Refresh models and choose an available ChatGPT model.")
	save({ ...current, selected: model, paused: false })
}

let notifyPause: (() => void) | undefined
export const onPlanLimit = function (notify: () => void) {
	notifyPause = notify
}

const pauseOnLimit = function (error: unknown): never {
	if (error instanceof PlanLimit && current) {
		current = { ...current, selected: undefined, paused: true }
		notifyPause?.()
		save(current)
	}
	throw error
}

export const chatgptInfer = async function (instructions: string, content: string, signal: AbortSignal) {
	const model = chatgptStatus(false).selected
	if (!model) throw new ChatGPTError("Choose a ChatGPT model on the desktop first.")
	const token = await accessToken(signal)
	try {
		const response = await request(token, signal, {
			model, instructions, store: false, stream: true,
			input: [{ role: "user", content }],
		})
		return await readReply(response, signal)
	} catch (error) {
		signal.throwIfAborted()
		pauseOnLimit(error)
	}
}
