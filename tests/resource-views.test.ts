import { expect, test } from "bun:test"
import { createApplication } from "../src/app-domain"
import { records, sourceFields, sourceRows } from "../src/bindings"
import { createDashboard } from "../src/dashboard"
import { change, Denied, guestGrant, maintain, requireItem } from "../src/domain"
import { directFrame, readInputs } from "../src/grants"
import { ownerActionBase, projectOwnerAction } from "../src/owner-protocol"
import { serveResource } from "../src/resource-host"
import { defaultView, referenceTo, resolveView } from "../src/resource-views"
import { sampleView, stateSchema, type Action, type State } from "../src/shared"
import { initializeHome } from "../src/starter"
import { begin, resource } from "../src/task-run"

const now = 100
const day = 86_400_000
const revision = "reviewed"
const workspace = function (): State {
	return {
		items: [],
		devices: [],
		shares: [],
		presets: [],
		detailed: false,
		policy: { archiveDays: 1, deleteDays: 1 },
	}
}
const act = function (state: State, action: Action) {
	const result = change(state, action, now, true, "https://owner.example", revision)
	maintain(state, now)
	return result
}
const definition = function (title: string) {
	return { title, fields: [], records: [], program: { html: title, css: "", js: "void 0" } }
}
const sample = function (state: State, task?: string) {
	const { open } = begin(
		state,
		{ op: "run", request: { via: "sample", example: "list" }, prompt: "List", task },
		now,
	)
	const result = state.items.at(-1)
	if (result?.kind !== "resource" || !result.temporary) throw Error("Expected a temporary example")
	return { result, task: open }
}

test("replacing the default retires its ID and invitations without moving records or sharing the replacement", () => {
	const state = workspace()
	const root = createApplication(
		state,
		{
			...definition("Expenses"),
			fields: [{ name: "amount", type: "number" }],
			records: [{ amount: 19 }],
		},
		now,
	)
	const data = requireItem(state, root.data ?? "")
	if (data.kind !== "data") throw Error("Missing records")
	const addView = (title: string) =>
		createApplication(state, { ...definition(title), fields: data.fields }, now, [], root.id)
	const board = addView("Private board")
	board.history.unshift(definition("Unpublished draft").program)
	const restore = { op: "restore", id: board.id, version: 2, from: 1 } as const
	const queued = {
		workspaceId: crypto.randomUUID(),
		deviceId: crypto.randomUUID(),
		checkpoint: crypto.randomUUID(),
		operation: crypto.randomUUID(),
		action: restore,
		base: ownerActionBase(state, restore),
	}
	const other = addView("Another private view")
	const old = referenceTo(root)
	const invite = { op: "share", id: root.id, recipient: "Sam", hours: 24, version: 1, revision } as const
	const { code } = act(state, { ...invite, selected: [], mode: "resource", access: "edit" })
	const id = state.shares[0]?.id
	if (!id || !code) throw Error("Missing invitation")
	act(state, { ...invite, selected: [], mode: "application", permissions: [{ id: data.id, access: "read" }] })
	const replace = { op: "replaceDefault", id: root.id, revision } as const
	expect(() => act(state, { ...replace, replacement: root.id })).toThrow(Denied)
	expect(() => act(state, { ...replace, replacement: board.id, revision: "stale" })).toThrow(Denied)
	expect(guestGrant(state, id, code, now).item).toBe(root.id)

	act(state, { ...replace, replacement: board.id })
	expect(state.shares).toHaveLength(0)
	expect(() => guestGrant(state, id, code, now)).toThrow(Denied)
	expect(serveResource(state, { id, code }, now, (fn) => fn(state))).toEqual({
		id,
		status: "ended",
		reason: "revoked",
	})
	expect(resolveView(state.items, old)).toBeUndefined()
	expect(() => readInputs(state.items, [{ id: root.id, version: 1 }])).toThrow(Denied)
	expect(defaultView(stateSchema.parse(state).items, root)).toEqual(board)
	expect(readInputs(state.items, [{ id: board.id, version: 2 }])[0]?.rows).toEqual(records(data))
	expect(() => act(state, { op: "life", action: "delete", id: board.id, revision })).toThrow(Denied)
	const direct = { ...invite, version: 2, mode: "resource", access: "read" } as const
	expect(() => act(state, { ...direct, selected: [] })).toThrow(Denied)
	act(state, { ...direct, selected: [], reviewedView: board.id })
	expect(() => projectOwnerAction(state, queued, now)).toThrow(Denied)
	expect(() => act(state, restore)).toThrow(Denied)
	const fresh = state.shares[0]
	if (!fresh) throw Error("Missing fresh invitation")
	expect(directFrame(state.items, fresh).path).toEqual([{ id: board.id, version: 2 }])
	act(state, { ...replace, replacement: other.id })
	expect(state.shares).toHaveLength(0)
	expect(resolveView(state.items, referenceTo(board))).toBeUndefined()
	expect(defaultView(state.items, root)).toBe(other)
	expect(records(data)[0]?.values.amount).toBe(19)
})

