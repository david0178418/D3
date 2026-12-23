import { homedir, tmpdir } from "node:os"
import { delimiter, isAbsolute, join } from "node:path"
import { mkdtemp, rm } from "node:fs/promises"

export type CLI = "Codex" | "Claude"
const windows = process.platform === "win32"
const env = process.env

// Installers can update the user's PATH, but the running desktop won't see
// the change until restart. Include the documented install directories.
const locate = function (provider: CLI) {
	const dirs = [
		...(env.PATH ?? "").split(delimiter).filter(isAbsolute),
		join(homedir(), ".local", "bin"),
	]
	if (provider === "Codex" && windows && env.LOCALAPPDATA)
		dirs.push(join(env.LOCALAPPDATA, "Programs", "OpenAI", "Codex", "bin"))
	const name = provider.toLowerCase() + (windows ? ".exe" : "")
	for (const dir of dirs) {
		const path = Bun.which(join(dir, name))
		if (path) return path
	}
	return null
}

export const executable = function (provider: CLI) {
	const path = locate(provider)
	if (!path) throw Error("Provider CLI missing. Run setup again.")
	return path
}

export const install = async function (provider: CLI, signal: AbortSignal) {
	if (locate(provider)) return
	const base = provider === "Claude" ? "https://claude.ai" : "https://chatgpt.com/codex"
	const url = base + (windows ? "/install.ps1" : "/install.sh")
	// Download before execution so an interrupted response never runs a partial script.
	const script = windows ? undefined : await fetch(url, { signal }).then(async (response) => {
		if (!response.ok) throw Error("Installer unavailable.")
		return await response.bytes()
	})
	const command = windows
		? ["powershell.exe", "-NoProfile", "-NonInteractive", "-Command",
			`$ErrorActionPreference='Stop'; irm '${url}' | iex`]
		: [provider === "Claude" ? "/bin/bash" : "/bin/sh", "-s"]
	const cwd = await mkdtemp(join(tmpdir(), "d3-setup-"))
	try {
		signal.throwIfAborted()
		const child = Bun.spawn(command, {
			cwd, signal, windowsHide: true,
			env: {
				PATH: env.PATH, HOME: homedir(), USERPROFILE: homedir(),
				LOCALAPPDATA: env.LOCALAPPDATA, APPDATA: env.APPDATA, SystemRoot: env.SystemRoot,
				TEMP: tmpdir(), TMP: tmpdir(), SHELL: env.SHELL, CODEX_NON_INTERACTIVE: "1",
			},
			stdin: script ?? "ignore", stdout: "ignore", stderr: "ignore",
		})
		if (await child.exited !== 0 || !locate(provider)) throw Error("Installation failed.")
	} finally {
		await rm(cwd, { recursive: true, force: true })
	}
}
