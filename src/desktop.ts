import { prerelease } from "../package.json"
import { app, BrowserWindow, dialog, Menu, nativeImage, session, shell, Tray } from "electron"
import { spawn } from "node:child_process"
import { createHash } from "node:crypto"
import { mkdirSync, statSync } from "node:fs"
import { isAbsolute, join, resolve } from "node:path"
import { createInterface } from "node:readline"
import { linuxLogin, loginItem, restoreLogin } from "./update-login"
import { desktopOptions } from "./update-protocol"

if (process.platform === "win32") app.setAppUserModelId("com.deegeegames.d3")
const silent = restoreLogin(process.argv) || process.argv.includes("--d3-background")

// A manual preview must never open the stable installation by default.
if (app.isPackaged && prerelease && !process.env.D3_HOME)
	process.env.D3_HOME = join(app.getPath("home"), ".local/share/d3-preview-0.6")

// Scope the single-instance lock to the workspace so separate D3_HOME hosts still work.
if (process.env.D3_HOME) {
	process.env.D3_HOME = resolve(process.env.D3_HOME)
	const id = createHash("sha256").update(process.env.D3_HOME).digest("hex")
	const profile = join(app.getPath("userData"), id)
	mkdirSync(profile, { recursive: true })
	app.setPath("userData", profile)
}

let tray: Tray | undefined

const portable = function () {
	if (!app.isPackaged) return
	const path = process.platform === "win32" ? process.env.PORTABLE_EXECUTABLE_FILE : process.env.APPIMAGE
	if (path && isAbsolute(path) && statSync(path, { throwIfNoEntry: false })?.isFile()) return path
}

const login = function (launcher: string, enabled: boolean) {
	const item = loginItem()
	if (process.platform === "linux") return linuxLogin(launcher, enabled, item)
	const settings = { path: launcher, args: [item.argument], name: item.name }
	app.setLoginItemSettings({ ...settings, openAtLogin: enabled })
	if (app.getLoginItemSettings(settings).openAtLogin !== enabled) throw Error("Check Windows startup settings.")
}

const start = function () {
	Menu.setApplicationMenu(null)
	const root = app.isPackaged ? process.resourcesPath : join(app.getAppPath(), "..")
	const binary = process.platform === "win32" ? "d3-host.exe" : "d3-host"
	const launcher = portable()
	const host = spawn(join(root, binary), ["--electron"], {
		env: { ...process.env, D3_DESKTOP_PACKAGE: launcher },
		windowsHide: true,
		stdio: ["pipe", "pipe", "inherit"],
	})
	let closing = false
	let ready = false
	const fail = function () {
		if (closing) return
		closing = true
		dialog.showErrorBox("D3 could not run", "Check that the workspace is writable and the port is free. Close any other D3 host and try again.")
		app.quit()
	}
	host.once("error", fail)
	host.stdin.on("error", () => {}) // The host may have already exited via Settings.
	host.once("close", (code) => {
		if (!closing && (!ready || code !== 0)) return fail()
		closing = true
		app.quit()
	})
	app.on("before-quit", (event) => {
		closing = true
		if (!host.pid || host.exitCode !== null || host.signalCode !== null) return
		event.preventDefault()
		host.stdin.end()
		setTimeout(() => host.kill(), 3000).unref()
	})
	const timeout = setTimeout(fail, 30000)
	const output = createInterface({ input: host.stdout })
	output.once("line", (address) => {
		clearTimeout(timeout)
		if (closing) return
		if (!/^http:\/\/127\.0\.0\.1:\d+\/#desktop=[\w-]{43}$/.test(address)) return fail()
		ready = true
		const partition = session.fromPartition("persist:d3-desktop-3")
		partition.setPermissionRequestHandler((_contents, _permission, respond) => respond(false))
		partition.setPermissionCheckHandler(() => false)
		const origin = new URL(address).origin
		partition.webRequest.onBeforeRequest((request, respond) => {
			const url = new URL(request.url)
			respond({ cancel: url.protocol !== "data:" && url.origin !== origin })
		})
		const window = new BrowserWindow({
			show: !silent,
			width: 1280, height: 850, autoHideMenuBar: true,
			icon: join(root, "public/icon-512.png"),
			webPreferences: { session: partition, sandbox: true, contextIsolation: true, nodeIntegration: false },
		})
		const frames = new Set(["/frame.html", "/isolated.html", "/offline-frame.html", "/offline-isolated.html"]
			.map(path => origin + path))
		window.webContents.on("will-frame-navigate", (event) => {
			// A workspace switch may reload the trusted shell at its root.
			const allowed = event.isMainFrame ? event.url === origin + "/" : frames.has(event.url)
			if (!allowed || event.initiator !== window.webContents.mainFrame)
				event.preventDefault()
		})
		window.webContents.setWindowOpenHandler(({ url }) => {
			if (url === "https://chatgpt.com/settings/usage")
				void shell.openExternal(url).catch(() => dialog.showErrorBox("D3", "Open ChatGPT settings in your browser to manage usage."))
			return url === new URL("/notices.txt", address).href ? { action: "allow" } : { action: "deny" }
		})
		const show = function () {
			if (closing) return
			if (window.isMinimized()) window.restore()
			window.show()
			window.focus()
		}
		app.on("second-instance", (_event, args) => {
			if (!args.some(arg => arg.startsWith("--d3-login="))) show()
		})
		const quit = function () {
			if (closing) return
			const choice = dialog.showMessageBoxSync({
				type: "question",
				buttons: ["Keep running", "Quit D3"],
				defaultId: 0,
				cancelId: 0,
				message: "Quit D3?",
				detail: "This disconnects all devices and interrupts running tasks.",
			})
			if (choice === 1) app.quit()
		}
		let keepRunning = true
		let loginError = false
		let startAtLogin: boolean | undefined
		const report = function () {
			if (!closing && host.stdin.writable)
				host.stdin.write(JSON.stringify({ visible: window.isVisible(), loginError }) + "\n")
		}
		output.on("line", line => {
			if (closing || !line.startsWith("{")) return
			try {
				const options = desktopOptions.parse(JSON.parse(line))
				keepRunning = options.tray
				if (launcher && startAtLogin !== options.startAtLogin) {
					login(launcher, options.startAtLogin)
					startAtLogin = options.startAtLogin
					loginError = false
				}
			} catch {
				loginError = true
				startAtLogin = undefined
			}
			report()
		})
		window.on("show", report)
		window.on("hide", report)
		window.on("close", (event) => {
			if (closing) return
			event.preventDefault()
			if (keepRunning) window.hide()
			else quit()
		})
		report()
		const icon = nativeImage.createFromPath(join(root, "public/icon-192.png"))
		tray = new Tray(icon.resize({ width: 24 }))
		tray.setToolTip("D3 · Workspace")
		tray.setContextMenu(Menu.buildFromTemplate([
			{ label: "Open D3", click: show },
			{ type: "separator" },
			{ label: "Quit D3", click: quit },
		]))
		tray.on("click", show)
		app.once("will-quit", () => tray?.destroy())
		void window.loadURL(address).catch(fail)
	})
}

if (app.requestSingleInstanceLock()) void app.whenReady().then(start)
else app.quit()
