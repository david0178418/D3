import { existsSync } from "node:fs"
import { mkdir, mkdtemp, rm } from "node:fs/promises"
import { homedir, tmpdir } from "node:os"
import { join, resolve } from "node:path"

const profile = resolve(process.env.D3_HOME ?? join(homedir(), ".local/share/d3"), "providers/GrokBuild")
const authPath = join(profile, "auth.json")
const backendUrl = "https://api2.cursor.sh"

// The SDK also accepts environment overrides. D3 only signs in to production.
const loadSdk = async function () {
	if (process.env.CURSOR_BACKEND_URL || process.env.CURSOR_API_BASE_URL || process.env.CURSOR_WEBSITE_URL)
		throw Error("Custom Grok Build endpoints are not supported.")
	return import("@cursor/sdk")
}

export const grokConnected = function () {
	return existsSync(authPath)
}

export const grokLogin = async function (signal: AbortSignal, apiKey?: string) {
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
			openBrowser: true,
			// Never print a login URL to the desktop host's logs.
			onLoginUrl: () => {},
			store: pending,
			signal,
		})
	}
	const credentials = await pending.load()
	if (!credentials) throw Error("Grok Build sign-in failed.")
	signal.throwIfAborted()
	await new FileCredentialStore(authPath).save(credentials)
	if (signal.aborted) {
		await grokLogout()
		signal.throwIfAborted()
	}
}

export const grokLogout = async function () {
	// Sign-out is local. The account owner can revoke the key in the dashboard.
	await rm(profile, { recursive: true, force: true })
}

export const grokInfer = async function (system: string, content: string, signal: AbortSignal): Promise<unknown> {
	const { Agent, emptyFs, FileCredentialStore, JsonlLocalAgentStore } = await loadSdk()
	const credentials = await new FileCredentialStore(authPath).load()
	if (!credentials?.apiKey.trim() || credentials.backendUrl !== backendUrl ||
		(credentials.apiKeyExpiresAtMs !== undefined && credentials.apiKeyExpiresAtMs <= Date.now()))
		throw Error("Sign in to Grok Build again.")
	signal.throwIfAborted()
	const root = await mkdtemp(join(tmpdir(), "d3-grok-"))
	try {
		const cwd = join(root, "empty")
		await mkdir(cwd)
		const agent = await Agent.create({
			apiKey: credentials.apiKey,
			model: { id: "default" },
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
