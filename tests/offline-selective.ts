// bun run build && bun tests/offline-selective.ts
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { z } from "zod"
import { browserHost, launchChromium, phoneMenu, phoneDestination } from "./browser-host"
import { saveFiles } from "../src/attachments"
import { records, resourceSource } from "../src/bindings"
import { workspaceSchema } from "../src/shared"

const groceries = crypto.randomUUID()
const data = crypto.randomUUID()
const image =
	"data:image/png;base64," +
	readFileSync(new URL("../public/icon-192.png", import.meta.url)).toString("base64")
const host = browserHost(Number(process.env.D3_SELECTIVE_PORT ?? 52121), (state) => {
	const base = { updated: Date.now(), life: { pinned: false } }
	saveFiles(state, [{ name: "Photo.png", url: image }], base.updated)
	state.items.push(
		{
			...base,
			id: data,
			title: "Groceries",
			kind: "data",
			receipts: [],
			fields: [{ name: "name", type: "string" }],
			history: [{ rows: [{ id: crypto.randomUUID(), version: 1, values: { name: "Milk" } }] }],
		},
		{
			...base,
			id: groceries,
			title: "Groceries",
			kind: "application",
			data,
			disconnected: [],
			bindings: [],
			history: [
				{
					html: "<button>Add</button><p></p>",
					css: "",
					js: `d3.subscribe("self", rows => document.querySelector("p").textContent = rows.map(r => r.values.name).join(" "))
				document.querySelector("button").onclick = () => d3.insert("self", {name:"Jam"})`,
				},
			],
		},
		{
			...base,
			id: crypto.randomUUID(),
			title: "Unused",
			kind: "application",
			disconnected: [],
			bindings: [],
			history: [{ js: "/* remote program */", html: "", css: "" }],
		},
	)
	for (let i = 0; i < 60; i++)
		state.items.push({
			...base,
			id: crypto.randomUUID(),
			title: "Document " + i,
			kind: "application",
			bindings: [], disconnected: [],
			history: Array.from({ length: 10 }, (_, n) => ({
				css: "", js: "void 0",
				html: "remote body " + i + "/" + n + "x".repeat(8000),
			})),
		})
})

