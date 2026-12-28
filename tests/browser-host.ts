// Disposable desktop with one approved owner browser. Use a separate home
// for each host so provider configuration and user workspaces stay untouched.
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { chromium } from "playwright-core"
import { resultSchema, workspaceSchema, type Action, type State } from "../src/shared"
import { storage } from "../src/storage"
import { z } from "zod"
import { wire } from "../src/compatibility"

export const launchChromium = function () {
	return chromium.launch({ executablePath: process.env.D3_CHROMIUM })
}

export const browserHost = function (port: number, seed?: (state: State) => void) {
	const origin = "http://127.0.0.1:" + port
	const home = mkdtempSync(join(tmpdir(), "d3-browser-"))
	let token = ""
	const db = storage(home)
	try {
		seed?.(db.state)
		db.save(db.state)
	} finally {
		db.close()
	}
	let child: Bun.Subprocess | undefined
	let key = ""
	const stop = async function () {
		if (!child) return
		key = ""
		if (child.exitCode === null) child.kill("SIGTERM")
		await child.exited
		child = undefined
	}
	const start = async function () {
		if (child) throw Error("Host already running")
		const proc = Bun.spawn([process.execPath, "src/server.ts"], {
			env: { ...process.env, HOME: home, D3_HOME: home, D3_PORT: String(port), D3_ORIGIN: origin },
			stdout: "pipe",
			stderr: "inherit",
		})
		child = proc
		const timer = setTimeout(() => proc.kill("SIGTERM"), 20_000)
		try {
			const reader = proc.stdout.getReader()
			let output = ""
			while (!key) {
				const { value, done } = await reader.read()
				if (done) throw Error("Host failed to start on " + origin)
				output += new TextDecoder().decode(value)
				const line = output
					.split("\n")
					.slice(0, -1)
					.find((s) => s.startsWith(origin + "/#desktop="))
				if (line) key = line.slice((origin + "/#desktop=").length).trim()
			}
			reader.releaseLock()
		} finally {
			clearTimeout(timer)
		}
		// Exercise the real one-time approval flow. Reuse the browser
		// credential across restarts just as the installed client does.
		if (token) return
		const { link } = resultSchema.parse(await call("/action", { op: "invite" }))
		if (!link) throw Error("Missing pairing link")
		const invitation = new URLSearchParams(new URL(link).hash.slice(1)).get("pair")
		const reply = await fetch(origin + "/pair", {
			method: "POST", headers: { Origin: origin, "Content-Type": "application/json", "X-D3-Protocol": wire },
			body: JSON.stringify({ invitation, name: "Owner browser" }),
		})
		const request = z.object({ token: z.string(), code: z.string() }).parse(await reply.json())
		const { devices } = workspaceSchema.parse(await call("/workspace", {}))
		const device = devices.find(d => d.state === "requested" && d.code === request.code)
		if (!device) throw Error("Missing device approval")
		await call("/action", { op: "device", id: device.id, approve: true })
		token = request.token
	}
	const call = async function (path: string, body: unknown): Promise<unknown> {
		if (!key) throw Error("Host stopped")
		const response = await fetch(origin + path, {
			method: "POST",
			headers: { Authorization: "Bearer " + key, Origin: origin, "Content-Type": "application/json" },
			body: JSON.stringify(body),
			signal: AbortSignal.timeout(10_000),
		})
		if (!response.ok) throw Error(path + " failed: " + response.status + " " + (await response.text()))
		return response.json()
	}
	return {
		home,
		origin,
		get token() { return token },
		start,
		stop,
		call,
		get desktopUrl() {
			return origin + "/#desktop=" + key
		},
		async action(action: Action) {
			return resultSchema.parse(await call("/action", action))
		},
		async workspace() {
			return workspaceSchema.parse(await call("/workspace", {}))
		},
		async dispose() {
			await stop()
			rmSync(home, { recursive: true, force: true })
		},
	}
}

export const phoneMenu = async function (page: import("playwright-core").Page) {
	await page.locator(".d3-button, header button").first().click()
}

export const phoneDestination = async function (page: import("playwright-core").Page, name: string) {
	if (!await page.locator(".context-panel").isVisible()) await phoneMenu(page)
	await page.locator(".context-panel:visible, aside:visible").getByText(name, { exact: true }).click()
}
