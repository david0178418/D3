import { existsSync } from "node:fs"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { homedir, tmpdir } from "node:os"
import { delimiter, isAbsolute, join, resolve } from "node:path"
import { stripVTControlCharacters } from "node:util"
import { grokConnected, grokInfer, grokLogin, grokLogout } from "./grok"
import { executable } from "./provider-install"
import { clouds, type Cloud } from "./providers"

type OnDeviceCode = (code: string) => void
const credentialStore = ["-c", 'cli_auth_credentials_store="file"']
const home = resolve(process.env.D3_HOME ?? join(homedir(), ".local/share/d3"), "providers/Codex")
const codexHome = join(home, ".codex")
const marker = join(home, "connected")

export const available = function () {
	return clouds.filter((provider) => provider === "Grok" ? grokConnected() : provider === "Codex" && existsSync(marker))
}

// Allow the native login flow to launch the desktop browser. Inference has
// its own home and never inherits browser access, API keys or CLI settings.
const environment = function (browser: boolean) {
	const env = process.env
	return {
		HOME: browser ? homedir() : home,
		USERPROFILE: browser ? homedir() : home,
		CODEX_HOME: codexHome,
		PATH: (env.PATH ?? "").split(delimiter).filter(isAbsolute).join(delimiter),
		SystemRoot: env.SystemRoot,
		TEMP: tmpdir(),
		TMP: tmpdir(),
		...(browser && {
			BROWSER: process.platform === "linux" ? "xdg-open" : undefined,
			DISPLAY: env.DISPLAY,
			XAUTHORITY: env.XAUTHORITY,
			WAYLAND_DISPLAY: env.WAYLAND_DISPLAY,
			XDG_RUNTIME_DIR: env.XDG_RUNTIME_DIR,
			DBUS_SESSION_BUS_ADDRESS: env.DBUS_SESSION_BUS_ADDRESS,
			APPDATA: env.APPDATA,
			LOCALAPPDATA: env.LOCALAPPDATA,
		}),
	}
}

// Only the short-lived, manually entered code belongs in the desktop UI.
// Never forward the raw CLI output or authentication URLs.
const readOutput = async function (stdout: ReadableStream<Uint8Array>, onDeviceCode?: OnDeviceCode) {
	if (!onDeviceCode) return new Response(stdout).text()
	let text = ""
	let sent = false
	const decoder = new TextDecoder()
	for await (const chunk of stdout) {
		if (sent) continue
		text += decoder.decode(chunk, { stream: true })
		const plain = stripVTControlCharacters(text)
		const code = plain.match(/^\s*([A-Z0-9]{3,8}-[A-Z0-9]{3,8})[ \t]*\r?\n/m)?.[1]
		if (code && plain.includes("https://auth.openai.com/codex/device")) {
			sent = true
			onDeviceCode(code)
		}
	}
	return ""
}

const runCodex = async function (
	args: string[],
	signal: AbortSignal,
	{ input, browser = false, onDeviceCode }: { input?: string; browser?: boolean; onDeviceCode?: OnDeviceCode } = {},
) {
	const cwd = await mkdtemp(join(tmpdir(), "d3-request-"))
	try {
		signal.throwIfAborted()
		const child = Bun.spawn([executable(), ...args], {
			cwd,
			env: environment(browser),
			stdin: input === undefined ? "ignore" : Buffer.from(input),
			stdout: "pipe",
			stderr: "ignore",
			signal,
			killSignal: "SIGTERM",
			maxBuffer: 4 * 1024 * 1024,
			windowsHide: true,
		})
		const [status, output] = await Promise.all([child.exited, readOutput(child.stdout, onDeviceCode)])
		signal.throwIfAborted()
		if (status !== 0) throw Error("Provider failed.")
		return output.trim()
	} finally {
		await rm(cwd, { recursive: true, force: true })
	}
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
		if (provider === "Grok") return await grokLogout()
		if (existsSync(marker)) {
			const args = ["logout", ...credentialStore]
			// An expired or damaged login must still be removable on this computer.
			await runCodex(args, AbortSignal.timeout(15_000)).catch(() => {})
		}
		await clearProfile()
	} finally {
		changing.delete(provider)
	}
}

const signIn = async function (
	signal: AbortSignal,
	method: string,
	apiKey?: string,
	onDeviceCode?: OnDeviceCode,
) {
	const args = ["login", ...credentialStore]
	if (method === "key" && apiKey) {
		await runCodex([...args, "--with-api-key"], signal, { input: apiKey })
	} else if (method === "device" && onDeviceCode) {
		await runCodex([...args, "--device-auth"], signal, { onDeviceCode })
	} else if (method === "browser") {
		await runCodex(args, signal, { browser: true })
	} else throw Error("Unknown Codex sign-in method.")
	await runCodex([...args, "status"], AbortSignal.any([signal, AbortSignal.timeout(15_000)]))
}

export const login = async function (
	provider: Cloud,
	signal: AbortSignal,
	method = "browser",
	apiKey?: string,
	onDeviceCode?: OnDeviceCode,
) {
	if (changing.has(provider) || available().includes(provider)) throw Error("Already connecting or signed in.")
	changing.add(provider)
	try {
		if (provider === "Grok") return await grokLogin(signal, method === "key" ? apiKey : undefined)
		await clearProfile()
		await mkdir(codexHome, { recursive: true, mode: 0o700 })
		await signIn(signal, method, apiKey, onDeviceCode)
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
	return [
		"exec", "--ephemeral", "--skip-git-repo-check", "--ignore-user-config", "--ignore-rules",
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
	provider: Cloud, system: string, content: string, format: object, signal: AbortSignal,
): Promise<unknown> {
	if (changing.has(provider) || !available().includes(provider)) throw Error("Sign in on the desktop first.")

	const controller = new AbortController()
	active.set(controller, provider)
	try {
		const instructions = system + "\nDo not use tools. Return only JSON matching this schema. No Markdown.\n" +
			JSON.stringify(format)
		const lifetime = AbortSignal.any([signal, controller.signal])
		if (provider === "Grok") return await grokInfer(instructions, content, lifetime)
		const output = await runCodex(codexArgs(instructions), lifetime, { input: content })
		return JSON.parse(output)
	} catch {
		throw Error(provider + " could not return a valid response. Retry or sign in again.")
	} finally {
		active.delete(controller)
	}
}