test("conversation deletion removes unsaved results and their owned views, preserving direct and transitive saves", () => {
	const state = workspace()
	const { task, result: unsaved } = sample(state)
	const { result: explicit } = sample(state, task)
	const { result: income } = sample(state, task)
	const { result: expenses } = sample(state, task)
	const { result: home } = sample(state, task)
	const { result: later } = sample(state, task)
	const temporary = createDashboard(state, now)
	temporary.task = task
	temporary.temporary = true
	const child = createApplication(
		state,
		{ ...definition("Compact"), fields: sourceFields(unsaved) },
		now,
		[],
		unsaved.id,
	)
	const report = createApplication(state, definition("Overview"), now, [
		{ name: "source1", id: income.id, access: "read" },
		{ name: "source2", id: expenses.id, access: "view" },
	])
	report.task = task
	report.temporary = true
	expect(report.data).toBeUndefined()
	const dashboard = createDashboard(state, now, [referenceTo(report)])
	act(state, { op: "keep", id: explicit.id, version: 1 })
	act(state, { op: "setHome", id: home.id, view: home.id })
	expect([income, expenses, report, explicit, home].every((r) => !r.temporary)).toBeTrue()
	expect(later.temporary).toBeTrue()
	const added = createApplication(
		state,
		definition("Expanded"),
		now,
		[{ name: "source1", id: later.id, access: "read" }],
		report.id,
	)
	maintain(state, now)
	expect(later.temporary).toBeFalse()
	act(state, { op: "life", action: "delete", id: dashboard.id, revision })
	act(state, { op: "life", action: "delete", id: task, revision })
	for (const id of [unsaved.id, child.id, temporary.id, temporary.data, dashboard.data, task])
		expect(state.items.some((i) => i.id === id)).toBeFalse()
	expect(resolveView(state.items, referenceTo(added))).toBe(added)
	act(state, { op: "life", action: "delete", id: report.id, revision })
	expect(resolveView(state.items, referenceTo(added))).toBeUndefined()
	for (const kept of [income, expenses, later, explicit, home]) expect(requireItem(state, kept.id)).toBe(kept)
})

test("startup migrates pins once, clears old resource deadlines and keeps the selected view through retention", () => {
	const state = workspace()
	const tasks = resource("Tasks", sampleView("list"), now)
	tasks.life = { pinned: true, settledAt: 1, archiveAt: 1, deleteAt: 2, deleteDays: 1 }
	state.items.push(tasks)
	const compact = createApplication(
		state,
		{ ...definition("Compact"), fields: sourceFields(tasks) },
		now,
		[],
		tasks.id,
	)
	tasks.preferredView = compact.id
	initializeHome(state, now)
	const original = state.home
	const dashboard = original && resolveView(state.items, original)
	if (dashboard?.kind !== "application" || !dashboard.data) throw Error("Missing starter")
	const config = requireItem(state, dashboard.data)
	if (config.kind !== "data") throw Error("Missing configuration")
	const { task, result } = sample(state)
	act(state, { op: "preferView", id: tasks.id })
	act(state, { op: "life", action: "settle", id: task })
	maintain(state, now + 3 * day)
	initializeHome(state, now + 3 * day)
	expect(state.home).toEqual(original)
	expect(state.items).toHaveLength(4)
	expect(state.items.some((i) => i.id === task || i.id === result.id)).toBeFalse()
	expect(tasks.life.deleteAt).toBeUndefined()
	expect(tasks.life.archiveAt).toBeUndefined()
	expect(records(config)[0]?.values).toMatchObject(referenceTo(compact))
	expect(sourceRows(tasks)).toHaveLength(4)
	act(state, { op: "life", action: "delete", id: compact.id, revision })
	expect(resolveView(state.items, referenceTo(compact))).toBeUndefined()
	expect(records(config)[0]?.values).toMatchObject(referenceTo(compact))
	act(state, { op: "life", action: "delete", id: tasks.id, revision })
	expect(records(config)).toHaveLength(1)
})

test("a pinned dataset left by an older deleted application keeps its live rows and gains a selectable view", () => {
	const state = workspace()
	const data = {
		id: crypto.randomUUID(),
		kind: "data" as const,
		title: "Saved records",
		life: { pinned: true },
		updated: 12,
		fields: [{ name: "title", type: "string" as const }],
		history: [{ rows: [{ id: crypto.randomUUID(), version: 1, values: { title: "Keep me" } }] }],
		receipts: [],
	}
	state.items.push(data)
	initializeHome(state, now)
	initializeHome(state, now + day)
	const dashboard = state.home && resolveView(state.items, state.home)
	const config = state.items.find((i) => dashboard?.kind === "application" && i.id === dashboard.data)
	if (config?.kind !== "data") throw Error("Missing dashboard configuration")
	const [row] = records(config)
	const recovered = state.items.find((i) => i.id === row?.values.viewId)
	if (recovered?.kind !== "application") throw Error("Missing recovered view")
	expect(recovered.data).toBe(data.id)
	expect(readInputs(state.items, [{ id: recovered.id, version: 1 }])[0]?.rows).toEqual(records(data))
	expect(state.items).toHaveLength(4)
})
