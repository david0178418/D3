// bun run build && bun tests/offline-reconciliation.ts
import assert from "node:assert/strict"
import { z } from "zod"
import type { DataResource, State } from "../src/shared"
import { storage } from "../src/storage"
import { records } from "../src/bindings"
import { browserHost, launchChromium, phoneMenu } from "./browser-host"

const id = crypto.randomUUID()
const data = crypto.randomUUID()
const row = crypto.randomUUID()
const desktop = browserHost(Number(process.env.D3_REVIEW_PORT ?? 52117), (state) => {
	const common = { title: "Groceries", life: { pinned: false }, updated: Date.now() }
	state.items.push(
		{
			...common,
			kind: "data",
			id: data,
			receipts: [],
			fields: [
				{ name: "label", type: "string" },
				{ name: "done", type: "boolean" },
			],
			history: [{ rows: [{ id: row, version: 1, values: { label: "Milk", done: false } }] }],
		},
		{
			...common,
			kind: "application",
			id,
			data,
			bindings: [],
			disconnected: [],
			history: [
				{
					html: "<button>Rename</button><button>Add</button><button>Remove</button><button>Uncheck</button>",
					css: "",
					js: `
				const [rename, add, remove, uncheck] = document.querySelectorAll("button")
				rename.onclick = () => {
					const r = d3.read("self")[0]
					return d3.update("self", r.id, r.version, {label:"Oat", done:true})
				}
				remove.onclick = () => {
					const r = d3.read("self")[0]
					return d3.remove("self", r.id, r.version)
				}
				uncheck.onclick = () => {
					const r = d3.read("self")[0]
					return d3.update("self", r.id, r.version, {done:false})
				}
				add.onclick = () => d3.insert("self", {name:"Butter", done:false})
			`,
				},
			],
		},
	)
})
const browser = await launchChromium()
try {
	await desktop.start()
	const context = await browser.newContext({ viewport: { width: 390, height: 820 } })
	context.setDefaultTimeout(9000)
	const page = await context.newPage()
	await page.addInitScript(function (id) {
		if (window === parent) {
			localStorage.setItem("d3-phase", "3")
			sessionStorage.setItem("item", id)
		}
	}, id)
	await page.goto(desktop.origin + "/#desktop=" + desktop.token)
	const frame = page.frameLocator("iframe").first()
	await frame.getByText("Rename").waitFor()
	await page.evaluate(() => navigator.serviceWorker.ready.then(() => true))
	const queue = async function (button: string) {
		await context.setOffline(true)
		await page.reload()
		await page.getByText("Retry connection").waitFor()
		await frame.getByText(button).click()
		await page.getByText(/1 pending on this device/).waitFor()
	}
	const reconnect = async function () {
		await context.setOffline(false)
		await page.evaluate(() => window.dispatchEvent(new Event("online")))
	}
	const changeDesktop = async function (change: (source: DataResource, state: State) => void) {
		await desktop.stop()
		const db = storage(desktop.home)
		try {
			const source = db.state.items.find((i) => i.id === data)
			assert(source?.kind === "data")
			change(source, db.state)
			db.save(db.state)
		} finally {
			db.close()
		}
		await desktop.start()
		await reconnect()
	}
	// Keeping the contested label must still deliver the independent checkbox.
	await queue("Rename")
	await changeDesktop((source) => {
		source.history.push({ rows: [{ id: row, version: 2, values: { label: "Soy", done: false } }] })
	})
	// The desktop may still hold data hidden by later queued edits. Neither
	// sharing path should issue a grant against the unconfirmed preview.
	await page.getByText("Keep latest for label").waitFor()
	await phoneMenu(page)
	await page.getByRole("button", { name: "Share", exact: true }).click()
	const modal = page.locator(".modal")
	await modal.getByText("Let someone view my app").click()
	await modal.getByPlaceholder("Private name").fill("Guest")
	await modal.getByText(/Review Groceries/).waitFor()
	assert(await modal.getByRole("button", { name: "Create invitation" }).isDisabled())
	await modal.getByText("Sharing options", { exact: true }).click()
	await modal.getByText("Advanced options").click()
	await modal.getByText("Reusable link", { exact: true }).click()
	await modal.getByText(/Finish syncing edits before sharing/).waitFor()
	assert.equal(await modal.getByRole("button", { name: "Create link and code" }).count(), 0)
	await modal.locator("button").first().click()
	await page.getByTitle("Close D3").click()
	await page.getByText("Keep latest for label").click()
	await page.getByText("Retry connection").waitFor({ state: "hidden" })
	const merged = (await desktop.workspace()).items.find((i) => i.id === data)
	assert(merged?.kind === "data")
	assert.deepEqual(records(merged), [{ id: row, version: 3, values: { label: "Soy", done: true } }])

	await queue("Rename")
	await changeDesktop((source) => {
		source.fields = [
			{ name: "name", type: "string" },
			{ name: "done", type: "boolean" },
		]
		source.history = [{ rows: [{ id: row, version: 4, values: { name: "Milk", done: false } }] }]
	})
	await page.getByText(/Fields changed. Current fields/).waitFor()
	await page.reload()
	await page.getByText("Correct fields").click()
	await page.locator('input[name="apply-name"]').check()
	await page.locator('textarea[name="name"]').fill("Oat")
	await page.getByText("Apply selected fields to v4").click()
	await page.getByText("Retry connection").waitFor({ state: "hidden" })
	const current = async function () {
		const source = (await desktop.workspace()).items.find((i) => i.id === data)
		assert(source?.kind === "data")
		return records(source).map((r) => r.values)
	}
	assert.deepEqual(await current(), [{ name: "Oat", done: true }])

	await queue("Add")
	await page.evaluate(() => {
		const key = Object.keys(localStorage).find((k) => k.endsWith("/d3-last-checkpoint"))
		if (!key) throw Error("Missing workspace checkpoint")
		localStorage.setItem(key, crypto.randomUUID())
	})
	await reconnect()
	await page.getByText(/Desktop history is missing/).waitFor()
	await page.reload()
	await page.getByText(/previous delivery may have succeeded/).waitFor()
	assert.equal(await page.getByText("Retry original delivery").count(), 0)
	await page.getByText("Discard change").click()
	await page.getByText("Retry connection").waitFor({ state: "hidden" })
	assert.deepEqual(await current(), [{ name: "Oat", done: true }])

	await queue("Remove")
	await changeDesktop((source) => {
		source.history.push({ rows: [{ id: row, version: 6, values: { name: "Soy", done: true } }] })
	})
	await page.getByText("Delete reviewed record v6").waitFor()
	await page.getByText("Keep latest").click()
	await page.getByText("Retry connection").waitFor({ state: "hidden" })
	assert.deepEqual(await current(), [{ name: "Soy", done: true }])
	await queue("Uncheck")
	await changeDesktop((source) => source.history.push({ rows: [], removed: row }))
	await page.getByText(/Desktop · Record unavailable/).waitFor()
	assert.equal(await page.getByText("Correct fields").count(), 0)
	await page.getByText("Discard change").click()
	await page.getByText("Retry connection").waitFor({ state: "hidden" })
	assert.deepEqual(await current(), [])

	// A replacement replica can lag either at the initial read or after
	// switching routes for the write. Both pauses must survive restart
	// without turning delivery into a permanent recovery decision.
	await queue("Add")
	const checkpoint = () =>
		page.evaluate(() => {
			const key = Object.keys(localStorage).find((k) => k.endsWith("/d3-last-checkpoint"))
			return key && localStorage.getItem(key)
		})
	const before = await checkpoint()
	assert(before)
	const replacement = crypto.randomUUID()
	let lag: "read" | "delivery" | "caughtUp" = "read"
	await context.route("**/workspace", async (route) => {
		if (lag === "caughtUp") return route.continue()
		const response = await route.fetch()
		const live = z.looseObject({}).parse(await response.json())
		await route.fulfill({
			response,
			json: { ...live, replicationPending: lag === "read", checkpoint: replacement },
		})
	})
	await context.route("**/owner-write", async (route) => {
		if (lag === "caughtUp") return route.continue()
		await route.fulfill({ status: 409, json: { historyMissing: true, error: "Missing base" } })
	})
	const reconnecting = page.waitForRequest((request) => request.url().endsWith("/workspace"))
	await reconnect()
	await page.getByText(/desktop is catching up/).waitFor()
	const check = z.object({ knownCheckpoint: z.uuid(), pendingCheckpoints: z.array(z.uuid()) })
	assert.deepEqual(check.parse((await reconnecting).postDataJSON()), {
		knownCheckpoint: before,
		pendingCheckpoints: [before],
	})
	assert.equal(await checkpoint(), before)
	assert.deepEqual(await current(), [])
	lag = "delivery"
	await page.reload()
	await page.getByText(/desktop is catching up/).waitFor()
	assert.equal(await checkpoint(), before)
	await page.getByText(/1 pending on this device/).waitFor()
	assert.equal(await page.getByText("Discard change").count(), 0)
	lag = "caughtUp"
	await page.getByText("Retry connection").waitFor({ state: "hidden" })
	assert.deepEqual(await current(), [{ name: "Butter", done: false }])
	await context.unroute("**/owner-write")
	await context.unroute("**/workspace")
	await queue("Remove")
	await reconnect()
	await page.getByText("Retry connection").waitFor({ state: "hidden" })
	assert.deepEqual(await current(), [])

	await queue("Add")
	await changeDesktop((source, state) => {
		const app = state.items.find((i) => i.id === id)
		assert(app?.kind === "application")
		app.data = crypto.randomUUID()
		state.items.push({ ...source, id: app.data })
	})
	await page.getByText(/will not move to another item/).waitFor()
	assert.equal(await page.getByText("Retry original delivery").count(), 0)
	for (const source of (await desktop.workspace()).items)
		if (source.kind === "data") assert.deepEqual(records(source), [])
} finally {
	await browser.close()
	await desktop.dispose()
}
