// bun run build && bun tests/offline-recovery.ts
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { z } from "zod"
import { type Page } from "playwright-core"
import { browserHost, launchChromium, phoneDestination } from "./browser-host"
import { saveFiles } from "../src/attachments"
import { records, resourceSource } from "../src/bindings"
import { starterTemplates } from "../src/template-starters"
import { adoptDesign } from "../src/template-domain"

const browser = await launchChromium()
const settings = async function (page: Page) {
	await phoneDestination(page, "Settings")
	await page.getByText("Download private recovery file").waitFor()
}
const image =
	"data:image/png;base64," +
	readFileSync(new URL("../public/icon-192.png", import.meta.url)).toString("base64")
const host = browserHost(Number(process.env.D3_RECOVERY_PORT ?? 52063), (state) => {
	const now = Date.now()
	const starter = starterTemplates.find((t) => t.design.title === "To-do List")
	assert(starter)
	const list = adoptDesign(state, starter.design, [
		{ id: crypto.randomUUID(), version: 1, values: { task: "Milk", done: false } },
	], now, crypto.randomUUID())
	const [saved] = saveFiles(state, [{ name: "Photo.png", url: image }], now)
	assert(saved)
	const id = crypto.randomUUID()
	state.items.push({
		id, kind: "task", title: "Groceries", life: { pinned: false }, updated: now, status: "finished",
		messages: [{ role: "you", text: "Groceries", attachments: [saved.data] },
			{ role: "assistant", text: "Created", resource: list }],
		apps: [list, saved.app], activity: [],
	})
})
try {
	await host.start()
	const w = await host.workspace()
	const list = w.items.find((i) => i.kind === "application" && i.title === "To-do List")
	assert(list?.kind === "application" && w.deviceId && w.workspaceId && w.checkpoint)
	const { workspaceId, checkpoint, revision, items, detailed, presets, policy } = w
	const restore = { workspaceId, checkpoint, revision, items, detailed, presets, policy, settings: false }
	await assert.rejects(
		host.call("/restore-owner", { ...restore, workspaceId: crypto.randomUUID() }),
		/original workspace/,
	)
	await assert.rejects(host.call("/restore-owner", { ...restore, revision: "stale" }), /Workspace changed/)
	assert.equal((await host.workspace()).revision, revision)
	const ctx = await browser.newContext({ viewport: { width: 390, height: 820 } })
	const page = await ctx.newPage()
	page.setDefaultTimeout(8000)
	await page.goto(host.origin)
	await page.evaluate(
		({ id, token }) => {
			localStorage.setItem("d3-phase", "3")
			localStorage.setItem("desktop", token)
			sessionStorage.setItem("item", id)
		},
		{ id: list.id, token: host.token },
	)
	// Recovery covers only the downloaded graph. Open and pin the
	// conversation and its resources, including the original attachment.
	for (const item of items.filter((item) => item.kind === "task")) {
		await page.evaluate((id) => sessionStorage.setItem("item", id), item.id)
		await page.reload()
		await page.getByText("Pin for offline use", { exact: true }).click()
		await page.getByText("Remove offline pin", { exact: true }).waitFor()
	}
	await page.evaluate((id) => sessionStorage.setItem("item", id), list.id)
	await page.reload()
	const frame = page.frameLocator("iframe").first()
	await frame.getByText("Milk", { exact: true }).waitFor()
	await page.evaluate(async () => {
		await navigator.serviceWorker.ready
	})
	await ctx.route("**/workspace", (route) => route.fulfill({ contentType: "application/json", body: "{" }))
	await page.reload()
	await page
		.getByText(/Incomplete workspace download/)
		.first()
		.waitFor()
	await frame.getByText("Milk", { exact: true }).waitFor()
	await ctx.unroute("**/workspace")
	await ctx.setOffline(true)
	await page.reload()
	// Maintain pressure through multiple failed writes and then allow the
	// exact retained draft to commit. Do not clear the last good snapshot.
	await page.evaluate(() => {
		const original = IDBObjectStore.prototype.put
		let fails = 2
		IDBObjectStore.prototype.put = function (...args) {
			if (this.name === "outbox" && fails-- > 0) {
				if (!fails) IDBObjectStore.prototype.put = original
				throw new DOMException("Storage full", "QuotaExceededError")
			}
			return original.apply(this, args)
		}
	})
	await page.locator("iframe").first().scrollIntoViewIfNeeded()
	const draft = frame.getByPlaceholder("New task")
	await draft.fill("Jam")
	for (let attempt = 0; attempt < 2; attempt++) {
		await frame.getByText("Add", { exact: true }).click()
		await frame.getByText("Storage full", { exact: true }).waitFor()
		assert.equal(await draft.inputValue(), "Jam")
	}
	await frame.getByText("Add", { exact: true }).click()
	await page.getByText(/1 pending on this device/).waitFor()
	await settings(page)
	const download = page.waitForEvent("download")
	await page.getByText("Download private recovery file").click()
	const file = await (await download).path()
	const raw = readFileSync(file, "utf8")
	assert(!raw.includes(host.token))
	const envelope = z.object({ payload: z.string(), checksum: z.string() }).parse(JSON.parse(raw))
	// Recreate the previous on-disk layout, interrupt an upgrade and verify
	// the next launch still has the original operation and the attachments.
	const dbName = "d3-owner-3"
	await page.evaluate(
		async ({ dbName, payload }) => {
			const pointer = Object.keys(localStorage).find((k) => k.endsWith("/d3-owner-key"))
			const key = pointer && localStorage.getItem(pointer)
			if (!key) throw Error("No owner session")
			const request = indexedDB.deleteDatabase(dbName)
			await new Promise<void>((resolve, reject) => {
				request.onsuccess = () => resolve()
				request.onerror = () => reject(request.error)
			})
			await new Promise<void>((resolve, reject) => {
				const req = indexedDB.open(dbName, 1)
				req.onupgradeneeded = () => req.result.createObjectStore("copies").put(JSON.parse(payload), key)
				req.onsuccess = () => {
					req.result.close()
					resolve()
				}
				req.onerror = () => reject(req.error)
			})
			await new Promise<void>((resolve, reject) => {
				const req = indexedDB.open(dbName, 2)
				req.onupgradeneeded = () => req.transaction?.abort()
				req.onerror = () => resolve()
				req.onsuccess = () => reject(Error("Expected interrupted upgrade"))
			})
		},
		{ dbName, payload: envelope.payload },
	)
	await page.evaluate((id) => sessionStorage.setItem("item", id), list.id)
	await page.reload()
	await frame.getByText("Jam").waitFor()
	// Commit the insert but interrupt the subsequent snapshot download.
	let saved = false
	await ctx.route("**/owner-write", async (route) => {
		const response = await route.fetch()
		assert(response.ok())
		saved = true
		await route.fulfill({ response })
	})
	await ctx.route("**/workspace", async (route) => {
		if (saved) await route.abort()
		else await route.continue()
	})
	await ctx.setOffline(false)
	const [interrupted] = await Promise.all([
		page.waitForEvent("requestfailed", { predicate: (r) => saved && r.url().endsWith("/workspace") }),
		page.getByText("Retry connection").click(),
	])
	// A replacement replica may have seen the input checkpoint alone.
	// It cannot retire the insert or accept dependent edits until caught up.
	const committed = (await host.workspace()).checkpoint
	assert(committed && committed !== checkpoint)
	const required = z.object({ knownCheckpoint: z.uuid() }).parse(interrupted.postDataJSON())
	assert.equal(required.knownCheckpoint, committed)
	await ctx.close()
	await host.stop()
	await host.start()
	const desktop = await browser.newPage({ viewport: { width: 390, height: 820 } })
	desktop.setDefaultTimeout(8000)
	await desktop.goto(host.desktopUrl)
	await settings(desktop)
	const input = desktop.locator('input[accept=".json"]')
	await input.setInputFiles({
		name: "broken.json",
		mimeType: "application/json",
		buffer: Buffer.from(raw.replace("Jam", "Ham")),
	})
	await desktop.getByText(/Invalid, incomplete/).waitFor()
	// Corrupt the inline image itself and recompute the transport checksum.
	const payload = envelope.payload.replaceAll(image, "data:image/png;base64,AAAA")
	const checksum = new Bun.CryptoHasher("sha256").update(payload).digest("hex")
	await input.setInputFiles({
		name: "bad-image.json",
		mimeType: "application/json",
		buffer: Buffer.from(JSON.stringify({ payload, checksum })),
	})
	await desktop.locator('input[accept=".json"]:enabled').waitFor()
	assert.equal(await desktop.getByText("Recover confirmed copies").count(), 0)
	await desktop.locator('input[accept=".json"]:enabled').waitFor()
	await input.setInputFiles({ name: "D3.json", mimeType: "application/json", buffer: Buffer.from(raw) })
	const receipt = desktop.waitForResponse((response) => response.url().endsWith("/owner-write"))
	await desktop.getByText("Restore 1 pending edits").click()
	assert((await receipt).ok())
	await desktop.getByText("Restore 1 pending edits").waitFor({ state: "hidden" })
	await desktop.getByText(/pending on this device/).waitFor({ state: "hidden" })
	await desktop.getByText("Synced with desktop").waitFor({ state: "attached" })
	const current = resourceSource((await host.workspace()).items, list.id)
	assert.equal(records(current).filter((r) => r.values.task === "Jam").length, 1)
	await desktop.locator('input[accept=".json"]:enabled').waitFor()
	await input.setInputFiles({ name: "D3.json", mimeType: "application/json", buffer: Buffer.from(raw) })

	await desktop.getByText("Recover confirmed copies").click()
	await desktop.getByText("Recovered " + items.length + " items", { exact: false }).waitFor()
	const after = await host.workspace()
	assert.equal(after.items.length, items.length * 2)
	const restored = after.items.filter((i) => !w.items.some((original) => original.id === i.id))
	const task = restored.find((i) => i.kind === "task")
	assert(task?.kind === "task")
	const attachment = restored.find((i) => i.id === task.messages[0]?.attachments?.[0])
	assert(attachment?.kind === "data")
	assert.equal(records(attachment)[0]?.file?.url, image)
	assert(restored.some((i) => i.kind === "application" && i.data === attachment.id && task.apps?.includes(i.id)))
	assert(restored.some((i) => i.kind === "application" && task.messages.some((m) => m.resource === i.id)))
	await desktop.locator('input[accept=".json"]:enabled').waitFor()
	await input.setInputFiles({ name: "D3.json", mimeType: "application/json", buffer: Buffer.from(raw) })

	await desktop.getByText("Recover confirmed copies").click()
	await desktop.getByText(/already recovered/).waitFor()
	assert.equal((await host.workspace()).items.length, items.length * 2)
	console.log(
		"Interrupted migration, cold launch, lost acknowledgement snapshot, backup retry and isolated graph recovery passed.",
	)
} finally {
	await browser.close()
	await host.dispose()
}
