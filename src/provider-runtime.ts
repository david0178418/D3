import type { Preview } from "./chatgpt-progress"
import { ChatGPTAuthError, signOut } from "./chatgpt-auth"
import { chatgptInfer, chatgptStatus, clearModels } from "./chatgpt"
import { ChatGPTError } from "./chatgpt-responses"
import { existsSync } from "node:fs"
import { mkdir, rm, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { claudeStatus, claudeLogin, claudeLogout, claudeInfer } from "./claude"
import { grokConnected, grokInfer, grokLogin, grokLogout } from "./grok"
import { providerHome, runCLI, type OnDeviceCode } from "./provider-cli"
import { choiceFor, forgetChoice } from "./provider-models"
import { clouds, type Cloud } from "./providers"

const credentialStore = ["-c", 'cli_auth_credentials_store="file"']
const home = providerHome("Codex")
const codexHome = join(home, ".codex")
const marker = join(home, "connected")

export const available = function () {
	return clouds.filter((provider) => {
		if (provider === "ChatGPT") return Boolean(chatgptStatus(false).selected)
		if (provider === "Claude") return Boolean(claudeStatus().claudeBilling)
		return provider === "Grok" ? grokConnected() : existsSync(marker)
	})
}

const changing = new Set<Cloud>()
const active = new Map<AbortController, Cloud>()
const clearProfile = async function () {
	await rm(home, { recursive: true, force: true, maxRetries: 3 })
}

export const logout = async function (provider: Cloud) {
	if (changing.has(provider)) throw Error("A sign-in change is already in progress.")
	changing.add(provider)
	try {
		for (const [controller, current] of active) {
			if (provider === current) controller.abort()
		}
		if (provider === "ChatGPT") {
			clearModels()
			return await signOut()
		}
		if (provider === "Claude") return await claudeLogout()
		if (provider === "Grok") return await grokLogout()
		if (existsSync(marker)) {
			const args = ["logout", ...credentialStore]
			// An expired or damaged login must still be removable on this computer.
			await runCLI("Codex", args, AbortSignal.timeout(15_000)).catch(() => {})
		}
		await clearProfile()
	} finally {
		if (provider !== "ChatGPT") forgetChoice(provider)
		changing.delete(provider)
	}
}

const signIn = async function (
	signal: AbortSignal,
	onLink: (url: string) => void,
	method: string,
	apiKey?: string,
	onDeviceCode?: OnDeviceCode,
) {
	const args = ["login", ...credentialStore]
	if (method === "key" && apiKey) {
		await runCLI("Codex", [...args, "--with-api-key"], signal, { input: apiKey })
	} else if (method === "device" && onDeviceCode) {
		await runCLI("Codex", [...args, "--device-auth"], signal, { onDeviceCode })
	} else if (method === "browser") {
		await runCLI("Codex", args, signal, { onLink })
	} else throw Error("Unknown Codex sign-in method.")
	await runCLI("Codex", [...args, "status"], AbortSignal.any([signal, AbortSignal.timeout(15_000)]))
}

export const login = async function (
	provider: Exclude<Cloud, "ChatGPT">,
	signal: AbortSignal,
	onLink: (url: string) => void,
	method = "browser",
	apiKey?: string,
	onDeviceCode?: OnDeviceCode,
) {
	if (changing.has(provider) || available().includes(provider)) throw Error("Already connecting or signed in.")
	changing.add(provider)
	try {
		if (provider === "Claude") return await claudeLogin(method, signal, onLink, apiKey)
		if (provider === "Grok") return await grokLogin(signal, onLink, method === "key" ? apiKey : undefined)
		await clearProfile()
		await mkdir(codexHome, { recursive: true, mode: 0o700 })
		await signIn(signal, onLink, method, apiKey, onDeviceCode)
		signal.throwIfAborted()
		await writeFile(marker, "", { mode: 0o600 })
	} catch {
		if (provider === "Codex") await clearProfile()
		throw Error("Sign-in failed or was cancelled. Try again on the desktop.")
	} finally {
		changing.delete(provider)
	}
}

const codexArgs = function (system: string) {
	const { selected, effort } = choiceFor("Codex")
	return [
		"exec", "--ephemeral", "--skip-git-repo-check", "--ignore-user-config", "--ignore-rules",
		"--model", selected, "--effort", effort ?? "medium",
		"--web-search", "disabled", "--no-subagents",
		"-c", 'default_permissions="d3"',
		"-c", 'permissions.d3.filesystem={":root"="none",":project_roots"="read"}',
		...credentialStore,
		"-c", "project_doc_max_bytes=0",
		"-c", "developer_instructions=" + JSON.stringify(system),
		...["shell_tool", "unified_exec", "shell_snapshot", "apps", "plugins", "image_generation",
			"view_image", "browser_use", "computer_use", "hooks", "external_agent_memory_import", "goals",
			"multi_agent", "multi_agent_v2"].flatMap((feature) => ["--disable", feature]),
		"-",
	]
}

export const infer = async function (
	provider: Cloud, system: string, content: string, format: object, signal: AbortSignal, images: string[] = [], preview?: Preview,
): Promise<unknown> {
	if (images.length && provider !== "ChatGPT") throw Error("Image input is unavailable for this connection.")
	if (changing.has(provider) || !available().includes(provider)) throw Error("Sign in on the desktop first.")

	const controller = new AbortController()
	active.set(controller, provider)
	try {
		const instructions = system + "\nDo not use tools. Return only JSON matching this schema. No Markdown.\n" +
			JSON.stringify(format)
		const lifetime = AbortSignal.any([signal, controller.signal])
		if (provider === "ChatGPT") return await chatgptInfer(instructions, content, lifetime, images, preview)
		if (provider === "Grok") return await grokInfer(instructions, content, lifetime)
		const output = provider === "Claude"
			? await claudeInfer(instructions, content, lifetime)
			: await runCLI("Codex", codexArgs(instructions), lifetime, { input: content })
		return JSON.parse(output)
	} catch (error) {
		if (error instanceof ChatGPTError || error instanceof ChatGPTAuthError) throw error
		throw Error(provider + " could not return a valid response. Retry or sign in again.")
	} finally {
		active.delete(controller)
	}
}
