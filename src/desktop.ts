import { app, BrowserWindow, dialog, session } from "electron"
import { spawn } from "node:child_process"
import { join } from "node:path"
import { createInterface } from "node:readline"

const start = function () {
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
		if (!closing && (!ready || code !== 0)) fail()
		else app.quit()
	})
	app.on("before-quit", (event) => {
		if (!host.pid || host.exitCode !== null || host.signalCode !== null) return
		event.preventDefault()
		closing = true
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
		const window = new BrowserWindow({
			width: 1280, height: 850, autoHideMenuBar: true,
			icon: join(root, "public/icon-512.png"),
			webPreferences: { session: partition, sandbox: true, contextIsolation: true, nodeIntegration: false },
		})
		window.webContents.on("will-navigate", (event) => event.preventDefault())
		window.webContents.setWindowOpenHandler(({ url }) =>
			url === new URL("/notices.txt", address).href ? { action: "allow" } : { action: "deny" },
		)
		window.on("closed", () => app.quit())
		void window.loadURL(address).catch(fail)
	})
}

void app.whenReady().then(start)
