import { app, BrowserWindow, dialog, Menu, nativeImage, session, shell, Tray } from "electron"
import { spawn } from "node:child_process"
import { createHash } from "node:crypto"
import { mkdirSync } from "node:fs"
import { join, resolve } from "node:path"
import { createInterface } from "node:readline"

if (process.platform === "win32") app.setAppUserModelId("com.deegeegames.d3")

// Scope the single-instance lock to the workspace so separate D3_HOME hosts still work.
if (process.env.D3_HOME) {
	const id = createHash("sha256").update(resolve(process.env.D3_HOME)).digest("hex")
	const profile = join(app.getPath("userData"), id)
	mkdirSync(profile, { recursive: true })
	app.setPath("userData", profile)
}

let tray: Tray | undefined

const start = function () {
	Menu.setApplicationMenu(null)
	const root = app.isPackaged ? process.resourcesPath : join(app.getAppPath(), "..")
	const binary = process.platform === "win32" ? "d3-host.exe" : "d3-host"
	const host = spawn(join(root, binary), ["--electron"], {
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
	createInterface({ input: host.stdout }).once("line", (address) => {
		clearTimeout(timeout)
		if (closing) return
		if (!/^http:\/\/127\.0\.0\.1:\d+\/#desktop=[\w-]{43}$/.test(address)) return fail()
		ready = true
		const partition = session.fromPartition("desktop")
		partition.setPermissionRequestHandler((_contents, _permission, respond) => respond(false))
		partition.setPermissionCheckHandler(() => false)
		const origin = new URL(address).origin
		partition.webRequest.onBeforeRequest((request, respond) => {
			const url = new URL(request.url)
			respond({ cancel: url.protocol !== "data:" && url.origin !== origin })
		})
		const window = new BrowserWindow({
			width: 1280, height: 850, autoHideMenuBar: true,
			icon: join(root, "public/icon-512.png"),
			webPreferences: { session: partition, sandbox: true, contextIsolation: true, nodeIntegration: false },
		})
		const frames = new Set([origin + "/frame.html", origin + "/isolated.html"])
		window.webContents.on("will-frame-navigate", (event) => {
			if (event.isMainFrame || !frames.has(event.url) || event.initiator !== window.webContents.mainFrame)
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
		app.on("second-instance", show)
		window.on("close", (event) => {
			if (closing) return
			event.preventDefault()
			window.hide()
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
