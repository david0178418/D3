import { existsSync } from "node:fs"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { homedir, tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { executable } from "./provider-install"
import { clouds, type Cloud } from "./providers"

const root = resolve(process.env.D3_HOME ?? join(homedir(), ".local/share/d3"), "providers")
const profile = function (provider: Cloud) {
	return join(root, provider)
}
const marker = function (provider: Cloud) {
	return join(profile(provider), "connected")
}

export const available = function () {
	return clouds.filter((provider) => existsSync(marker(provider)))
}

// Allow the native login flow to launch the desktop browser. Inference has
// its own home and never inherits browser access, API keys or CLI settings.
const environment = function (provider: Cloud, login: boolean) {
	const home = profile(provider)
	const env = process.env
	return {
		HOME: login ? homedir() : home,
		USERPROFILE: login ? homedir() : home,
		CODEX_HOME: join(home, ".codex"),
		GROK_HOME: join(home, ".grok"),
		CLAUDE_CONFIG_DIR: join(home, ".claude"),
		GROK_DISABLE_AUTOUPDATER: "1",
		GROK_WORKFLOWS: "0",
		DISABLE_AUTOUPDATER: "1",
		SystemRoot: env.SystemRoot,
		TEMP: tmpdir(),
		TMP: tmpdir(),
		...(login && {
			PATH: env.PATH,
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

const run = async function (provider: Cloud, args: string[], signal: AbortSignal, input?: string) {
	const cwd = await mkdtemp(join(tmpdir(), "d3-request-"))
	try {
		signal.throwIfAborted()
		const child = Bun.spawn([executable(provider), ...args], {
			cwd,
			env: environment(provider, input === undefined),
			stdin: input === undefined ? "ignore" : Buffer.from(input),
			stdout: "pipe",
			stderr: "ignore",
			signal,
			killSignal: "SIGKILL",
			maxBuffer: 4 * 1024 * 1024,
			windowsHide: true,
		})
		const [status, output] = await Promise.all([child.exited, new Response(child.stdout).text()])
		signal.throwIfAborted()
		if (status !== 0) throw Error("Provider failed.")
		return output.trim()
	} finally {
		await rm(cwd, { recursive: true, force: true })
	}
}

const changing = new Set<Cloud>()
const active = new Map<AbortController, Cloud>()
const disconnect = async function (provider: Cloud) {
	for (const [controller, current] of active) {
		if (provider === current) controller.abort()
	}
	await rm(profile(provider), { recursive: true, force: true, maxRetries: 3 })
}

export const logout = async function (provider: Cloud) {
	if (changing.has(provider)) throw Error("A sign-in change is already in progress.")
	changing.add(provider)
	try {
		await disconnect(provider)
	} finally {
		changing.delete(provider)
	}
}

const loginArgs = {
	Codex: ["login", "-c", 'cli_auth_credentials_store="file"'],
	Grok: ["login", "--oauth"],
	Claude: ["auth", "login"],
}

export const login = async function (provider: Cloud, signal: AbortSignal) {
	if (changing.has(provider) || available().includes(provider)) throw Error("Already connecting or signed in.")
	changing.add(provider)
	try {
		await disconnect(provider)
		await mkdir(join(profile(provider), "." + provider.toLowerCase()), { recursive: true, mode: 0o700 })
		await run(provider, loginArgs[provider], signal)
		await writeFile(marker(provider), "", { mode: 0o600 })
	} catch {
		await disconnect(provider)
		throw Error("Sign-in failed or was cancelled. Try again on the desktop.")
	} finally {
		changing.delete(provider)
	}
}

const args = function (provider: Cloud, system: string) {
	switch (provider) {
		case "Codex":
			return [
				"exec", "--ephemeral", "--skip-git-repo-check", "--ignore-user-config", "--ignore-rules",
				"--web-search", "disabled", "--no-subagents",
				"-c", 'default_permissions="d3"',
				"-c", 'permissions.d3.filesystem={":root"="none",":project_roots"="read"}',
				"-c", 'cli_auth_credentials_store="file"',
				"-c", "project_doc_max_bytes=0",
				"-c", "developer_instructions=" + JSON.stringify(system),
				...["shell_tool", "unified_exec", "shell_snapshot", "apps", "plugins", "image_generation",
					"view_image", "browser_use", "computer_use", "hooks", "external_agent_memory_import", "goals",
					"multi_agent", "multi_agent_v2"].flatMap((feature) => ["--disable", feature]),
				"-",
			]
		case "Grok":
			// An empty --tools is ignored. Select one known built-in and
			// remove it explicitly, along with the always-on MCP bridge.
			return [
				"-p", "--verbatim", "--max-turns", "1", "--no-memory", "--no-subagents",
				"--disable-web-search", "--permission-mode", "dontAsk", "--tools", "todo_write",
				"--disallowed-tools", "todo_write,CallMcpTool,ListMcpResources,search_tool,use_tool",
				"--system-prompt-override", system,
			]
		case "Claude":
			return [
				"-p", "--safe-mode", "--strict-mcp-config", "--no-session-persistence",
				"--disable-slash-commands", "--tools", "", "--system-prompt", system,
			]
	}
}

export const infer = async function (
	provider: Cloud, system: string, content: string, format: object, signal: AbortSignal,
): Promise<unknown> {
	if (changing.has(provider) || !available().includes(provider)) throw Error("Sign in on the desktop first.")
	if (!existsSync(executable(provider))) throw Error("Provider helper missing. Sign out and sign in again to install it.")
	const controller = new AbortController()
	active.set(controller, provider)
	try {
		const instructions = system + "\nDo not use tools. Return only JSON matching this schema. No Markdown.\n" +
			JSON.stringify(format)
		const output = await run(provider, args(provider, instructions), AbortSignal.any([signal, controller.signal]), content)
		return JSON.parse(output)
	} catch {
		throw Error(provider + " could not return a valid response. Retry or sign in again.")
	} finally {
		active.delete(controller)
	}
}
