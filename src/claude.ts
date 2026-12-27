import { existsSync } from "node:fs"
import { mkdir, readFile, rm, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { z } from "zod"
import { providerHome, runCLI } from "./provider-cli"
import { choiceFor } from "./provider-models"

const home = providerHome("Claude")
const connection = join(home, "connection.json")
const profile = z.discriminatedUnion("method", [
	z.strictObject({ method: z.literal("browser") }),
	z.strictObject({ method: z.literal("console") }),
	z.strictObject({ method: z.literal("key"), apiKey: z.string().min(1).max(4096).regex(/^\S+$/) }),
])
type Profile = z.infer<typeof profile>
const billing = {
	browser: "Claude subscription · plan limits and any enabled extra usage apply",
	console: "Anthropic Console · API billing",
	key: "Anthropic API key configured · API billing",
}
const status = z.object({
	loggedIn: z.literal(true),
	apiProvider: z.literal("firstParty"),
	authMethod: z.string(),
	configDirectory: z.string().optional(),
})
let connected: Profile["method"] | undefined
let generation = 0

export const claudeStatus = function () {
	return { claudeProfile: existsSync(connection), claudeBilling: connected && billing[connected] }
}

// Read only D3's chosen method and optional user-supplied key. Native OAuth
// credentials stay inside Claude Code's profile.
const verify = async function (account: Profile, signal: AbortSignal) {
	const apiKey = account.method === "key" ? account.apiKey : undefined
	const output = await runCLI("Claude", ["auth", "status", "--json"],
		AbortSignal.any([signal, AbortSignal.timeout(10_000)]), { apiKey })
	const auth = status.parse(JSON.parse(output))
	if (auth.configDirectory && auth.configDirectory !== join(home, ".claude"))
		throw Error("Unexpected Claude profile.")
	if (auth.authMethod !== (account.method === "browser" ? "claude.ai" : "api_key"))
		throw Error("Claude billing method changed.")
	return apiKey
}

const readProfile = async function () {
	return profile.parse(JSON.parse(await readFile(connection, "utf8")))
}

const checkConnection = async function (signal: AbortSignal) {
	if (!existsSync(connection)) return
	const account = await readProfile()
	await verify(account, signal)
	return account.method
}

export const refreshClaude = async function (signal: AbortSignal) {
	const current = generation
	const method = await checkConnection(signal).catch(() => undefined)
	if (current !== generation || connected === method) return false
	connected = method
	return true
}

const clear = async function () {
	generation++
	connected = undefined
	await rm(home, { recursive: true, force: true, maxRetries: 3 })
}

export const claudeLogin = async function (method: string, signal: AbortSignal, onLink: (url: string) => void, apiKey?: string) {
	const account = profile.parse(method === "key" ? { method, apiKey } : { method })
	if (existsSync(connection)) throw Error("Disconnect Claude first.")
	await clear()
	try {
		await mkdir(join(home, ".claude"), { recursive: true, mode: 0o700 })
		if (account.method !== "key") {
			const flag = account.method === "console" ? "--console" : "--claudeai"
			await runCLI("Claude", ["auth", "login", flag], signal, { onLink })
		}
		await verify(account, signal)
		await writeFile(connection, JSON.stringify(account), { mode: 0o600 })
		signal.throwIfAborted()
		connected = account.method
	} catch (error) {
		await clear()
		throw error
	}
}

export const claudeLogout = async function () {
	if (existsSync(connection))
		await runCLI("Claude", ["auth", "logout"], AbortSignal.timeout(15_000)).catch(() => {})
	// Local disconnect must also work with an expired login or missing CLI.
	await clear()
}

export const claudeInfer = async function (instructions: string, content: string, signal: AbortSignal) {
	const { selected, effort } = choiceFor("Claude")
	const account = await readProfile()
	if (account.method !== connected) throw Error("Claude connection changed.")
	const apiKey = await verify(account, signal)
	return runCLI("Claude", [
		"-p", "--model", selected, "--effort", effort ?? "medium",
		"--safe-mode", "--strict-mcp-config", "--no-session-persistence",
		"--disable-slash-commands", "--tools", "", "--system-prompt", instructions,
	], signal, { input: content, apiKey })
}
