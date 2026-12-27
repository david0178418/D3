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

for (let attempt = 0; attempt < 90; attempt++) {
	if (await fetch(host).then(r => r.ok, () => false)) break
	await delay(500)
}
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
const prompt = page.getByPlaceholder("Ask a question or describe a tool…")
await prompt.fill("Unsent draft")
const agent = await page.evaluate(() => navigator.userAgent)
assert(agent.split(" ").includes(`${manifest.name}/${manifest.version}`), agent)
const windowsTarget = `
	Get-CimInstance Win32_Process -Filter "ParentProcessId = ${running.pid} AND Name = 'D3.exe'" |
	ForEach-Object { Get-Process -Id $_.ProcessId } |
	Where-Object MainWindowTitle -Like '*Workspace*'
`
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
const second = launch()
stopOnFailure(second)
assert.equal((await once(second, "exit"))[0], 0)
await expectVisible(true)
assert.equal(await prompt.inputValue(), "Unsent draft")

// The next keystrokes after a shortcut must not go to the main task, which
// could have a remembered model grant. No model is required for this check.
await page.getByRole("button", { name: /Chart a budget/ }).click()
await page.getByRole("button", { name: "Continue conversation" }).click()
const mainDraft = page.getByPlaceholder("Continue this conversation…")
await mainDraft.fill("/side")
await mainDraft.press("Control+Enter")
const sideDraft = page.getByPlaceholder("Ask a side question…")
await sideDraft.waitFor()
await page.keyboard.type("Private question")
assert.equal(await sideDraft.inputValue(), "Private question")
assert.equal(await mainDraft.inputValue(), "")
await page.getByTitle("Close side chat").click()

await page.getByRole("button", { name: "Settings" }).click()
assert(await page.getByRole("button", { name: "Create 5-minute invitation" }).isDisabled())
// Navigation restrictions must allow a workspace switch in the trusted
// shell. The new workspace must not inherit the previous conversation.
await page.getByPlaceholder("Workspace name").fill("Second workspace")
await page.getByRole("button", { name: "Create workspace" }).click()
const switcher = page.locator("aside select")
await switcher.waitFor()
assert.equal(await switcher.locator("option:checked").innerText(), "Second workspace")
await prompt.waitFor()
assert.equal(await prompt.inputValue(), "")
await switcher.selectOption({ index: 0 })
await page.locator("aside select option:checked").filter({ hasText: "My workspace" }).waitFor({ state: "attached" })
await page.getByRole("button", { name: "Settings" }).click()
const quit = page.getByRole("button", { name: "Quit D3" })
page.once("dialog", dialog => dialog.dismiss())
await quit.click()
assert((await fetch(host)).ok)
page.once("dialog", dialog => dialog.accept())
await quit.click()
assert.equal((await exited)[0], 0)
await assert.rejects(fetch(host))
clearTimeout(timeout)
