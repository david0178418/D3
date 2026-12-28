import { expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { beginBuild, createApplication, finishBuild, manageApp } from "../src/app-domain"
import { historyView } from "../src/app-history"
import type { AppOutput, Field, Mutation, Reference } from "../src/applications"
import { modelContext, records, viewSource } from "../src/bindings"
import { negotiate, supported } from "../src/compatibility"
import { change, maintain } from "../src/domain"
import { activeInvitations, guestCatalog } from "../src/guest-access"
import { serveInvitations, visit } from "../src/guest-host"
import { definitionAt } from "../src/layout-data"
import { readInputs, writeRecord } from "../src/records"
import { resolveView, setHome, storedViews, viewRevision } from "../src/resource-views"
import { stateSchema, type State } from "../src/shared"
import { storage } from "../src/storage"

const program = { html: "", css: "", js: "d3.read('self')" }
const fields: Field[] = [
	{ name: "label", type: "string" }, { name: "done", type: "boolean" },
	{ name: "price", type: "string", optional: true },
]
const workspace = function (): State {
	return { items: [], shares: [], devices: [], presets: [], detailed: false, policy: { archiveDays: 0 } }
}
const groceries = function (state: State) {
	return createApplication(state, {
		title: "Groceries", program, fields, records: Array.from({ length: 12 }, (_, i) => ({
			label: i ? "Bread" : "Milk", done: !i, ...(i !== 1 && { price: i ? "0" : "2 for 5" }),
		})),
	}, 1)
}
const find = function (state: State, id?: string) {
	const app = state.items.find((item) => item.id === id)
	if (app?.kind !== "application") throw Error("Missing application")
	const data = viewSource(state.items, app.id)
	if (data?.kind !== "data") throw Error("Missing records")
	return { app, data, rows: records(data) }
}
const revise = function (state: State, app: string, output: Partial<AppOutput>, references: Reference[] = []) {
	const { job } = beginBuild(state, {
		op: "build", app, model: "fixture", prompt: "Revise this app", revision: "current", references,
	}, 2)
	const task = state.items.find((item) => item.id === job.id)
	if (task?.kind !== "task") throw Error("Expected conversation")
	finishBuild(state, task, job, {
		title: "Groceries", program, fields: job.previous?.fields ?? [], reply: "Review this", records: [], ...output,
	}, 3)
	if (!task.proposal) throw Error("Expected a review")
	const action = { op: "review", task: task.id, proposal: task.proposal.id, apply: true, revision: "current" } as const
	return { action, messages: task.proposal.impact?.join(" ") }
}
const quantity: Partial<AppOutput> = {
	fields: [{ name: "item", type: "string" }, { name: "done", type: "boolean" },
		{ name: "quantity", type: "number", optional: true, default: 1 }],
	change: { mode: "revise", mappings: [{ from: "label", to: "item" }] },
}
const weekly: Partial<AppOutput> = {
	fields: [...fields, { name: "trip", type: "string", references: "weeks" }],
	collections: [{ name: "weeks", fields: [{ name: "asset", type: "string" }], records: [{ asset: "This week" }] }],
	change: { mode: "revise", mappings: [{ to: "trip", parentIndex: 0 }] },
}
const edit = function (state: State, id: string, mutation: Mutation) {
	const app = state.items.find((i) => i.id === id)
	if (app?.kind !== "application") throw Error("Missing layout")
	writeRecord(state.items, { path: [viewRevision(app)], write: { operation: crypto.randomUUID(), mutation } }, 5)
}

test("a staged change survives restart and translates all records, including those outside the approved examples", () => {
	const dir = mkdtempSync(join(tmpdir(), "d3-evolve-"))
	let db = storage(dir)
	try {
		const app = groceries(db.state)
		const old = find(db.state, app.id)
		expect(modelContext(db.state.items, [], app).sources[0]?.records).toHaveLength(8)
		db.state.home = { resourceId: app.id, viewId: app.id }
		const { action } = revise(db.state, app.id, weekly)
		db.save(db.state)
		db.close()
		db = storage(dir)
		expect(find(db.state, app.id).rows).toEqual(old.rows)
		manageApp(db.state, action, 4)
		expect(() => manageApp(db.state, action, 5)).toThrow("no longer available")
		edit(db.state, app.id, { op: "insert", name: "weeks", values: { asset: "Second trip" } })
		db.save(db.state)
		db.close()
		db = storage(dir)
		const current = find(db.state, app.id)
		expect(current.rows).toHaveLength(14)
		expect(current.rows.slice(0, 12).map((r) => r.id)).toEqual(old.rows.map((r) => r.id))
		expect(current.rows[11]?.values.trip).toBe(current.rows[12]?.id)
		expect(current.rows[0]?.values.done).toBe(true)
		expect(historyView(db.state.items, current.app, 1).works).toBe(false)
		const restore = { op: "restore", id: app.id, version: 2, from: 1, revision: "current" } as const
		expect(() => manageApp(db.state, restore, 6)).toThrow("separate copy")
		const restored = manageApp(db.state, { ...restore, snapshot: true }, 6)
		expect(find(db.state, restored).rows.map((r) => r.values)).toEqual(old.rows.map((r) => r.values))
		expect(find(db.state, app.id).rows[13]?.values.asset).toBe("Second trip")
		expect(db.state.home?.resourceId).toBe(app.id)
		expect(negotiate({ ...supported, data: { min: 3, max: 3 } })).toBeUndefined()
	} finally {
		db.close()
		rmSync(dir, { recursive: true, force: true })
	}
})

test("a stale review cannot replace an edit, and restoring or copying old code uses stable field identities", () => {
	const state = workspace()
	const app = groceries(state)
	// Simulate an unversioned workspace with multiple old programs.
	app.history.push(program)
	manageApp(state, revise(state, app.id, {}).action, 4)
	const stale = revise(state, app.id, quantity).action
	const first = find(state, app.id).rows[0]
	if (!first) throw Error("Missing Milk")
	edit(state, app.id, { op: "update", name: "self", id: first.id, version: 1, values: { done: false } })
	expect(() => manageApp(state, stale, 5)).toThrow("Entries changed")
	manageApp(state, { ...stale, apply: false }, 5)
	manageApp(state, revise(state, app.id, quantity).action, 6)
	edit(state, app.id, { op: "insert", name: "self", values: { item: "Tea", done: false } })
	const current = find(state, app.id)
	expect(current.rows[0]?.values).toEqual({ item: "Milk", done: false, price: "2 for 5" })
	expect(current.rows[1]?.values).toEqual({ item: "Bread", done: false })
	expect(current.rows.at(-1)?.values.quantity).toBe(1)
	expect(definitionAt(current.data, 1).fields[0]?.name).toBe("label")
	expect(records(current.data, 1)[0]?.values.label).toBe("Milk")
	manageApp(state, { op: "restore", id: app.id, version: 4, from: 1 }, 7)
	const copy = change(state, { op: "copy", id: app.id, version: 5, title: "Duplicate", live: false }, 8, true, "", "")
	const duplicate = find(stateSchema.parse(state), copy.open)
	expect(readInputs(state.items, [viewRevision(duplicate.app)])[0]?.rows[0]?.values.label).toBe("Milk")
	edit(state, duplicate.app.id, { op: "insert", name: "self", values: { label: "New", done: false } })
	expect(find(state, duplicate.app.id).rows.at(-1)?.values.item).toBe("New")
	expect(find(state, app.id).rows).toHaveLength(13)
})

test("reusing a retired name cannot revive values or redirect a waiting connection", () => {
	const state = workspace()
	const app = groceries(state)
	const report = createApplication(state, { title: "Report", fields: [], records: [], program }, 1)
	if (!app.data) throw Error("Missing data")
	const pending = revise(state, report.id, {}, [{ id: app.data, name: "source1", access: "edit" }])
	const remove = revise(state, app.id, { fields: fields.slice(0, 2), change: { mode: "revise", retire: ["price"] } })
	expect(() => manageApp(state, remove.action, 4)).toThrow("Confirm")
	manageApp(state, { ...remove.action, confirmRetire: true }, 4)
	manageApp(state, revise(state, app.id, { fields, change: { mode: "revise" } }).action, 5)
	const latest = find(state, app.id)
	expect(latest.rows.every((r) => !Object.hasOwn(r.values, "price"))).toBe(true)
	expect(historyView(state.items, latest.app, 1).works).toBe(false)
	expect(() => manageApp(state, pending.action, 6)).toThrow("incompatible")
	const legacy = state.items.find((i) => i.id === pending.action.task)
	if (legacy?.kind !== "task" || !legacy.proposal) throw Error("Missing proposal")
	delete legacy.proposal.accessStamp
	expect(() => manageApp(state, pending.action, 7)).toThrow("Review these connections again")
	expect(report.bindings).toEqual([])
})

test("splitting line totals preserves unknowns and the original text without inventing past quantities", () => {
	const state = workspace()
	const app = createApplication(state, {
		title: "Orders", program, fields,
		records: [
			{ label: "Milk", done: true, price: "2 for 5.50" },
			{ label: "Eggs", done: false, price: "0" },
			{ label: "Bread", done: false, price: "" },
			{ label: "Tea", done: false, price: "sale" },
			{ label: "Rice", done: false },
		],
	}, 1)
	const result = revise(state, app.id, {
		fields: [
			...fields, { name: "quantity", type: "number", default: 1 },
			{ name: "amount", type: "number" }, { name: "total", type: "number" },
		],
		change: { mode: "revise", mappings: [
			{ from: "price", to: "quantity", split: { separator: " for ", index: 0 } },
			{ from: "price", to: "total", split: { separator: " for ", index: 1 } },
			{ from: "price", to: "amount" },
		] },
	})
	manageApp(state, result.action, 4)
	const { rows } = find(stateSchema.parse(state), app.id)
	expect(rows[0]?.values).toEqual({ label: "Milk", done: true, price: "2 for 5.50", quantity: 2, total: 5.5 })
	expect(rows[1]?.values).toEqual({ label: "Eggs", done: false, price: "0", amount: 0 })
	expect(rows[2]?.values).toEqual({ label: "Bread", done: false, price: "" })
	expect(rows[3]?.values).toEqual({ label: "Tea", done: false, price: "sale" })
	expect(rows[4]?.values).toEqual({ label: "Rice", done: false })
})

test("Home, a dashboard card and a report keep their fields and access across a rename", () => {
	const state = workspace()
	const app = groceries(state)
	if (!app.data) throw Error("Missing data")
	const compact = createApplication(state, { title: "Compact", program, fields, records: [] }, 1, [], app.id)
	setHome(state, app.id, compact.id)
	const report = createApplication(state, { title: "Budget", program, fields: [], records: [] }, 1, [
		{ name: "source1", access: "read", id: app.data },
		{ name: "source2", access: "view", id: compact.id },
	])
	const dashboard = createApplication(state, {
		title: "Dashboard", program, records: [], fields: [{ name: "title", type: "string" }],
		collections: [{
			name: "cards", fields: [{ name: "resourceId", type: "string" }, { name: "viewId", type: "string" }],
			records: [{ resourceId: app.id, viewId: compact.id }],
		}],
	}, 1)
	const pending = revise(state, app.id, quantity)
	expect(pending.messages).toContain("Dashboard will keep its selected layout")
	manageApp(state, pending.action, 4)
	const selection = storedViews(find(state, dashboard.id).data)[0]
	if (!selection) throw Error("Missing placement")
	expect(state.home).toEqual(selection)
	expect(resolveView(state.items, selection)?.id).toBe(compact.id)
	const row = readInputs(state.items, [viewRevision(compact)])[0]?.rows[0]
	if (!row) throw Error("Missing row")
	expect(row.values.label).toBe("Milk")
	edit(state, compact.id, { op: "update", name: "self", id: row.id, version: row.version, values: { label: "Oat milk" } })
	expect(find(state, app.id).rows[0]?.values.item).toBe("Oat milk")
	for (const path of [[viewRevision(report)], [viewRevision(report), viewRevision(compact)]]) {
		const input = readInputs(state.items, path)[0]
		expect(input?.writable).toBe(false)
		expect(input?.rows[0]?.values.label).toBe("Oat milk")
	}
	const grouped: Partial<AppOutput> = {
		...weekly, fields: [...quantity.fields ?? [], { name: "trip", type: "string", references: "weeks" }],
	}
	expect(() => revise(state, app.id, grouped)).toThrow("Compact")
	const separate = revise(state, app.id, { ...grouped, change: { ...weekly.change, mode: "copy" } })
	const copy = manageApp(state, separate.action, 6)
	expect(find(state, copy).rows).toHaveLength(13)
	expect(find(state, app.id).rows).toHaveLength(12)
	expect(state.home).toEqual(selection)
})

test("guest review distinguishes layout, records, workspace import and reusable code access, including inherited layouts", () => {
	const state = workspace()
	const app = groceries(state)
	if (!app.data) throw Error("Missing data")
	const commit = function <T>(fn: (s: State) => T) { return fn(state) }
	const invite = function (name: string, scope: "view" | "resource" | "workspace") {
		const issued = serveInvitations(state, {
			op: "issue", name, scope, target: scope === "workspace" ? undefined : app.id, access: "view", conversations: false,
		}, commit).issued
		if (!issued) throw Error("Missing invitation")
		const device = crypto.randomUUID()
		const request = { device, invite: issued.id, reads: [{ key: "view:" + app.id }] }
		visit(state, { ...request, code: issued.code }, commit)
		return function () { return visit(state, request, commit) }
	}
	const layout = invite("Layout guest", "view")
	const full = invite("Whole app", "resource")
	const workspaceGuest = invite("Household", "workspace")
	state.shares.push({
		id: crypto.randomUUID(), item: app.id, mode: "application", permissions: [{ id: app.data, access: "read" }],
		views: [viewRevision(app)], version: 1, expires: Date.now() + 60_000, codeHash: "unused", recipient: "Version link",
	})
	const notes: Partial<AppOutput> = {
		fields: [...fields, { name: "notes", type: "string", optional: true }], change: { mode: "revise" },
	}
	const before = revise(state, app.id, notes)
	expect(before.messages).toContain("Layout guest can use this layout")
	expect(before.messages).toContain("Whole app can see all records")
	expect(before.messages).toContain("Version link will stop working")
	expect(layout().contents[0]?.inputs[0]?.fields).toHaveLength(3)
	const grant = state.invitations?.[0]
	if (!grant) throw Error("Missing guest")
	grant.access = "edit"
	expect(() => manageApp(state, before.action, 4)).toThrow("sharing")
	grant.access = "view"
	manageApp(state, before.action, 4)
	maintain(state, 4)
	expect(state.shares).toHaveLength(0)
	const first = find(state, app.id).rows[0]
	if (!first) throw Error("Missing row")
	edit(state, app.id, { op: "update", name: "self", id: first.id, version: first.version, values: { notes: "Use coupon" } })
	expect(layout().contents[0]?.inputs[0]?.fields.at(-1)?.name).toBe("notes")
	for (const guest of [layout, full])
		expect(guest().contents[0]?.inputs[0]?.rows[0]?.values).toMatchObject({ notes: "Use coupon" })
	expect(layout().catalog.some((e) => e.kind === "records")).toBe(false)
	expect(full().catalog.some((e) => e.kind === "records")).toBe(true)
	const separate = revise(state, app.id, { title: "Stock", change: { mode: "copy" } })
	expect(separate.messages).toContain("Household has workspace access")
	const copy = manageApp(state, separate.action, 5)
	expect(workspaceGuest().catalog.some((e) => e.id === copy)).toBe(true)
	expect(full().catalog.some((e) => e.id === copy)).toBe(false)
	const other = createApplication(state, { title: "Budget", program, fields: [], records: [] }, 6)
	const pending = revise(state, other.id, {}, [{ name: "source1", access: "read", id: app.data }])
	expect(pending.messages).toContain("Whole app will gain access to Budget")
	manageApp(state, pending.action, 7)
	expect(guestCatalog(state.items, activeInvitations(state, 7)).catalog.some((e) => e.id === other.id)).toBe(true)
	expect(full().catalog.some((e) => e.id === other.id)).toBe(true)
})
