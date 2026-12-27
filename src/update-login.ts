import { createHash } from "node:crypto"
import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { isAbsolute, join, resolve } from "node:path"
import { z } from "zod"

const prefix = "--d3-login="
const origin = z.url({ protocol: /^https$/ }).refine(value => new URL(value).origin === value)
const profile = z.strictObject({
	home: z.string().refine(isAbsolute).optional(),
	port: z.string().regex(/^\d{1,5}$/).optional(),
	origin: origin.optional(),
	companion: origin.optional(),
	cloudflared: z.string().refine(isAbsolute).optional(),
})

// OS login does not inherit the original terminal's environment. Restore
// routing and profile options only. Never put credentials in a startup command.
export const restoreLogin = function (args: readonly string[]) {
	const arg = args.find(value => value.startsWith(prefix))
	if (!arg) return false
	const options = profile.parse(JSON.parse(Buffer.from(arg.slice(prefix.length), "base64url").toString()))
	if (options.home) process.env.D3_HOME = options.home
	if (options.port) process.env.D3_PORT = options.port
	if (options.origin) process.env.D3_ORIGIN = options.origin
	if (options.companion) process.env.D3_COMPANION_ORIGIN = options.companion
	if (options.cloudflared) process.env.D3_CLOUDFLARED = options.cloudflared
	return true
}

export const loginItem = function () {
	const home = process.env.D3_HOME ? resolve(process.env.D3_HOME) : undefined
	const options = profile.parse({
		home, port: process.env.D3_PORT, origin: process.env.D3_ORIGIN,
		companion: process.env.D3_COMPANION_ORIGIN, cloudflared: process.env.D3_CLOUDFLARED,
	})
	const id = createHash("sha256").update(home ?? "default").digest("hex").slice(0, 16)
	const argument = prefix + Buffer.from(JSON.stringify(options)).toString("base64url")
	return { name: "D3-" + id, argument }
}

export const linuxLogin = function (launcher: string, enabled: boolean, item: ReturnType<typeof loginItem>) {
	const config = process.env.XDG_CONFIG_HOME || join(homedir(), ".config")
	const folder = join(config, "autostart")
	const path = join(folder, item.name + ".desktop")
	if (!enabled) {
		if (existsSync(path)) rmSync(path)
		return
	}
	if (!isAbsolute(launcher) || /[\r\n\t]/.test(launcher)) throw Error("Unsupported AppImage path")
	// Desktop Entry Exec quoting is separate from string-value escaping.
	const escaped = launcher.replace(/["`$\\]/g, "\\$&").replaceAll("\\", "\\\\").replaceAll("%", "%%")
	const entry = '[Desktop Entry]\nType=Application\nName=D3\nExec="' + escaped + '" ' + item.argument + "\n"
	mkdirSync(folder, { recursive: true, mode: 0o700 })
	const temp = path + ".new"
	rmSync(temp, { force: true })
	writeFileSync(temp, entry, { flag: "wx", mode: 0o600 })
	renameSync(temp, path)
}
