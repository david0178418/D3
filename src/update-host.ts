import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { createInterface } from "node:readline"
import { version } from "../package.json"
import { desktopCommand, desktopPreferences, desktopWindow, type DesktopPreferences, type DesktopStatus } from "./update-protocol"
import { artifact, downloadUpdate, findUpdate, type PackageInfo, UpdateError, verifyPackage } from "./update-release"
import { confirmRestart, prepareReplacement } from "./update-install"

type Context = {
	root: string
	managed: () => boolean
	busy: () => boolean
}

const minute = 60_000
const interval = 6 * 60 * minute

export const loadPreferences = function (root: string) {
	const path = join(root, "desktop-settings.json")
	const read = function () {
		return desktopPreferences.parse(existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {})
	}
	const write = function (preferences: DesktopPreferences) {
		const temporary = path + ".new"
		rmSync(temporary, { force: true })
		writeFileSync(temporary, JSON.stringify(preferences), { flag: "wx", mode: 0o600, flush: true })
		renameSync(temporary, path)
	}
	return { read, write }
}

export const allowRestart = function (
	preferences: DesktopPreferences,
	manual: boolean,
	busy: boolean,
	visible: boolean,
	lastActive: number,
	now: number,
) {
	if (busy) return false
	if (manual) return true
	return preferences.automatic && preferences.postponed <= now && !visible && now - lastActive >= 5 * minute
}

export const desktopSettings = function (context: Context, stop: () => void) {
	const work = resolve(context.root, "desktop-update")
	const launcher = Bun.isStandaloneExecutable ? process.env.D3_DESKTOP_PACKAGE : undefined
	confirmRestart(work, version)
	// A previous process may have quit mid-download. Never reuse unverified
	// bytes. The installer has its own verified copy beside the launcher.
	if (existsSync(work)) {
		for (const file of [artifact, "downloading"]) {
			try {
				rmSync(join(work, file), { force: true })
			} catch {
				console.warn("Could not remove a previous desktop download.")
			}
		}
	}
	const store = loadPreferences(context.root)
	let preferences: DesktopPreferences
	let status = launcher ? "Waiting to check for updates." : "Updates require the portable executable or AppImage."
	try {
		preferences = store.read()
		if (launcher && !preferences.automatic) status = "Automatic updates are off."
	} catch {
		// Corrupt settings must not silently re-enable automatic downloads or login.
		preferences = desktopPreferences.parse({ login: false, automatic: false })
		status = "Could not read desktop settings. Review your choices."
	}
	if (process.env.D3_RESTART_FAILED === "1") {
		status = "The update failed. The previous launcher was restored. Check again to retry."
	}
	let visible = true
	let loginError = false
	let lastActive = Date.now()
	let pending = true
	let lastReport = 0
	let checking: AbortController | undefined
	let installing = false
	let ready: { path: string; info: PackageInfo } | undefined
	let nextCheck = Date.now() + (process.env.D3_RESTART_FAILED === "1" ? interval : minute)
	let previous = ""
	const options = function () {
		const app = { tray: preferences.tray, startAtLogin: preferences.login ?? context.managed() }
		const message = JSON.stringify(app)
		if (message !== previous) {
			console.log(message)
			previous = message
		}
		return app
	}
	const activity = function () {
		lastActive = Date.now()
	}
	const busy = function () {
		return pending || Date.now() - lastReport > 2 * minute || context.busy()
	}
	const allowed = function (manual: boolean) {
		return allowRestart(preferences, manual, busy(), visible, lastActive, Date.now())
	}
	const check = async function () {
		if (!launcher || checking || installing || ready) return
		checking = new AbortController()
		const signal = AbortSignal.any([checking.signal, AbortSignal.timeout(10 * minute)])
		status = "Checking for updates…"
		try {
			const update = await findUpdate(signal, launcher)
			if (!update) {
				status = "D3 is up to date."
				return
			}
			status = "Downloading D3 " + update.info.version + "…"
			mkdirSync(work, { recursive: true, mode: 0o700 })
			rmSync(join(work, "downloading"), { force: true })
			const path = await downloadUpdate(update.url, work, update.info, signal)
			await verifyPackage(path, launcher, update.info)
			signal.throwIfAborted()
			ready = { path, info: update.info }
			status = "D3 " + update.info.version + " is ready to install."
		} catch (error) {
			status = checking.signal.aborted ? "Download cancelled."
				: error instanceof UpdateError ? error.message : "Update check or download failed. Try again later."
		} finally {
			nextCheck = Date.now() + interval
			checking = undefined
		}
	}
	const install = async function (manual: boolean) {
		if (!launcher || !ready || installing || !allowed(manual)) return
		installing = true
		const release = ready
		const requested = preferences
		status = "Verifying D3 " + release.info.version + " before restart…"
		try {
			const prepared = await prepareReplacement(launcher, release.path, release.info)
			// A new job, keystroke, sync, opt-out or postponement can arrive while
			// copying the files. No async work between this check and shutdown.
			if (!allowed(manual) || ready !== release || preferences !== requested) {
				await prepared.discard()
				status = "Restart deferred. D3 " + release.info.version + " is ready."
				return
			}
			try {
				prepared.install(!visible)
			} catch (error) {
				await prepared.discard()
				throw error
			}
			stop()
		} catch (error) {
			ready = undefined
			nextCheck = Date.now() + interval
			status = error instanceof UpdateError ? error.message : "Could not stage the update. Check disk space and write access."
		} finally {
			installing = false
		}
	}
	const request = function (body: unknown): DesktopStatus {
		const command = desktopCommand.parse(body)
		if (command.op !== "read" && command.op !== "activity") activity()
		switch (command.op) {
			case "activity":
				if (pending !== command.pending) activity()
				pending = command.pending
				lastReport = Date.now()
				break
			case "check":
				void check()
				break
			case "install":
				void install(true)
				break
			case "postpone":
			case "tray":
			case "login":
			case "automatic": {
				const next = !("value" in command) ? { ...preferences, postponed: Date.now() + 24 * 60 * minute }
					: { ...preferences, [command.op]: command.value ?? undefined }
				store.write(next)
				preferences = next
				if (command.op === "automatic") {
					if (command.value) void check()
					else {
						checking?.abort()
						if (launcher && !ready) status = "Automatic updates are off."
					}
				}
				break
			}
		}
		return {
			...preferences, ...options(), managed: context.managed(), loginError, packaged: !!launcher,
			version, status, ready: ready?.info.version, checking: !!checking || installing, busy: busy(),
		}
	}
	createInterface({ input: process.stdin }).on("line", line => {
		const report = desktopWindow.parse(JSON.parse(line))
		if (visible !== report.visible) activity()
		visible = report.visible
		loginError = report.loginError
	})
	options()
	// Avoid sampling every five seconds at the exact start of a peer sync.
	setInterval(() => {
		options()
		if (!preferences.automatic) return
		if (ready) void install(false)
		else if (Date.now() >= nextCheck) void check()
	}, 11_000).unref()
	return { request, activity }
}
