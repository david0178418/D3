import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { homedir, tmpdir } from "node:os"
import { delimiter, isAbsolute, join, resolve } from "node:path"
import { stripVTControlCharacters } from "node:util"
import { executable, type CLI } from "./provider-install"

export type OnDeviceCode = (code: string) => void
export const providerHome = function (provider: CLI | "ChatGPT") {
	return resolve(process.env.D3_HOME ?? join(homedir(), ".local/share/d3"), "providers", provider)
}

// Allow the native login flow to launch the desktop browser. Inference has
// its own home and never inherits browser access, API keys or CLI settings.
const environment = async function (provider: CLI, cwd: string, browser: boolean, apiKey?: string) {
	const env = process.env
	const home = providerHome(provider)
	const user = browser && provider === "Codex" ? homedir() : home
	let opener = process.platform === "linux" && browser ? "xdg-open" : undefined
	if (provider === "Claude" && opener) {
		// Keep Claude's machine-level Console credentials isolated. Only the
		// desktop browser should use the real home and browser preferences.
		opener = join(cwd, "xdg-open")
		await writeFile(opener, '#!/bin/sh\nexport HOME="$D3_BROWSER_HOME"\nexec xdg-open "$@"\n', { mode: 0o700 })
	}
	return {
		HOME: user,
		USERPROFILE: user,
		...(provider === "Codex" ? { CODEX_HOME: join(home, ".codex") } : {
			CLAUDE_CONFIG_DIR: join(home, ".claude"),
			ANTHROPIC_API_KEY: apiKey,
		}),
		PATH: (env.PATH ?? "").split(delimiter).filter(isAbsolute).join(delimiter),
		SystemRoot: env.SystemRoot,
		TEMP: tmpdir(),
		TMP: tmpdir(),
		...(browser && {
			BROWSER: opener,
			D3_BROWSER_HOME: provider === "Claude" ? homedir() : undefined,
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

export const runCLI = async function (
	provider: CLI,
	args: string[],
	signal: AbortSignal,
	{ input, browser = false, apiKey, onDeviceCode }: { apiKey?: string; input?: string; browser?: boolean; onDeviceCode?: OnDeviceCode } = {},
) {
	const cwd = await mkdtemp(join(tmpdir(), "d3-request-"))
	try {
		const env = await environment(provider, cwd, browser, apiKey)
		signal.throwIfAborted()
		const child = Bun.spawn([executable(provider), ...args], {
			cwd,
			env,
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
