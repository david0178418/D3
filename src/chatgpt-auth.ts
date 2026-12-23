import { createHash, randomBytes } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { compactDecrypt, CompactEncrypt, createRemoteJWKSet, jwtVerify } from "jose"
import { z } from "zod"
import { providerHome } from "./provider-cli"

export class ChatGPTAuthError extends Error {}

const issuer = "https://auth.openai.com"
const resource = "https://api.openai.com/v1"
const dynamic = "dynamic_agent_client"
const required = ["offline_access", "resource.invoke", "chatgpt.tokens.use.direct"]
const keys = createRemoteJWKSet(new URL("/.well-known/jwks.json", issuer))
const directory = providerHome("ChatGPT")
const file = join(directory, "profile.json")
const registration = z.object({
	clientId: z.string().min(1), subject: z.string().min(1), label: z.string(),
	approved: z.boolean(), needsConsent: z.boolean(),
})
const profile = z.object({
	host: z.uuid(),
	accounts: z.array(registration),
	active: z.object({ clientId: z.string(), encrypted: z.string() }).optional(),
})
type Profile = z.infer<typeof profile>
const tokens = z.object({
	access_token: z.string().min(1), refresh_token: z.string().min(1), id_token: z.string().min(1),
	token_type: z.string().regex(/^Bearer$/i), scope: z.string(), expires_in: z.number().positive(),
})
// OAuth refresh can omit an unchanged scope or ID token.
const replacement = tokens.partial({ id_token: true, scope: true })
const session = tokens.extend({ clientId: z.string(), subject: z.string(), expiresAt: z.number() })
type Session = z.infer<typeof session>

// One D3 host per workspace. Keep registration metadata after sign-out, never the token set.
const read = function (): Profile | undefined {
	if (!existsSync(file)) return { host: crypto.randomUUID(), accounts: [] }
	try {
		return profile.parse(JSON.parse(readFileSync(file, "utf8")))
	} catch {
		return undefined
	}
}
let saved = read()
const current = function () {
	if (!saved) throw new ChatGPTAuthError("Could not read this desktop’s ChatGPT profile.")
	return saved
}
const save = function (next: Profile) {
	const temporary = join(directory, crypto.randomUUID())
	try {
		mkdirSync(directory, { recursive: true, mode: 0o700 })
		writeFileSync(temporary, JSON.stringify(next), { flag: "wx", mode: 0o600 })
		renameSync(temporary, file)
		saved = next
	} finally {
		rmSync(temporary, { force: true })
	}
}

export const registrations = function () {
	return saved?.accounts.map(({ clientId, label }) => ({ clientId, label })) ?? []
}
export const account = function () {
	return saved?.accounts.find((entry) => entry.clientId === saved?.active?.clientId)?.label
}

let invalidated: (() => void) | undefined
export const onInvalidated = function (callback: () => void) {
	invalidated = callback
}

// The Windows credential size limit can be smaller than a single token.
// Keep a per-host key in the desktop keyring and atomically rotate the encrypted file.
const localKey = async function (host: string, create = false) {
	const entry = { service: "D3 ChatGPT", name: host }
	try {
		let encoded = await Bun.secrets.get(entry)
		if (!encoded && create) {
			await Bun.secrets.set({ ...entry, value: randomBytes(32).toString("base64"), persist: "local" })
			encoded = await Bun.secrets.get(entry)
		}
		if (encoded && Buffer.from(encoded, "base64").length === 32) return Buffer.from(encoded, "base64")
	} catch {
		// OS errors may include local identifiers.
	}
	throw new ChatGPTAuthError("Unlock the desktop credential store and try again. On Linux, enable a Secret Service keyring.")
}
const readSession = async function (state: Profile, key: Uint8Array) {
	const active = state.active
	if (!active) throw new ChatGPTAuthError("Sign in to ChatGPT on the desktop.")
	const { plaintext } = await compactDecrypt(active.encrypted, key, {
		keyManagementAlgorithms: ["dir"], contentEncryptionAlgorithms: ["A256GCM"],
	})
	const data = session.parse(JSON.parse(new TextDecoder().decode(plaintext)))
	const owner = state.accounts.find((entry) => entry.clientId === active.clientId)
	if (data.clientId !== active.clientId || data.subject !== owner?.subject)
		throw new ChatGPTAuthError("Sign out and reconnect ChatGPT on this desktop.")
	return data
}
const seal = async function (data: Session, key: Uint8Array) {
	const encrypted = await new CompactEncrypt(new TextEncoder().encode(JSON.stringify(data)))
		.setProtectedHeader({ alg: "dir", enc: "A256GCM" }).encrypt(key)
	return { clientId: data.clientId, encrypted }
}

