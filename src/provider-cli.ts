import { mkdtemp, rm } from "node:fs/promises"
import { homedir, tmpdir } from "node:os"
import { delimiter, isAbsolute, join, resolve } from "node:path"
import { stripVTControlCharacters } from "node:util"
import { executable, type CLI } from "./provider-install"

export type OnDeviceCode = (code: string) => void
export const providerHome = function (provider: CLI | "ChatGPT" | "GrokBuild") {
	return resolve(process.env.D3_HOME ?? join(homedir(), ".local/share/d3"), "providers", provider)
}

const environment = function (provider: CLI, browser: boolean, apiKey?: string) {
	const env = process.env
	const home = providerHome(provider)
	const user = browser && provider === "Codex" ? homedir() : home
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
			// The host opens the URL outside the isolated CLI environment on Linux.
			BROWSER: process.platform === "linux" ? "/bin/true" : undefined,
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

// Read complete lines only. Codex uses stderr and Claude uses stdout.
// The host validates the endpoint before displaying or opening a candidate.
const readLinks = async function (stream: ReadableStream<Uint8Array>, onLink: (url: string) => void) {
	const decoder = new TextDecoder()
	let partial = ""
	const scan = function (line: string) {
		for (const match of stripVTControlCharacters(line).matchAll(/https:\/\/[^\s]+/g)) onLink(match[0])
	}
	for await (const chunk of stream) {
		const lines = (partial + decoder.decode(chunk, { stream: true })).split("\n")
		partial = lines.pop() ?? ""
		for (const line of lines) scan(line)
	}
	scan(partial + decoder.decode())
}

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
	{ input, onLink, apiKey, onDeviceCode }: { apiKey?: string; input?: string; onLink?: (url: string) => void; onDeviceCode?: OnDeviceCode } = {},
) {
	const cwd = await mkdtemp(join(tmpdir(), "d3-request-"))
	try {
		const env = environment(provider, !!onLink, apiKey)
		signal.throwIfAborted()
		const child = Bun.spawn([executable(provider), ...args], {
			cwd,
			env,
			stdin: input === undefined ? "ignore" : Buffer.from(input),
			stdout: "pipe",
			stderr: onLink ? "pipe" : "ignore",
			signal,
			killSignal: "SIGTERM",
			maxBuffer: 4 * 1024 * 1024,
			windowsHide: true,
		})
		const [status, output] = await Promise.all([
			child.exited,
			onLink ? readLinks(child.stdout, onLink) : readOutput(child.stdout, onDeviceCode),
			onLink && child.stderr ? readLinks(child.stderr, onLink) : undefined,
		])
		signal.throwIfAborted()
		if (status !== 0) throw Error("Provider failed.")
		return output?.trim() ?? ""
	} finally {
		await rm(cwd, { recursive: true, force: true })
	}
}
