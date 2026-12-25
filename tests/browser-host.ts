// Disposable desktop with one approved owner browser. Use a separate home
// for each host so provider configuration and user workspaces stay untouched.
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { chromium } from "playwright-core"
import { resultSchema, workspaceSchema, type Action, type State } from "../src/shared"
import { digest, storage } from "../src/storage"

export const launchChromium = function () {
	return chromium.launch({ executablePath: process.env.D3_CHROMIUM })
}

export const browserHost = function (port: number, seed?: (state: State) => void) {
	const origin = "http://127.0.0.1:" + port
	const home = mkdtempSync(join(tmpdir(), "d3-browser-"))
	const token = crypto.randomUUID()
	const db = storage(home)
	try {
		db.state.devices.push({
			id: crypto.randomUUID(),
			name: "Owner browser",
			state: "active",
			expires: Date.now() + 600_000,
			hash: digest(token),
			code: "",
		})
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
		token,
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
