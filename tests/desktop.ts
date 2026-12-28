// Run against the packaged application with a disposable workspace in CI.
import assert from "node:assert/strict"
import { execFileSync, spawn, spawnSync, type ChildProcess } from "node:child_process"
import { readFileSync } from "node:fs"
import { once } from "node:events"
import { setTimeout as delay } from "node:timers/promises"
import { chromium, _electron } from "playwright-core"
import { z } from "zod"
import manifest from "../package.json" with { type: "json" }

const [, , executable, ...args] = process.argv
assert(executable && process.env.D3_HOME)
const endpoint = "http://127.0.0.1:19369"
const host = "http://127.0.0.1:" + (process.env.D3_PORT ?? "4783")
const launch = function (...extra: string[]) {
	return spawn(executable, [...args, ...extra], { stdio: "inherit" })
}
const started = Date.now()
const progress = function (step: string) {
	console.log(`Desktop +${Date.now() - started}ms · ${step}`)
}
progress("Starting packaged application")
const linux = process.platform === "linux"
	? await _electron.launch({ executablePath: executable, args, chromiumSandbox: !args.includes("--no-sandbox") })
	: undefined
const running = linux?.process() ?? launch("--remote-debugging-port=19369")
const exited = once(running, "exit")
const timeout = setTimeout(() => {
	console.error("Desktop lifecycle timed out")
	process.exit(1)
}, 90000)
const stopOnFailure = function (child: ChildProcess) {
	process.once("exit", () => {
		if (!child.pid || child.exitCode !== null || child.signalCode !== null) return
		// The portable launcher owns Electron and its host on Windows.
		if (process.platform === "win32") {
			const result = spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"])
			if (result.status === 0) return
		}
		child.kill()
	})
}
stopOnFailure(running)

// Refused connections can take several seconds on Windows. Bound startup
// by elapsed time so a missing host does not exhaust the whole test.
const startup = AbortSignal.timeout(45_000)
while (!await fetch(host, { signal: startup }).then(r => r.ok, () => false)) {
	assert.equal(running.exitCode, null, "Desktop exited before starting the host")
	assert(!startup.aborted, "Packaged host did not answer within 45 seconds")
	await delay(500)
}
progress("Host ready, attaching to the workspace")
const getWindow = async function () {
	if (linux) return linux.firstWindow()
	// The host can answer before Electron has created its window. Wait for
	// the workspace renderer to load and remove the desktop login fragment.
	const targets = z.array(z.object({ type: z.string(), url: z.string() }))
	const workspace = host + "/"
	for (let attempt = 0; attempt < 60; attempt++) {
		const response = await fetch(endpoint + "/json/list").catch(() => undefined)
		if (response?.ok && targets.parse(await response.json()).some(t => t.type === "page" && t.url === workspace)) {
			const browser = await chromium.connectOverCDP(endpoint, { noDefaults: true })
			const page = browser.contexts().flatMap(context => context.pages()).find(p => p.url() === workspace)
			assert(page, "Workspace disappeared while attaching to Electron")
			return page
		}
		await delay(250)
	}
	assert.fail("Electron did not load the workspace before the desktop check")
}
const page = await getWindow()
assert(page)
progress("Workspace attached at " + await page.evaluate(() => innerWidth + "×" + innerHeight))
const prompt = page.getByPlaceholder("Ask a question or describe a tool…")
await prompt.fill("Unsent draft")
const agent = await page.evaluate(() => navigator.userAgent)
assert(agent.split(" ").includes(`${manifest.name}/${manifest.version}`), agent)
const windowsTarget = `
	Get-CimInstance Win32_Process -Filter "ParentProcessId = ${running.pid} AND Name = 'D3.exe'" |
	ForEach-Object { Get-Process -Id $_.ProcessId } |
	Where-Object MainWindowTitle -Like '*Workspace*'
`
progress("Checking desktop metadata and closing to tray")
if (linux) {
	await linux.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.close())
} else {
	execFileSync("pwsh", ["-NoProfile", "-Command", `
		$window = ${windowsTarget.trim()}
		$ErrorActionPreference = "Stop"
		./tests/windows.ps1 -Launcher (Get-Process -Id ${running.pid}).Path -Application $window.Path
		if (!$window.CloseMainWindow()) { exit 1 }
	`])
}
const expectVisible = async function (expected: boolean) {
	for (let attempt = 0; attempt < 20; attempt++) {
		const visible = linux
			? await linux.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.isVisible())
			: execFileSync("pwsh", ["-NoProfile", "-Command",
				`[bool](${windowsTarget})`,
			]).toString().trim() === "True"
		if (visible === expected) return
		await delay(200)
	}
	assert.fail("Expected window visibility " + expected)
}
await expectVisible(false)
progress("Checking the background host")
const bundle = await fetch(host + "/main.js")
assert(bundle.ok)
if (linux) assert(Buffer.from(await bundle.arrayBuffer()).equals(readFileSync("dist/public/main.js")))
const connected = await page.evaluate(async () => {
	const response = await fetch("/workspace", {
		method: "POST",
		headers: { Authorization: "Bearer " + localStorage.getItem("desktop"), "Content-Type": "application/json" },
		body: "{}",
	})
	return response.ok
})
assert(connected)
progress("Launching a second instance")
const second = launch()
stopOnFailure(second)
assert.equal((await once(second, "exit"))[0], 0)
progress("Second instance exited, checking the restored window")
await expectVisible(true)
assert.equal(await prompt.inputValue(), "Unsent draft")

