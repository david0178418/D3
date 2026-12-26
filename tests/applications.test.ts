import { expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { beginBuild, finishBuild, manageApp } from "../src/app-domain"
import type { AppOutput, Mutation, Reference } from "../src/applications"
import { catalog, modelContext, records } from "../src/bindings"
import { change, guestGrant, maintain, sharedView } from "../src/domain"
import { readInputs, writeRecord } from "../src/records"
import { stateSchema, type Application, type State } from "../src/shared"
import { storage } from "../src/storage"

const empty = function (): State {
	return { items: [], shares: [], devices: [], presets: [], detailed: false, policy: { archiveDays: 0 } }
}
const output: AppOutput = {
	title: "Reading log",
	reply: "Saved your books.",
	program: { html: "<p>Books</p>", css: "", js: "d3.read('self')" },
	fields: [
		{ name: "asset", type: "string" },
		{ name: "pages", type: "number" },
	],
	records: [
		{ asset: "a".repeat(64), pages: 52 },
		{ asset: "Chapters", pages: 10 },
	],
}

const build = function (state: State, answer = output, references: Reference[] = [], app?: Application) {
	const { job } = beginBuild(
		state,
		{
			op: "build",
			model: "local",
			prompt: "Build it",
			revision: "here",
			app: app?.id,
			references,
		},
		1,
	)
	const task = state.items.find((i) => i.id === job.id)
	if (task?.kind !== "task") throw Error("Missing task")
	finishBuild(state, task, job, answer, 2)
	maintain(state, 2)
	const saved = state.items.find((i) => i.id === task.messages.at(-1)?.resource)
	if (saved?.kind !== "application") throw Error("Missing application")
	const data = state.items.find((i) => i.id === saved.data)
	if (data?.kind !== "data") throw Error("Missing data")
	if (saved.temporary) change(state, { op: "keep", id: saved.id, version: 1 }, 2, true, "", "r")
	return { app: saved, data, task }
}
const pathOf = function (...apps: Application[]) {
	return apps.map((app) => ({ id: app.id, version: app.history.length }))
}
const write = function (mutation: Mutation, ...apps: Application[]) {
	return { path: pathOf(...apps), write: { mutation, operation: crypto.randomUUID() } }
}

test("only revising inside the original conversation includes its recent messages", () => {
	const state = empty()
	const { app, task } = build(state)
	const request: Parameters<typeof beginBuild>[1] = {
		op: "build",
		model: "local",
		prompt: "Use those colors",
		revision: "here",
		app: app.id,
		references: [],
	}
	const separate = beginBuild(state, { ...request, historyThrough: 0 }, 3)
	expect(separate.job.history).toBeUndefined()
	const recent: typeof task.messages = [
		{ role: "you", text: "Blue " + "a".repeat(7000) },
		{ role: "assistant", text: "Saved the first color." },
		{ role: "you", text: "Green " + "b".repeat(7000) },
	]
	task.messages.push({ role: "you", text: "Earlier " + "c".repeat(7000) }, ...recent)
	const revise = function (historyThrough: number) {
		return beginBuild(state, { ...request, task: task.id, historyThrough }, 4)
	}
	expect(() => revise(2)).toThrow("conversation changed")
	const { job } = revise(task.messages.length)
	expect(job.history).toEqual({ omitted: 3, messages: recent })
})

test("a lost reply across restart cannot duplicate or misdirect an edit, including with an asset field", () => {
	const dir = mkdtempSync(join(tmpdir(), "d3-records-"))
	try {
		const store = storage(dir)
		const { app, data } = build(store.state)
		const alternate = build(store.state, {
			...output,
			fields: [{ name: "done", type: "boolean" }],
			records: [{ done: false }],
		})
		const request = write({ op: "insert", name: "self", values: { asset: "Book", pages: 12 } }, app)
		try {
			writeRecord(store.state.items, request, 3)
			store.save(store.state)
		} finally {
			store.close()
		}
		const reopened = storage(dir)
		try {
			const items = reopened.state.items
			expect(items).toEqual(store.state.items)
			writeRecord(items, request, 4)
			expect(readInputs(items, pathOf(app))[0]?.rows).toEqual(records(data))
			const before = structuredClone(items)
			const invalid = write({ op: "insert", name: "self", values: { pages: false } }, alternate.app)
			expect(() => writeRecord(items, invalid, 5)).toThrow("Invalid record")
			request.write.mutation = { op: "insert", name: "self", values: { asset: "Wrong", pages: 6 } }
			expect(() => writeRecord(items, request, 5)).toThrow("Conflict")
			expect(items).toEqual(before)
		} finally {
			reopened.close()
		}
	} finally {
		rmSync(dir, { recursive: true, force: true })
	}
})

test("independent edits and reviewed code changes survive conflicts, rollback and incompatible revision", () => {
	const state = empty()
	const { app, data } = build(state)
	const [first, second] = records(data)
	if (!first || !second) throw Error("Missing records")
	const revision = build(
		state,
		{
			...output,
			records: [],
			program: { ...output.program, css: "p {color:green}" },
		},
		[],
		app,
	)
	const approval = revision.task.proposal
	if (!approval) throw Error("Missing proposal")
	for (const { id, version } of [first, second]) {
		writeRecord(
			state.items,
			write({ op: "update", id, version, name: "self", values: { pages: 100 } }, app),
			3,
		)
	}
	const stale = write({ op: "remove", id: first.id, version: first.version, name: "self" }, app)
	expect(() => writeRecord(state.items, stale, 4)).toThrow("Conflict")
	expect(app.history).toHaveLength(1)
	const edited = structuredClone(data)
	manageApp(state, { op: "review", task: revision.task.id, proposal: approval.id, apply: true }, 4)
	expect(() => readInputs(state.items, stale.path)).toThrow("changed")
	manageApp(state, { op: "restore", id: app.id, version: 2, from: 1 }, 5)
	expect(() =>
		build(state, { ...output, records: [], fields: [{ name: "other", type: "string" }] }, [], app),
	).toThrow("Incompatible")
	expect(app.history).toHaveLength(3)
	expect(app.history.at(-1)).toEqual(output.program)
	expect(data).toEqual(edited)
	expect(records(data).map((r) => r.values.pages)).toEqual([100, 100])
})

test("discovery, generation and live access keep independent scopes and withhold image pixels", () => {
	const state = empty()
	const { data } = build(state)
	const other = build(state, { ...output, title: "Private", records: [{ asset: "Private notes", pages: 4 }] })
	const images: [string, string] = ["data:image/png;base64,AAAA", "data:image/png;base64,BBBB"]
	change(
		state,
		{ op: "run", prompt: "Check two pictures", request: { via: "sample", example: "compare" }, images },
		1,
		true,
		"",
		"r",
	)
	const pair = state.items.find((i) => i.kind === "resource")
	if (!pair) throw Error("Missing comparison")
	expect(catalog(state.items, [data.id])).toEqual([
		{ number: 1, title: data.title, kind: "data", fields: data.fields },
	])
	const inputs: Reference[] = [
		{ name: "source1", id: data.id, access: "model" },
		{ name: "source2", id: pair.id, access: "read" },
	]
	const { sources } = modelContext(state.items, inputs)
	expect(sources.map((s) => s.records)).toEqual([output.records, []])
	expect(JSON.stringify(sources)).not.toContain("Private")
	expect(JSON.stringify(sources)).not.toContain("data:image")
	const { app } = build(state, { ...output, records: [] }, inputs)
	const live = readInputs(state.items, pathOf(app))
	expect(live.map((input) => input.name)).toEqual(["self", "source2"])
	expect(live[1]?.rows.map((row) => row.values.image)).toEqual(images)
	expect(live[1]?.writable).toBe(false)
	expect(JSON.stringify(live)).not.toContain(other.data.id)
	expect(JSON.stringify(live)).not.toContain("Chapters")
	expect(() =>
		writeRecord(state.items, write({ op: "insert", name: "source1", values: {} }, app), 3),
	).toThrow("denied")
})

test("nested grants never inherit more access than their parents, including after disconnect", () => {
	const state = empty()
	const { app: inner, data } = build(state)
	const reference: Reference = { name: "source1", id: inner.id, access: "view" }
	const read: Reference = { name: "source2", id: data.id, access: "read" }
	const { app: outer } = build(state, output, [reference, read])
	const { app: denied } = build(state, output, [reference])
	expect(JSON.stringify(modelContext(state.items, [reference]))).not.toContain("Chapters")
	expect(readInputs(state.items, pathOf(denied, inner))[0]?.rows).toEqual([])
	expect(readInputs(state.items, pathOf(outer, inner))[0]?.rows).toEqual(records(data))
	const insert = write({ op: "insert", name: "self", values: { asset: "Other", pages: 14 } }, outer, inner)
	expect(() => writeRecord(state.items, insert, 4)).toThrow("denied")
	expect(() => readInputs(state.items, pathOf(outer, outer))).toThrow("circular")
	const sources = structuredClone([inner, data])
	const proposal = function () {
		const changed = { ...output, records: [], program: { ...output.program, css: "p {color:navy}" } }
		const { task } = build(state, changed, outer.bindings, outer)
		if (!task.proposal) throw Error("Missing proposal")
		return { op: "review", task: task.id, proposal: task.proposal.id, apply: true } as const
	}
	manageApp(state, proposal(), 5)
	expect([inner, data]).toEqual(sources)
	const pending = proposal()
	manageApp(state, { op: "unbind", id: outer.id, version: 2, name: read.name, target: data.id }, 6)
	expect(() => manageApp(state, pending, 7)).toThrow("incompatible")
	manageApp(state, { op: "restore", id: outer.id, version: 2, from: 1 }, 8)
	expect(readInputs(state.items, pathOf(outer, inner))[0]?.error).toContain("unavailable")
	expect(() =>
		change(state, { op: "life", id: data.id, action: "delete", revision: "r" }, 5, true, "", "r"),
	).toThrow("dependent")
	expect([inner, data]).toEqual(sources)
})

test("undoing a generated deletion in the original list preserves identities and rejects stale edits", () => {
	const state = empty()
	change(state, { op: "run", prompt: "List", request: { via: "sample", example: "list" } }, 1, true, "", "r")
	const list = state.items.find((i) => i.kind === "resource")
	if (!list) throw Error("Missing list")
	const { app } = build(state, output, [{ id: list.id, access: "edit", name: "source1" }])
	const original = readInputs(state.items, pathOf(app))[1]?.rows
	const first = original?.[0]
	if (!first) throw Error("Missing list item")
	const remove = { op: "remove", name: "source1", version: first.version, id: first.id } as const
	writeRecord(state.items, write(remove, app), 3)
	change(state, { op: "undo", id: list.id, version: 2 }, 4, true, "", "r")
	const restored = readInputs(state.items, pathOf(app))[1]?.rows
	expect(restored?.map((r) => r.id)).toEqual(original?.map((r) => r.id))
	expect(() => writeRecord(state.items, write(remove, app), 5)).toThrow("Conflict")
})

test("overlapping edits conflict while disjoint field patches preserve both changes", () => {
	const state = empty()
	const { app, data } = build(state)
	const first = records(data)[0]
	if (!first) throw Error("Missing record")
	const base = { op: "update", name: "self", id: first.id, version: first.version } as const
	writeRecord(state.items, write({ ...base, values: { pages: 60 } }, app), 3)
	writeRecord(state.items, write({ ...base, values: { asset: "Edited" } }, app), 4)
	const competing = write({ ...base, values: { pages: 72 } }, app)
	expect(() => writeRecord(state.items, competing, 5)).toThrow("Conflict")
	expect(records(data)[0]?.values).toEqual({ pages: 60, asset: "Edited" })
})

test("nested invitations cannot reveal private records or outlive revocation, expiry or reviewed code", () => {
	const state = empty()
	const child = build(state, { ...output, records: [{ asset: "Secret", pages: 42 }] })
	const { app, data } = build(state, output, [
		{ name: "source1", id: child.app.id, access: "view" },
		{ name: "source2", id: child.data.id, access: "edit" },
	])
	const invite = function () {
		const result = change(
			state,
			{
				op: "share",
				mode: "application",
				id: app.id,
				version: 1,
				recipient: "Reader",
				selected: [],
				hours: 1,
				revision: "r",
				permissions: [
					{ id: child.app.id, access: "view" },
					{ id: data.id, access: "read" },
				],
			},
			3,
			true,
			"",
			"r",
		)
		const id = state.shares.at(-1)?.id
		const code = result.code
		if (!id || !code) throw Error("No invitation")
		return (now = 4) => guestGrant(state, id, code, now)
	}
	const reader = invite()
	const other = invite()
	const share = reader()
	const nested = readInputs(state.items, pathOf(app, child.app), share)
	expect(nested[0]?.error).toBeTruthy()
	expect(
		JSON.stringify([sharedView(state, share), nested, readInputs(state.items, pathOf(app), share)]),
	).not.toContain("Secret")
	expect(() => readInputs(state.items, pathOf(child.app), share)).toThrow("outside")
	const insert = write({ op: "insert", name: "self", values: { asset: "Denied", pages: 5 } }, app)
	expect(() => writeRecord(state.items, insert, 4, share)).toThrow("denied")
	expect(() => reader(share.expires)).toThrow("expired")
	change(state, { op: "revoke", id: share.id }, 5, true, "", "r")
	expect(() => reader()).toThrow("revoked")
	expect(other().item).toBe(app.id)
	manageApp(state, { op: "restore", id: child.app.id, from: 1, version: 1 }, 6)
	maintain(state, 6)
	expect(() => other(7)).toThrow("revoked")
})

test("a preferred view shares all rows without inheriting private inputs or changing legacy invitations", () => {
	const state = empty()
	const { data: privateData } = build(state, { ...output, records: [{ asset: "Confidential", pages: 8 }] })
	const binding = { id: privateData.id, name: "source1", access: "edit" } as const
	const checklist = { ...output.program, js: "d3.read('self').filter(row => row.values.pages > 20)" }
	const { app, data } = build(state, { ...output, program: checklist }, [binding])
	const invitation = change(
		state,
		{
			op: "share",
			mode: "application",
			id: app.id,
			version: 1,
			recipient: "Reader",
			selected: [],
			hours: 1,
			revision: "r",
			permissions: [{ id: data.id, access: "read" }],
		},
		3,
		true,
		"",
		"r",
	)
	const share = state.shares[0]
	if (!share || !invitation.code) throw Error("Missing invitation")
	const request = {
		op: "build",
		model: "local",
		prompt: "Board",
		revision: "r",
		personalFor: app.id,
	} as const
	const create = function (target?: Application) {
		const { job } = beginBuild(state, { ...request, references: [], app: target?.id }, 4)
		const task = state.items.find((i) => i.id === job.id)
		if (task?.kind !== "task") throw Error("Missing task")
		expect(job.sources.map((s) => s.records)).toEqual([output.records])
		expect(job.previous?.program).toEqual(target?.history[0])
		const program = { ...output.program, html: target ? "<h1>Revised</h1>" : "<h1>Board</h1>" }
		finishBuild(state, task, job, { ...output, title: "Board", records: [], program }, 5)
		return task
	}
	const extra = beginBuild(state, { ...request, references: [{ ...binding, access: "read" }] }, 4)
	expect(extra.job.sources.map((source) => [source.name, source.access])).toEqual([
		["self", "edit"],
		["source1", "read"],
	])
	const id = create().messages.at(-1)?.resource
	const board = state.items.find((i) => i.id === id)
	if (board?.kind !== "application") throw Error("Missing board")
	manageApp(state, { op: "preferView", id: app.id, view: board.id }, 6)
	const revision = create(board)
	if (!revision.proposal) throw Error("Missing revision")
	manageApp(state, { op: "review", proposal: revision.proposal.id, task: revision.id, apply: true }, 7)
	maintain(state, 7)
	const saved = stateSchema.parse(JSON.parse(JSON.stringify(state)))
	const root = saved.items.find((i) => i.id === app.id)
	expect(root).toMatchObject({ preferredView: board.id, bindings: [binding], history: [checklist] })
	expect(board.history).toHaveLength(2)
	const guest = guestGrant(saved, share.id, invitation.code, 8)
	expect(() => readInputs(saved.items, pathOf(board), guest)).toThrow("outside")
	const inputs = readInputs(saved.items, pathOf(board))
	expect(inputs.map((input) => input.name)).toEqual(["self"])
	const row = inputs[0]?.rows[1]
	if (!row) throw Error("Missing hidden row")
	const edit = {
		op: "update",
		name: "self",
		id: row.id,
		version: row.version,
		values: { pages: 60 },
	} as const
	expect(() => writeRecord(saved.items, write(edit, app), 8, guest)).toThrow("denied")
	writeRecord(saved.items, write(edit, board), 8)
	const shared = readInputs(saved.items, pathOf(app), guest)
	expect(shared[0]?.rows[1]?.values.pages).toBe(60)
	expect(shared[1]?.rows).toEqual([])
})
