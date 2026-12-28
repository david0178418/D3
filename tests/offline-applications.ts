// bun run build && bun tests/offline-applications.ts
// Set D3_CHROMIUM to a current Chromium executable if Playwright's is absent.
import assert from "node:assert/strict"
import type { Page } from "playwright-core"
import { stage } from "../src/app-evolution"
import { records } from "../src/bindings"
import { invitationList, visitRequest, type GuestWrite } from "../src/guest-protocol"
import { writeRecord } from "../src/records"
import { storage } from "../src/storage"
import type { Application, DataResource, State } from "../src/shared"
import { browserHost, launchChromium, phoneMenu } from "./browser-host"

const program = function (input = "self") {
	return {
		html: '<input placeholder="Filter"><button>Add</button><button>Rename</button><button>Check</button><button>Remove</button><p></p>',
		css: "",
		js: `
			(function () {
				const source = "${input}"
				const filter = document.querySelector("input")
				const draw = () => {
					const rows = d3.read(source).filter(r => r.values.label.includes(filter.value))
					document.querySelector("p").textContent = rows.map(r => r.values.label + (r.values.done ? "✓" : "")).join(" ")
				}
				try { d3.subscribe(source, draw) } catch { document.body.textContent = "Unavailable input"; return }
				filter.oninput = draw
				const [add, rename, check, remove] = document.querySelectorAll("button")
				add.onclick = () => d3.insert(source, { label: "Butter", done: false })
				rename.onclick = () => {
					const row = d3.read(source)[0]
					return d3.update(source, row.id, row.version, { label: "Oat" })
				}
				check.onclick = () => {
					const row = d3.read(source).at(-1)
					return d3.update(source, row.id, row.version, { done: true })
				}
				remove.onclick = () => {
					const row = d3.read(source).at(-1)
					return d3.remove(source, row.id, row.version)
				}
			})()
		`,
	}
}

const seed = function (state: State, title: string) {
	const common = { title, life: { pinned: false }, updated: Date.now() }
	const data: DataResource = {
		...common,
		id: crypto.randomUUID(),
		kind: "data",
		receipts: [],
		fields: [
			{ name: "label", type: "string" },
			{ name: "done", type: "boolean" },
		],
		history: [{ rows: [{ id: crypto.randomUUID(), version: 1, values: { label: "Milk", done: false } }] }],
	}
	const app: Application = {
		...common,
		id: crypto.randomUUID(),
		kind: "application",
		data: data.id,
		bindings: [],
		disconnected: [],
		history: [program()],
	}
	state.items.push(data, app)
	return app
}

