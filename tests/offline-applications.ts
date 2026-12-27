// bun run build && bun tests/offline-applications.ts
// Set D3_CHROMIUM to a current Chromium executable if Playwright's is absent.
import assert from "node:assert/strict"
import type { Page } from "playwright-core"
import { records } from "../src/bindings"
import type { Application, DataResource, State } from "../src/shared"
import { browserHost, launchChromium } from "./browser-host"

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
const owner = browserHost(port, (state) => seed(state, "Shared groceries"))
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
	// On a cold mobile launch Chromium can deliver a click to the frame
	// element while scrolling. Bring the view on screen before clicking.
	await page.locator('iframe[title="Generated application"]').nth(index).scrollIntoViewIfNeeded()
	await frame(page, index).getByText(label, { exact: true }).click()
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
	const openItem = async function (id: string, first = false, isolationUnavailable = false) {
		const page = await context.newPage()
		page.on("pageerror", (error) => errors.push(error.message))
		await page.addInitScript(function (item) {
			if (window === parent) {
				localStorage.setItem("d3-phase", "3")
				sessionStorage.setItem("item", item)
			}
		}, id)
		if (isolationUnavailable)
			await page.addInitScript(function () {
				if (window !== parent) Object.defineProperty(window, "RTCPeerConnection", { value: undefined })
			})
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
	await page.getByRole("button", { name: "More", exact: true }).click()
	await page.getByRole("combobox").first().selectOption({ label: "Personal" })
	await expectRows(page, "Milk Butter✓")
	await clickInView(page, "Remove")
	await expectRows(page, "Milk")
	await online(page)
	await page.getByText(/pending on this device/).waitFor({ state: "hidden" })
	assert.deepEqual(
		(await rows(desktop, child)).map((r) => r.values),
		[{ label: "Milk", done: false }],
	)
	await page.getByText("Open this layout first").click()
	await page.getByText("Opens first").waitFor()
	await page.close()

	// A program revision invalidates the original path even if its input
	// still points to the same resource and has the same schema.
	await context.setOffline(true)
	page = await openItem(child.id)
	await page.getByRole("button", { name: "More", exact: true }).click()
	await page.getByText("Opens first").waitFor()
	await page.getByRole("combobox").first().selectOption({ label: "Default layout" })
	await clickInView(page, "Rename")
	await expectRows(page, "Oat")
	await desktop.action({ op: "restore", id: child.id, version: 1, from: 1 })
	await online(page)
	await page.getByText(/The layout changed. Check this input/).waitFor()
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
	await page.getByRole("button", { name: "D3", exact: true }).click()
	const search = page.getByPlaceholder("Search all work")
	await search.fill("Milk")
	await search.press("Enter")
	await page.getByText("Groceries", { exact: true }).first().waitFor()
	await page.close()

	// An engine without the isolation probe must not start generated code.
	page = await openItem(child.id, false, true)
	await page.getByText(/Network isolation unavailable/).waitFor()
	assert.equal(await page.locator("iframe").count(), 0)
	await page.getByRole("button", { name: "More", exact: true }).click()
	await page.getByText("Manage records").click()
	await page.getByText("Milk", { exact: true }).waitFor()
	console.log("Offline search and refusal to execute without isolation passed")
	assert.deepEqual(errors, [])
	await context.close()
} finally {
	await browser.close()
	await Promise.all([owner.dispose(), desktop.dispose()])
}