const post = function (action: "token" | "revoke", form: Record<string, string>, signal: AbortSignal) {
	return fetch(issuer + "/api/accounts/oauth/" + action, {
		method: "POST", redirect: "error", body: new URLSearchParams(form), signal,
	})
}

const authorize = async function (host: string, selected: z.infer<typeof registration> | undefined, signal: AbortSignal) {
	const state = randomBytes(32).toString("base64url")
	const nonce = randomBytes(32).toString("base64url")
	const verifier = randomBytes(32).toString("base64url")
	const pending = Promise.withResolvers<URLSearchParams>()
	const server = Bun.serve({
		hostname: "127.0.0.1", port: 0, development: false,
		fetch(request) {
			const url = new URL(request.url)
			if (request.method !== "GET" || url.origin !== redirect.origin || url.pathname !== redirect.pathname ||
				url.searchParams.get("state") !== state) return new Response(null, { status: 400 })
			pending.resolve(url.searchParams)
			return new Response("Return to D3 to check your ChatGPT connection. You can close this tab.", {
				headers: { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", Connection: "close" },
			})
		},
	})
	const redirect = new URL("http://127.0.0.1:" + server.port + "/auth/callback")
	const abort = function () { pending.reject(signal.reason) }
	signal.addEventListener("abort", abort, { once: true })
	try {
		signal.throwIfAborted()
		const url = new URL("/api/accounts/authorize", issuer)
		url.search = new URLSearchParams({
			client_id: selected?.clientId ?? dynamic, ext_agent_host_id: "urn:uuid:" + host,
			response_type: "code", redirect_uri: redirect.href, resource, nonce, state,
			scope: ["openid", "profile", "email", ...required].join(" "),
			code_challenge_method: "S256", code_challenge: createHash("sha256").update(verifier).digest("base64url"),
		}).toString()
		if (!selected) url.searchParams.set("agent_name_hint", "D3")
		if (selected?.needsConsent) url.searchParams.set("prompt", "consent")
		const command = process.platform === "win32" ? ["rundll32.exe", "url.dll,FileProtocolHandler"] : ["xdg-open"]
		const launch = Bun.spawn([...command, url.href], { stdin: "ignore", stdout: "ignore", stderr: "ignore" })
		void launch.exited.then((code) => {
			if (code !== 0) pending.reject(new ChatGPTAuthError("Could not open the system browser. Check the default browser."))
		})
		const response = await pending.promise
		const code = response.get("code")
		const clientId = response.get("client_id") ?? selected?.clientId
		if (response.has("error") || !code || !clientId || clientId === dynamic ||
			(selected && clientId !== selected.clientId) || (response.has("iss") && response.get("iss") !== issuer))
			throw new ChatGPTAuthError("ChatGPT sign-in was declined or incomplete. Try again on the desktop.")
		return { clientId, nonce, code, verifier, redirect: redirect.href }
	} finally {
		signal.removeEventListener("abort", abort)
		await server.stop(true)
	}
}

const allowed = function (scope: string) {
	const granted = new Set(scope.split(/\s+/))
	return required.every((item) => granted.has(item))
}
const verify = async function (token: string, clientId: string) {
	const { payload } = await jwtVerify(token, keys, {
		issuer, audience: clientId, algorithms: ["RS256"], requiredClaims: ["exp", "sub", "iat"],
	})
	return z.object({ sub: z.string().min(1), email: z.string().optional(), nonce: z.string().optional() }).parse(payload)
}

export const signIn = async function (clientId: string | undefined, signal: AbortSignal) {
	const state = current()
	const selected = state.accounts.find((entry) => entry.clientId === clientId)
	if (state.active || (clientId !== undefined && !selected)) throw new ChatGPTAuthError("Check the selected ChatGPT account.")
	save(state)
	const key = await localKey(state.host, true)
	const grant = await authorize(state.host, selected, signal)
	const result = await post("token", {
		grant_type: "authorization_code", client_id: grant.clientId, resource,
		code: grant.code, code_verifier: grant.verifier, redirect_uri: grant.redirect,
	}, signal)
	if (!result.ok) throw new ChatGPTAuthError("ChatGPT authorization expired or failed. Start sign-in again.")
	const body: unknown = await result.json()
	const id = z.object({ id_token: z.string(), scope: z.string().default("") }).parse(body)
	const identity = await verify(id.id_token, grant.clientId)
	const existing = state.accounts.find((entry) => entry.clientId === grant.clientId)
	if (identity.nonce !== grant.nonce || (existing && identity.sub !== existing.subject))
		throw new ChatGPTAuthError("Could not confirm the selected ChatGPT account.")
	const enabled = allowed(id.scope)
	const entry = {
		clientId: grant.clientId, subject: identity.sub, needsConsent: !enabled,
		label: existing?.label ?? (identity.email || "ChatGPT") + " · " + (state.accounts.length + 1),
		approved: existing?.approved || enabled,
	}
	const accounts = existing ? state.accounts.map((item) => item === existing ? entry : item) : [...state.accounts, entry]
	signal.throwIfAborted()
	if (!enabled) {
		save({ ...state, accounts })
		throw new ChatGPTAuthError("ChatGPT plan use was not granted. Choose the saved account and continue to enable it.")
	}
	const data = tokens.parse(body)
	const active = await seal({ ...data, clientId: entry.clientId, subject: identity.sub,
		expiresAt: Date.now() + data.expires_in * 1000 }, key)
	signal.throwIfAborted()
	save({ ...state, accounts, active })
	return !existing?.approved
}

export const activeClientId = function () {
	return saved?.active?.clientId
}

const terminal = new Set(["invalid_grant", "invalid_refresh_token", "token_expired", "refresh_token_expired",
	"refresh_token_invalidated", "refresh_token_reused"])

const renew = async function (state: Profile) {
	const key = await localKey(state.host)
	const previous = await readSession(state, key)
	if (previous.expiresAt > Date.now() + 60_000) return previous.access_token

	// Finish an in-flight rotation even when the requesting generation is cancelled.
	const result = await post("token", {
		grant_type: "refresh_token", client_id: previous.clientId, refresh_token: previous.refresh_token, resource,
	}, AbortSignal.timeout(15_000))
	const body: unknown = await result.json()
	if (!result.ok) {
		const parsed = z.object({ error: z.union([z.string(), z.object({ code: z.string() })]) }).safeParse(body)
		const failure = parsed.data?.error
		if (terminal.has(typeof failure === "string" ? failure : failure?.code ?? "")) {
			save({ ...state, active: undefined })
			invalidated?.()
			throw new ChatGPTAuthError("Reconnect ChatGPT on the desktop. The previous session has ended.")
		}
		throw new ChatGPTAuthError("Could not renew ChatGPT access. Try again later.")
	}
	const updates = replacement.parse(body)
	const data = { ...previous, ...updates, id_token: updates.id_token ?? previous.id_token, scope: updates.scope ?? previous.scope }
	const subject = updates.id_token ? (await verify(updates.id_token, previous.clientId)).sub : previous.subject
	if (subject !== previous.subject || !allowed(data.scope)) {
		const accounts = state.accounts.map((entry) => entry.clientId === previous.clientId ? { ...entry, needsConsent: true } : entry)
		save({ ...state, accounts, active: undefined })
		invalidated?.()
		throw new ChatGPTAuthError("Reconnect ChatGPT on the desktop to confirm the account and plan permission.")
	}
	const active = await seal({ ...data, expiresAt: Date.now() + data.expires_in * 1000 }, key)
	save({ ...state, active })
	return data.access_token
}

let pending: Promise<string> | undefined
export const accessToken = async function (signal: AbortSignal) {
	signal.throwIfAborted()
	const state = current()
	if (!state.active) throw new ChatGPTAuthError("Sign in to ChatGPT on the desktop.")
	pending ??= renew(state).finally(() => { pending = undefined })
	const token = await pending
	signal.throwIfAborted()
	return token
}

const revoke = async function (data: Session) {
	for (let attempt = 0; attempt < 2; attempt++) {
		if (attempt) await Bun.sleep(600)
		const result = await post("revoke", {
			token: data.refresh_token, token_type_hint: "refresh_token", client_id: data.clientId,
		}, AbortSignal.timeout(5000)).catch(() => undefined)
		if (result?.status === 200) return true
		if (result && result.status < 500) break
	}
	return false
}

export const signOut = async function () {
	await pending?.catch(() => {})
	const state = current()
	if (!state.active) return
	let confirmed = false
	try {
		const key = await localKey(state.host)
		confirmed = await revoke(await readSession(state, key))
	} catch {
		// Clear local access even if the keyring or the network is unavailable.
	} finally {
		save({ ...state, active: undefined })
	}
	if (!confirmed) throw new ChatGPTAuthError("Signed out locally. Revocation was not confirmed. Disconnect D3 in ChatGPT settings.")
}