const port = Number(process.env.D3_APP_TEST_PORT ?? 52061)
const browser = await launchChromium()
const owner = browserHost(port, (state) => {
	seed(state, "Shared groceries")
	seed(state, "Guest groceries")
})
const desktop = browserHost(port + 1, (state) => {
	const child = seed(state, "Groceries")
	assert(child.data)
	const root = seed(state, "Shopping")
	root.history = [program("source1")]
	root.bindings = [
		{ id: child.data, name: "source1", access: "edit" },
		{ id: child.id, name: "source2", access: "view" },
	]
	state.items.push({ ...child, id: crypto.randomUUID(), title: "Personal", personalFor: child.id })
})
const application = async function (host: typeof desktop, title: string) {
	const item = (await host.workspace()).items.find((i) => i.kind === "application" && i.title === title)
	assert(item?.kind === "application")
	return item
}
const rows = async function (host: typeof desktop, app: Application) {
	const source = (await host.workspace()).items.find((i) => i.id === app.data)
	assert(source?.kind === "data")
	return records(source)
}
const frame = function (page: Page, index = 0) {
	return page.frameLocator('iframe[title="Generated application"]').nth(index)
}
const expectRows = async function (page: Page, text: string, index = 0) {
	await frame(page, index).getByText(text, { exact: true }).waitFor()
}
const clickInView = async function (page: Page, label: string, index = 0) {
	// A cold launch can replace the frame while scrolling. Let Playwright
	// resolve the button in the live frame and scroll before the one real click.
	const button = frame(page, index).getByRole("button", { name: label, exact: true })
	await button.click({ trial: true })
	await button.click()
}
try {
	await owner.start()
	await desktop.start()
	const source = await application(owner, "Shared groceries")
	const invitation = await owner.action({
		op: "share",
		mode: "resource",
		id: source.id,
		version: 1,
		access: "edit",
		recipient: "Recipient",
		selected: [],
		hours: 1,
		revision: (await owner.workspace()).revision,
	})
	const { link, code } = invitation
	assert(link && code)
	const { open } = await desktop.action({ op: "receive", link, code })
	assert(open)
	const share = (await owner.workspace()).shares[0]
	assert(share)
	const context = await browser.newContext({ viewport: { width: 390, height: 820 }, hasTouch: true })
	context.setDefaultTimeout(12_000)
	const errors: string[] = []
	const openItem = async function (id: string, first = false, probe?: "missing" | "interrupt" | "reject") {
		const page = await context.newPage()
		page.on("pageerror", (error) => errors.push(error.message))
		await page.addInitScript(function (item) {
			if (window === parent) {
				localStorage.setItem("d3-phase", "3")
				sessionStorage.setItem("item", item)
			}
		}, id)
		if (probe) await page.addInitScript(function (mode) {
			if (window === parent) return
			if (mode === "missing") {
				Object.defineProperty(window, "RTCPeerConnection", { value: undefined })
				return
			}
			// Interrupt setup without fabricating a successful isolation signal.
			const original = RTCPeerConnection.prototype.setLocalDescription
			RTCPeerConnection.prototype.setLocalDescription = function () {
				if (mode === "interrupt") RTCPeerConnection.prototype.setLocalDescription = original
				return Promise.reject(new DOMException("Local offer failed", "OperationError"))
			}
		}, probe)
		await page.goto(desktop.origin + "/" + (first ? "#desktop=" + desktop.token : ""))
		return page
	}
	const online = async function (page: Page) {
		await context.setOffline(false)
		await page.evaluate(() => window.dispatchEvent(new Event("online")))
	}

	const loseReply = async function (page: Page) {
		const lost = page.waitForEvent("requestfailed", (request) => request.url().endsWith("/owner-write"))
		let status = 0
		await page.route(
			"**/owner-write",
			async (route) => {
				const response = await route.fetch()
				await context.setOffline(true)
				status = response.status()
				await route.abort()
			},
			{ times: 1 },
		)
		await online(page)
		await lost
		assert.equal(status, 200)
	}

	const root = await application(desktop, "Shopping")
	const child = await application(desktop, "Groceries")
	assert(child.data)
	let page = await openItem(root.id, true)
	await expectRows(page, "Milk", 1)
	await page.evaluate(() => navigator.serviceWorker.ready.then(() => true))
	await page.close()
	// The received application is independent of Shopping. Explicitly
	// save it before the first offline visit and retain its edit path.
	page = await openItem(open)
	await expectRows(page, "Milk")
	await phoneMenu(page)
	await page.getByText("Pin for offline use", { exact: true }).click()
	await page.getByText("Remove offline pin", { exact: true }).waitFor()
	await page.close()
	await context.setOffline(true)
	page = await openItem(root.id)
	await expectRows(page, "Milk", 1)
	assert.equal(await page.locator("iframe").first().getAttribute("sandbox"), "allow-scripts")
	await clickInView(page, "Add", 1)
	await expectRows(page, "Milk Butter")
	await clickInView(page, "Check")
	await expectRows(page, "Milk Butter✓", 1)
	await frame(page).getByPlaceholder("Filter").fill("But")
	await expectRows(page, "Butter✓")
	await page.close()
	page = await openItem(child.id)
	await page.locator(".view-switcher select").selectOption({ label: "Personal" })
	await expectRows(page, "Milk Butter✓")
	await clickInView(page, "Remove")
	await expectRows(page, "Milk")
	await online(page)
	await page.getByText(/pending on this device/).waitFor({ state: "hidden" })
	assert.deepEqual(
		(await rows(desktop, child)).map((r) => r.values),
		[{ label: "Milk", done: false }],
	)
	await phoneMenu(page)
	await page.getByRole("button", { name: "Manage app", exact: true }).click()
	await page.getByText("Open this view first").click()
	await page.getByText("Opens first").waitFor()
	await page.close()

	// A program revision invalidates the original path even if its input
	// still points to the same resource and has the same schema.
	await context.setOffline(true)
	page = await openItem(child.id)
	await phoneMenu(page)
	await page.getByRole("button", { name: "Manage app", exact: true }).click()
	await page.getByText("Opens first").waitFor()
	await page.getByTitle("Close D3").click()
	await page.locator(".view-switcher select").selectOption({ label: "Default view" })
	await clickInView(page, "Rename")
	await expectRows(page, "Oat")
	await desktop.action({ op: "restore", id: child.id, version: 1, from: 1 })
	await online(page)
	await page.getByText(/The view changed. Check this input/).waitFor()
	assert.equal((await rows(desktop, child))[0]?.values.label, "Milk")
	await page.getByText("Discard change").click()
	await page.getByText(/pending on this device/).waitFor({ state: "hidden" })
	await page.close()

	// A queued nested view must not gain standalone authority upon reconnect.
	await context.setOffline(true)
	page = await openItem(root.id)
	await clickInView(page, "Add", 1)
	await expectRows(page, "Milk Butter")
	await desktop.action({ op: "unbind", id: root.id, target: child.data, version: 1, name: "source1" })
	await online(page)
	await page.getByText(/View access changed/).waitFor()
	await page.getByText(/self unavailable/).waitFor()
	assert.equal(await page.locator("iframe").count(), 1)
	assert.equal((await rows(desktop, child)).length, 1)
	await page.getByText("Discard change").click()
	await page.getByText(/pending on this device/).waitFor({ state: "hidden" })
	await page.close()
	console.log("Nested and personal views, cold launch, subscriptions and removed binding passed")

	// Lose the first hop's response after its transaction, then restart the
	// desktop while the upstream owner is still unreachable.
	await context.setOffline(true)
	page = await openItem(open)
	await clickInView(page, "Add")
	await expectRows(page, "Milk Butter")
	await owner.stop()
	await loseReply(page)
	await page.close()
	await desktop.stop()
	await desktop.start()
	page = await openItem(open)
	await online(page)
	await page.getByText(/saved on desktop, pending with owner/).waitFor()
	await owner.start()
	await page.getByText(/Up to date/).waitFor()
	assert.deepEqual(
		(await rows(owner, source)).map((r) => r.values.label),
		["Milk", "Butter"],
	)
	console.log("Lost reply, independent link interruption and restart passed")

	await context.setOffline(true)
	await page.getByText(/Desktop unreachable · using local copy/).waitFor()
	await clickInView(page, "Rename")
	await expectRows(page, "Oat Butter")
	await desktop.stop()
	const milk = (await rows(owner, source))[0]
	assert(milk)
	await owner.call("/application", {
		path: [{ id: source.id, version: 1 }],
		write: {
			operation: crypto.randomUUID(),
			mutation: { op: "update", name: "self", id: milk.id, version: milk.version, values: { label: "Soy" } },
		},
	})
	await desktop.start()
	await online(page)
	await page.getByText("Resolve a conflicting edit").waitFor()
	await page.getByText("Keep latest", { exact: true }).click()
	await expectRows(page, "Soy Butter")
	// A lost reply is not permission to resend after a downgrade. Neither
	// queue can publish this insert while the owner is unreachable.
	await owner.stop()
	await context.setOffline(true)
	await page.getByText(/Desktop unreachable · using local copy/).waitFor()
	await clickInView(page, "Add")
	await expectRows(page, "Soy Butter Butter")
	await loseReply(page)
	await desktop.stop()
	await owner.start()
	await owner.action({ op: "downgrade", id: share.id })
	await desktop.start()
	await desktop.action({ op: "sync", id: open })
	await online(page)
	await page.getByText(/Shared with you · View only/).waitFor()
	await page.getByText(/pending edits are blocked/).waitFor()
	assert.deepEqual(
		(await rows(owner, source)).map((r) => r.values.label),
		["Soy", "Butter"],
	)
	await owner.action({ op: "revoke", id: share.id })
	await page.locator("iframe").waitFor({ state: "detached" })
	await page.close()
	await context.setOffline(true)
	page = await openItem(open)
	await page.getByText(/Desktop unreachable · No pending edits/).waitFor()
	assert.equal(await page.locator("iframe").count(), 0)
	await page.close()
	page = await openItem(child.id)
	await expectRows(page, "Milk")
	console.log("Upstream conflict, downgrade, revocation and preservation of independent work passed")
	await phoneMenu(page)
	await page.getByRole("button", { name: "Search all work", exact: true }).click()
	const search = page.getByPlaceholder("Search all work")
	await search.fill("Milk")
	await search.press("Enter")
	await page.getByText("Groceries", { exact: true }).first().waitFor()
	await page.close()

	// Only a fresh, successful check can recover a transient setup error.
	page = await openItem(child.id, false, "interrupt")
	await expectRows(page, "Milk")
	await page.close()
	page = await openItem(child.id, false, "reject")
	await page.getByText(/Network isolation unavailable/).waitFor()
	assert.equal(await page.locator("iframe").count(), 0)
	await page.close()

	// An engine without the isolation probe must not start generated code.
	page = await openItem(child.id, false, "missing")
	await page.getByText(/Network isolation unavailable/).waitFor()
	assert.equal(await page.locator("iframe").count(), 0)
	await phoneMenu(page)
	await page.getByRole("button", { name: "Manage app", exact: true }).click()
	await page.getByText("Manage records").click()
	await page.getByText("Milk", { exact: true }).waitFor()
	console.log("Offline search and refusal to execute without isolation passed")
	await page.close()

	// Queue in the old app, restart without a connection and deliver against
	// an approved rename + optional field. Lose the insert reply after commit.
	page = await openItem(child.id)
	await page.locator(".view-switcher select").selectOption({ label: "Default view" })
	await clickInView(page, "Check")
	await expectRows(page, "Milk✓")
	await clickInView(page, "Add")
	await expectRows(page, "Milk✓ Butter")
	await page.close()
	await desktop.stop()
	const db = storage(desktop.home)
	try {
		const app = db.state.items.find((item) => item.id === child.id)
		assert(app?.kind === "application")
		const source = db.state.items.find((item) => item.id === app.data)
		assert(source?.kind === "data")
		db.state.items = stage(db.state.items, {
			id: crypto.randomUUID(), app: app.id, version: app.history.length, bindingCount: 0,
			program: { ...program(), js: program().js.replaceAll("label", "item") },
			fields: [
				{ name: "item", type: "string" }, { name: "done", type: "boolean" },
				{ name: "aisle", type: "string", optional: true },
			],
			plan: { title: app.title, at: source.history.length, stamp: "fixture",
				change: { mode: "revise", mappings: [{ from: "label", to: "item" }] } },
		}, Date.now()).items
		db.save(db.state)
	} finally {
		db.close()
	}
	await desktop.start()
	page = await openItem(child.id)
	await expectRows(page, "Milk✓ Butter")
	const lost = page.waitForEvent("requestfailed", (request) => request.url().endsWith("/owner-write"))
	let saved = 0
	await page.route("**/owner-write", async (route) => {
		if (!route.request().postData()?.includes('"op":"insert"')) return route.continue()
		const response = await route.fetch()
		saved = response.status()
		await context.setOffline(true)
		await route.abort()
	})
	await online(page)
	await lost
	assert.equal(saved, 200)
	await page.close()
	await desktop.stop()
	await desktop.start()
	page = await openItem(child.id)
	await online(page)
	await page.getByText(/pending on this device/).waitFor({ state: "hidden" })
	await expectRows(page, "Milk✓ Butter")
	assert.deepEqual((await rows(desktop, child)).map((row) => row.values),
		[{ item: "Milk", done: true }, { item: "Butter", done: false }])
	console.log("Offline checkmark and single insert survived a field revision, lost reply and restarts")
	assert.deepEqual(errors, [])
	await context.close()

	// A projected guest row can display v2 while the owner's real v2 changed
	// a different field. Advance the acknowledged checkbox only. The stale
	// rename must conflict and its dependent delete must never be sent.
	const shared = await application(owner, "Guest groceries")
	const guestInvite = invitationList.parse(await owner.call("/invitations", {
		op: "issue", scope: "view", target: shared.id, name: "Guest", access: "edit", conversations: false,
		revision: (await owner.workspace()).revision,
	})).issued
	assert(guestInvite)
	const guest = await browser.newContext({ viewport: { width: 390, height: 820 } })
	guest.setDefaultTimeout(12_000)
	const device = await guest.newPage()
	const sent: GuestWrite[] = []
	device.on("request", (request) => {
		if (!request.url().endsWith("/guest/visit")) return
		const { write } = visitRequest.parse(request.postDataJSON())
		if (write) sent.push(write)
	})
	await device.goto(owner.origin + "/invite#invite=" + guestInvite.id + "&workspace=" + (await owner.workspace()).workspaceId)
	await device.getByPlaceholder("Invitation code").fill(guestInvite.code)
	await device.getByText("Accept invitation").click()
	await expectRows(device, "Milk")
	await guest.setOffline(true)
	await clickInView(device, "Check")
	await expectRows(device, "Milk✓")
	await clickInView(device, "Check")
	await device.getByText(/2 pending/).waitFor()
	await clickInView(device, "Rename")
	await expectRows(device, "Oat✓")
	await clickInView(device, "Remove")
	await device.getByText(/4 pending/).waitFor()
	await owner.stop()
	const workspace = storage(owner.home)
	try {
		const update = stage(workspace.state.items, {
			id: crypto.randomUUID(), app: shared.id, version: 1, bindingCount: 0,
			program: { ...program(), js: program().js.replaceAll("label", "item") },
			fields: [{ name: "item", type: "string" }, { name: "done", type: "boolean" }],
			plan: { title: shared.title, at: 1, stamp: "fixture",
				change: { mode: "revise", mappings: [{ from: "label", to: "item" }] } },
		}, Date.now())
		workspace.state.items = update.items
		const first = records(update.data)[0]
		assert(first)
		writeRecord(update.items, {
			path: [{ id: shared.id, version: 2 }],
			write: { operation: crypto.randomUUID(), mutation: {
				op: "update", name: "self", id: first.id, version: first.version, values: { item: "Owner" },
			} },
		}, Date.now())
		workspace.save(workspace.state)
	} finally {
		workspace.close()
	}
	await owner.start()
	await guest.setOffline(false)
	await device.evaluate(() => window.dispatchEvent(new Event("online")))
	await device.getByText(/Unsent edit/).waitFor()
	await expectRows(device, "Owner✓")
	assert.deepEqual(sent.map((write) => write.bases), [
		[{ field: "done", version: 1 }], [{ field: "done", version: 3 }], [{ field: "label", version: 1 }],
	])
	assert.deepEqual((await rows(owner, shared)).map((row) => row.values), [{ item: "Owner", done: true }])
	await guest.close()
	console.log("Guest edits kept their original field bases and blocked a dependent delete after a conflicting rename")

	// A workspace editor may create an app and place another shared view in
	// it. A reader with only the outer view must not receive the child.
	const invited = async function (target?: string) {
		const { workspaceId, revision } = await owner.workspace()
		const issued = invitationList.parse(await owner.call("/invitations", {
			op: "issue", scope: target ? "view" : "workspace", target, name: "Guest",
			access: target ? "view" : "edit", conversations: false, revision,
		})).issued
		assert(issued)
		const page = await browser.newPage({ viewport: { width: 390, height: 820 } })
		page.setDefaultTimeout(12_000)
		await page.goto(owner.origin + "/invite#invite=" + issued.id + "&workspace=" + workspaceId)
		await page.getByPlaceholder("Invitation code").fill(issued.code)
		await page.getByText("Accept invitation").click()
		return page
	}
	const editor = await invited()
	const select = editor.locator(".guest > select")
	await select.selectOption({ label: "Shared groceries · View" })
	await expectRows(editor, "Soy Butter")
	await select.selectOption({ label: "Guest groceries · View" })
	await expectRows(editor, "Owner✓")
	await editor.getByText("New shared app", { exact: true }).click()
	const start = editor.locator("details").filter({ hasText: "New shared app" })
	await start.locator("select").selectOption({ label: "Dashboard" })
	await start.getByPlaceholder("Dashboard").fill("Fieldwork")
	await start.getByText("Create shared app").click()
	await select.selectOption({ label: "Fieldwork · View" })
	await frame(editor).getByText("Add to dashboard", { exact: true }).waitFor()
	// Start under the installed service worker so new isolated frames can
	// load from the verified shell while offline.
	await editor.evaluate(async () => { await navigator.serviceWorker.ready })
	await editor.context().setOffline(true)
	await editor.reload()
	await clickInView(editor, "Add to dashboard")
	await editor.getByRole("button", { name: "Guest groceries", exact: true }).click()
	await expectRows(editor, "Owner✓", 1)
	await editor.getByText(/1 pending/).waitFor()
	// The embedded app can still resize above the disclosure. Activate it
	// by keyboard so a layout change cannot redirect the pointer.
	await editor.locator("summary").filter({ hasText: "Offline storage" }).press("Enter")
	await editor.getByRole("button", { name: "Clear recent copies" }).click()
	await editor.getByRole("button", { name: "Clear recent copies", disabled: true }).waitFor()
	await editor.reload()
	await editor.getByText(/1 pending/).waitFor()
	await expectRows(editor, "Owner✓", 1)
	await editor.context().setOffline(false)
	await editor.evaluate(() => window.dispatchEvent(new Event("online")))
	await editor.getByText(/\d+ pending/).waitFor({ state: "hidden" })
	const created = await application(owner, "Fieldwork")
	assert.equal((await rows(owner, created))[0]?.values.viewId, shared.id)
	await editor.close()
	const reader = await invited(created.id)
	await reader.getByText("Shared view unavailable.").waitFor()
	assert.equal(await reader.locator("iframe").count(), 1)
	assert.equal(await reader.getByText("New shared app", { exact: true }).count(), 0)
	await reader.close()
	console.log("Workspace guest created a template app, embedded an authorized view and kept the child private")
} finally {
	await browser.close()
	await Promise.all([owner.dispose(), desktop.dispose()])
}
