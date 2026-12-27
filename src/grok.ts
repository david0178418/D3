import { existsSync } from "node:fs"
import { mkdir, mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { StoredSdkCredentials } from "@cursor/sdk"
import { providerHome } from "./provider-cli"
import { choiceFor } from "./provider-models"

const profile = providerHome("GrokBuild")
const authPath = join(profile, "auth.json")
const backendUrl = "https://api2.cursor.sh"

// The SDK also accepts environment overrides. D3 only signs in to production.
const loadSdk = async function () {
	if (process.env.CURSOR_BACKEND_URL || process.env.CURSOR_API_BASE_URL || process.env.CURSOR_WEBSITE_URL)
		throw Error("Custom Grok Build endpoints are not supported.")
	return import("@cursor/sdk")
}

const usable = function (credentials?: StoredSdkCredentials) {
	if (credentials?.apiKey.trim() && credentials.backendUrl === backendUrl &&
		(credentials.apiKeyExpiresAtMs === undefined || credentials.apiKeyExpiresAtMs > Date.now()))
		return credentials
}

// Let the SDK validate the on-disk profile. Cache only its expiry, never
// credentials, and recheck the actual key when starting a request.
let expires = 0
let generation = 0
export const grokConnected = function () {
	return expires > Date.now()
}

export const refreshGrok = async function () {
	const version = generation
	let next = 0
	if (existsSync(authPath)) {
		try {
			const { FileCredentialStore } = await loadSdk()
			const credentials = usable(await new FileCredentialStore(authPath).load())
			if (credentials) next = credentials.apiKeyExpiresAtMs ?? Infinity
		} catch {
			// An unreadable or expired profile can be replaced by signing in.
		}
	}
	if (version !== generation || next === expires) return false
	expires = next
	return true
}

export const grokLogin = async function (signal: AbortSignal, onLink: (url: string) => void, apiKey?: string) {
	const { Cursor, FileCredentialStore, InMemoryCredentialStore } = await loadSdk()
	const pending = new InMemoryCredentialStore()
	signal.throwIfAborted()
	if (apiKey !== undefined) {
		if (!apiKey.trim()) throw Error("Enter a Cursor API key.")
		await Cursor.me({ apiKey })
		await pending.save({ version: 1, backendUrl, apiKey, createdAtMs: Date.now() })
	} else {
		await Cursor.auth.login({
			apiKeyName: "D3 Grok Build",
			backendUrl,
			openBrowser: false,
			onLoginUrl: onLink,
			store: pending,
			signal,
		})
	}
	const credentials = usable(await pending.load())
	if (!credentials) throw Error("Grok Build sign-in failed.")
	signal.throwIfAborted()
	await new FileCredentialStore(authPath).save(credentials)
	generation++
	expires = credentials.apiKeyExpiresAtMs ?? Infinity
	if (signal.aborted) {
		await grokLogout()
		signal.throwIfAborted()
	}
}

export const grokLogout = async function () {
	// Sign-out is local. The account owner can revoke the key in the dashboard.
	generation++
	expires = 0
	await rm(profile, { recursive: true, force: true })
}

export const grokInfer = async function (system: string, content: string, signal: AbortSignal): Promise<unknown> {
	const { selected, effort } = choiceFor("Grok")
	const { Agent, emptyFs, FileCredentialStore, JsonlLocalAgentStore } = await loadSdk()
	const credentials = usable(await new FileCredentialStore(authPath).load())
	if (!credentials) throw Error("Sign in to Grok Build again.")
	signal.throwIfAborted()
	const root = await mkdtemp(join(tmpdir(), "d3-grok-"))
	try {
		const cwd = join(root, "empty")
		await mkdir(cwd)
		const agent = await Agent.create({
			apiKey: credentials.apiKey,
			model: selected === "default" ? { id: selected } : {
				id: "grok-4.7",
				params: [
					{ id: "reasoning_effort", value: effort ?? "medium" },
					{ id: "fast", value: String(selected === "grok-4.7-fast") },
				],
			},
			tools: [],
			local: {
				cwd,
				store: new JsonlLocalAgentStore(join(root, "session")),
				settingSources: [],
				loadParentRules: false,
				autoReview: false,
				// The SDK runs on a virtual filesystem even on hosts without a
				// command sandbox. The agent has no host filesystem or shell.
				fs: emptyFs(),
				onToolApproval: async () => ({ kind: "rejected", reason: "D3 accepts text only.", interrupt: true }),
			},
		})
		try {
			signal.throwIfAborted()
			// The SDK gates custom system prompts by account. Use the same single
			// text request as T3 Code and keep D3's reviewed data in a JSON block.
			const run = await agent.send(system + "\n\nRequest data (JSON):\n" + content, { signal })
			const result = await run.wait()
			signal.throwIfAborted()
			if (result.status !== "finished" || !result.result || result.result.length > 4 * 1024 * 1024)
				throw Error("Invalid Grok Build response.")
			return JSON.parse(result.result)
		} finally {
			await agent[Symbol.asyncDispose]()
		}
	} finally {
		await rm(root, { recursive: true, force: true, maxRetries: 3 })
	}
}