const showSidebar = async function () {
	if (await page.locator("aside").isVisible()) return
	const menu = page.locator("header").getByRole("button", { name: "D3", exact: true })
	await menu.scrollIntoViewIfNeeded()
	await menu.click()
}

// The next keystrokes after a shortcut must not go to the main task, which
// could have a remembered model grant. No model is required for this check.
progress("Checking side chat focus")
// Start a conversation with a deliberately absent local model. Discovery
// rejects the name before inference, even on a machine with Ollama running.
const opened: unknown = await page.evaluate(async () => {
	const response = await fetch("/action", {
		method: "POST",
		headers: { Authorization: "Bearer " + localStorage.getItem("desktop"), "Content-Type": "application/json" },
		body: JSON.stringify({
			op: "run", prompt: "Focus check",
			request: { via: "ollama", model: crypto.randomUUID(), permission: "once" },
		}),
	})
	return response.json()
})
z.object({ open: z.uuid() }).parse(opened)
// Use the restored window's normal refresh and wait for the composer to
// recognize the command before exercising the keyboard shortcut.
await showSidebar()
await page.locator("aside").getByTitle("Focus check", { exact: true }).click()
const mainDraft = page.getByPlaceholder("Continue this conversation…")
await mainDraft.fill("/side")
await page.locator(".composer").getByRole("button", { name: "Side chat", disabled: false }).waitFor()
await mainDraft.press("Control+Enter")
const sideDraft = page.getByPlaceholder("Ask a side question…")
await sideDraft.waitFor()
await page.keyboard.type("Private question")
assert.equal(await sideDraft.inputValue(), "Private question")
assert.equal(await mainDraft.inputValue(), "")
await page.getByTitle("Close side chat").click()

const settings = page.getByRole("button", { name: "Settings" })
progress("Creating a second workspace")
await showSidebar()
await settings.click()
assert(await page.getByRole("button", { name: "Create 5-minute invitation" }).isDisabled())
// Navigation restrictions must allow a workspace switch in the trusted
// shell. The new workspace must not inherit the previous conversation.
await page.getByPlaceholder("Workspace name").fill("Second workspace")
await page.getByRole("button", { name: "Create workspace" }).click()
await prompt.waitFor()
assert.equal(await prompt.inputValue(), "")
await showSidebar()
const switcher = page.locator("aside select")
assert.equal(await switcher.locator("option:checked").innerText(), "Second workspace")
progress("Switching back to the original workspace")
// Selecting the option changes the old DOM before the new workspace loads.
await Promise.all([
	page.waitForEvent("framenavigated", frame => frame === page.mainFrame()),
	switcher.selectOption({ index: 0 }),
])
await page.locator("aside select option:checked").filter({ hasText: "My workspace" }).waitFor({ state: "attached" })
await showSidebar()
await settings.click()
progress("Cancelling quit")
const quit = page.getByRole("button", { name: "Quit D3" })
await Promise.all([page.waitForEvent("dialog").then(dialog => dialog.dismiss()), quit.click()])
assert((await fetch(host)).ok)
progress("Confirming quit")
await Promise.all([page.waitForEvent("dialog").then(dialog => dialog.accept()), quit.click()])
progress("Waiting for the launcher and host to exit")
assert.equal((await exited)[0], 0)
await assert.rejects(fetch(host))
clearTimeout(timeout)
progress("Shutdown verified")