const browser = await launchChromium()
try {
	await host.start()
	const full = JSON.stringify(await host.workspace())
	const context = await browser.newContext({ viewport: { width: 390, height: 820 } })
	context.setDefaultTimeout(12_000)
	const page = await context.newPage()
	const open = async function (title: string) {
		await phoneDestination(page, "Apps")
		await page.locator(".app-index .library-entry").getByText(title, { exact: true }).click()
		await page.getByRole("heading", { name: title, exact: true, level: 1 }).waitFor()
	}
	const local = async function () {
		const saved = await page.evaluate(async () => {
			const pointer = Object.keys(localStorage).find((k) => k.endsWith("/d3-owner-key"))
			const key = pointer && localStorage.getItem(pointer)
			if (!key) throw Error("Owner copy missing")
			return new Promise<unknown>((resolve, reject) => {
				const request = indexedDB.open("d3-owner-3")
				request.onsuccess = () => {
					const db = request.result
					const tx = db.transaction(["copies", "outbox"])
					const read = tx.objectStore("copies").get(key)
					const pending = tx.objectStore("outbox").get(key)
					tx.oncomplete = () => resolve([read.result, pending.result])
					tx.onabort = () => reject(tx.error)
					db.close()
				}
				request.onerror = () => reject(request.error)
			})
		})
		const [{ confirmed }] = z
			.tuple([z.object({ confirmed: workspaceSchema }), z.array(z.unknown())])
			.parse(saved)
		return { confirmed, payload: JSON.stringify(saved) }
	}

	const first = page.waitForResponse((r) => r.url().endsWith("/workspace") && r.status() === 200)
	await page.goto(host.origin + "/#desktop=" + host.token)
	const wire = await (await first).text()
	await page.getByText("Synced with desktop").waitFor({ state: "attached" })
	await page.evaluate(() => navigator.serviceWorker.ready.then(() => true))
	const { payload: stored } = await local()
	for (const payload of [wire, stored]) {
		assert(payload.includes("Document 59"))
		assert(
			!payload.includes("remote body") && !payload.includes("remote program") && !payload.includes(image),
		)
		assert(!payload.includes("Milk"))
		assert(Buffer.byteLength(payload) < Buffer.byteLength(full) / 10)
	}
	console.log("JSON bytes", {
		full: Buffer.byteLength(full),
		initial: Buffer.byteLength(wire),
		stored: Buffer.byteLength(stored),
	})

	await open("Groceries")
	await phoneMenu(page)
	await page.getByText("Pin for offline use", { exact: true }).click()
	await page.getByText("Remove offline pin", { exact: true }).waitFor()
	for (const title of ["Document 0", "Document 1"]) {
		await open(title)
		await phoneMenu(page)
		await page.getByText("Set as Home", { exact: true }).click()
		await page.getByText("Home is always saved here.").waitFor()
	}
	const clear = async function () {
		await phoneDestination(page, "Settings")
		const button = page.getByRole("button", { name: "Clear recently opened items" })
		await button.click()
		await page
			.locator(".row")
			.filter({ hasText: "Recently opened" })
			.getByText("0 B", { exact: true })
			.waitFor()
	}
	await clear()
	const titles = async function () {
		return (await local()).confirmed.items.map((item) => item.title).sort()
	}
	assert.deepEqual(await titles(), ["Document 1", "Groceries", "Groceries"])
	await open("Document 2")
	await open("Document 3")
	await page.evaluate(() => {
		const put = IDBObjectStore.prototype.put
		IDBObjectStore.prototype.put = function (...args) {
			if (this.name === "copies") {
				IDBObjectStore.prototype.put = put
				throw new DOMException("Storage full", "QuotaExceededError")
			}
			return put.apply(this, args)
		}
	})
	await open("Document 4")
	assert.deepEqual(await titles(), ["Document 1", "Document 3", "Document 4", "Groceries", "Groceries"])
	await context.setOffline(true)
	await page.reload()
	await page.getByText("Retry connection").waitFor()
	await open("Groceries")
	const frame = page.frameLocator("iframe").first()
	await frame.getByText("Milk", { exact: true }).waitFor()
	await frame.getByText("Add", { exact: true }).click()
	await page.getByText(/1 pending on this device/).waitFor()
	await phoneMenu(page)
	await page.getByText("Remove offline pin", { exact: true }).click()
	await page.getByText("Pin for offline use", { exact: true }).waitFor()
	await clear()
	assert.deepEqual(await titles(), ["Document 1", "Groceries", "Groceries"])
	await page.reload()
	await open("Groceries")
	await frame.getByText("Milk Jam").waitFor()
	// A template used without a desktop must preserve its app and dataset
	// identities through a cold start so the queued insert reaches that app.
	await phoneDestination(page, "Apps")
	await page.getByRole("button", { name: "New app", exact: true }).click()
	await page.getByRole("button", { name: /^Browse templates/ }).click()
	await page.getByRole("button", { name: /^To-do List/ }).click()
	await page.getByRole("button", { name: "Use this app" }).click()
	await page.getByRole("heading", { name: "To-do List", exact: true, level: 1 }).waitFor()
	await frame.getByPlaceholder("New task").fill("Collect parcel")
	await frame.getByText("Add", { exact: true }).click()
	await page.getByText(/3 pending on this device/).waitFor()
	await page.reload()
	await open("To-do List")
	await frame.getByText("Collect parcel", { exact: true }).waitFor()
	await context.setOffline(false)
	await page.evaluate(() => window.dispatchEvent(new Event("online")))
	await page.getByText("Retry connection").waitFor({ state: "hidden" })
	const saved = (await host.workspace()).items.find((item) => item.id === data)
	assert(saved?.kind === "data")
	assert.deepEqual(
		records(saved).map((row) => row.values.name),
		["Milk", "Jam"],
	)
	const { items } = await host.workspace()
	const created = items.filter((item) => item.kind === "application" && item.title === "To-do List")
	assert.equal(created.length, 1)
	const [list] = created
	assert(list)
	assert.deepEqual(records(resourceSource(items, list.id)).map((row) => row.values.task), ["Collect parcel"])
	console.log(
		"Selective downloads, Home, pins, eviction, offline template creation, edits, restart and reconnect passed.",
	)
	await context.close()
} finally {
	await browser.close()
	await host.dispose()
}
