import { test, expect } from "bun:test"
import { createApplication } from "../src/app-domain"
import { Denied, records } from "../src/bindings"
import { change, maintain } from "../src/domain"
import { serveInvitations, visit } from "../src/guest-host"
import { visitResult } from "../src/guest-protocol"
import { applyData, capture, conflicts, decodeSnapshot, reconcile, wireSchema } from "../src/peer-state"
import { ownerActionBase, ownerActionSchema, projectOwnerAction } from "../src/owner-protocol"
import { writeSource } from "../src/records"
import { restoreOwner } from "../src/recovery"
import { isRoot } from "../src/resource-views"
import { stateSchema, actionSchema, type State, type Action, type Invitation, type Task } from "../src/shared"
import { draftFromApp } from "../src/template-author"
import { starterTemplates } from "../src/template-starters"
import { editTrial, trialFor } from "../src/templates"

const workspace = function (): State {
	return { items: [], shares: [], policy: {}, presets: [], devices: [], detailed: false }
}
const act = function (state: State, action: Action) {
	const output = change(state, actionSchema.parse(action), 10, true, "", "current")
	maintain(state, 10)
	return output
}
const invite = function (state: State, scope: Invitation["scope"], access: Invitation["access"], target?: string) {
	const grant = serveInvitations(state, {
		op: "issue", scope, access, name: "Guest", target, conversations: scope === "workspace",
	}, (fn) => fn(state)).issued
	if (!grant) throw Error("Missing guest invitation")
	return { device: crypto.randomUUID(), invite: grant.id, code: grant.code }
}

test("retries on disconnected desktops converge on one app and dataset for each owner and guest creation", () => {
	const template = starterTemplates.find(t => t.design.title === "Grocery Lists")
	if (!template) throw Error("Missing related entries template")
	const initial = workspace()
	const guest = invite(initial, "workspace", "edit")
	visit(initial, guest, fn => fn(initial))
	const draft = editTrial(trialFor(template), "entries", { op: "insert", name: "self", values: { title: "Weekend" } })
	const action = { op: "useTemplate", draft, revision: "current" } as const
	const request = ownerActionSchema.parse({
		action, base: ownerActionBase(initial, action),
		operation: crypto.randomUUID(), workspaceId: crypto.randomUUID(), deviceId: crypto.randomUUID(), checkpoint: crypto.randomUUID(),
	})
	const edits = [
		{ operation: crypto.randomUUID(), action: { op: "useTemplate", id: template.id, version: template.version, stamp: template.stamp } },
		{ operation: crypto.randomUUID(), action: { op: "create", definition: {
			title: "Journal", fields: [{ name: "entry", type: "string" }], records: [{ entry: "First" }],
			program: { html: "", css: "", js: "void 0" },
		} } },
	]
	const base = capture(initial, {}, crypto.randomUUID())
	const deliver = function (time: number, online: boolean, complete = false) {
		const state = structuredClone(initial)
		if (online) act(state, action)
		else projectOwnerAction(state, request, time)
		for (const edit of edits) visit(state, { device: guest.device, invite: guest.invite, edit }, fn => fn(state))
		// Force differing receipt times even when both deliveries run in the same millisecond.
		for (const item of state.items) item.updated = time
		const desktop = crypto.randomUUID()
		const created = capture(state, base.ledger, desktop)
		if (!complete) return created
		const app = state.items.find(item => item.id === draft.trial)
		const data = app?.kind === "application" && state.items.find(item => item.id === app.data)
		const row = data && data.kind === "data" && records(data)[0]
		if (!row || !data || data.kind !== "data") throw Error("Lost new trial record")
		writeSource(data, crypto.randomUUID(), {
			op: "update", name: "self", id: row.id, version: row.version, values: { complete: true },
		}, time + 1, data.id)
		return capture(state, created.ledger, desktop)
	}
	const left = deliver(1, true)
	const right = deliver(2, false, true)
	expect(conflicts(reconcile(left, deliver(3, true)))).toEqual([])
	expect(conflicts(reconcile(deliver(4, false), right))).toEqual([])
	const result = reconcile(left, right)
	expect(conflicts(result)).toEqual([])
	const state = workspace()
	applyData(state, result.data)
	expect(state.items.filter(isRoot)).toHaveLength(3)
	expect(state.items.filter(item => item.kind === "data")).toHaveLength(3)
	const rows = state.items.flatMap(item => item.kind === "data" ? records(item).map(row => row.values) : [])
	expect(rows).toContainEqual({ entry: "First" })
	expect(rows).toContainEqual({ title: "Weekend", complete: true })
})

test("a lost trial reply cannot discard a replacement or an intentional undo made before the first sync", () => {
	const starter = starterTemplates.find(t => t.design.title === "To-do List")
	if (!starter) throw Error("Missing starter")
	const trial = trialFor(starter)
	const entry = function (task: string) {
		return editTrial(trial, "entries", { op: "insert", name: "self", values: { task, done: false } })
	}
	const original = entry("Weekend")
	const deliver = function (draft: typeof original, edits: string[], remove = false) {
		const state = workspace()
		act(state, { op: "useTemplate", draft, revision: "current" })
		const data = state.items.find(item => item.kind === "data")
		const row = data && records(data)[0]
		if (!data || !row) throw Error("Missing trial record")
		for (const [i, task] of edits.entries()) writeSource(data, crypto.randomUUID(), {
			op: "update", name: "self", id: row.id, version: i + 1, values: { task },
		}, 20 + i, data.id)
		if (remove) writeSource(data, crypto.randomUUID(), {
			op: "remove", name: "self", id: row.id, version: edits.length + 1,
		}, 30, data.id)
		return capture(state, {}, crypto.randomUUID())
	}
	const deleted = deliver(original, [], true)
	const replaced = deliver(entry("Replacement"), [])
	const undone = deliver(original, ["Work", "Weekend"])
	const renamed = deliver(original, ["Holiday"])
	const choices = function (a: typeof deleted, b: typeof deleted) {
		const [conflict] = conflicts(reconcile(a, b))
		expect(conflict?.choices).toHaveLength(2)
		return conflict?.choices.join(" ")
	}
	expect(choices(deleted, replaced)).toContain("Replacement")
	expect(choices(undone, deleted)).toContain("Weekend")
	expect(choices(renamed, undone)).toContain("Weekend")
	expect(choices(undone, renamed)).toContain("Holiday")
})

test("a private trial survives sync and recovery without publishing the chat or adopting examples", () => {
	const state = workspace()
	const template = starterTemplates.find((t) => t.design.title === "Grocery Lists")
	if (!template) throw Error("Missing grocery starter")
	const viewer = invite(state, "workspace", "view")
	const trial = trialFor(template)
	const sample = trial.examples.find((r) => r.values.name === "Milk")
	if (!sample) throw Error("Missing example")
	const edited = editTrial(trial, "examples", { op: "update", name: "items", id: sample.id, version: 1, values: { checked: true } })
	expect(edited.exampleChanges).toContain(sample.id)
	expect(trialFor(template).examples.find((r) => r.id === sample.id)?.values.checked).toBeFalse()
	const trip = editTrial(edited, "entries", { op: "insert", name: "self", values: { title: "Weekend" } })
	const original = trip.entries[0]
	if (!original) throw Error("Missing new list")
	const add = (list: string) => editTrial(trip, "entries", { op: "insert", name: "items", values: { name: "Bread", list } })
	expect(() => add(String(sample.values.list))).toThrow(Denied)
	const changed = add(original.id)
	const task = crypto.randomUUID()
	state.items.push({
		id: task, kind: "task", updated: 1, status: "finished", title: "Private trial", life: { pinned: false },
		templateDraft: edited, previousDraft: trial, messages: [{ role: "you", text: "Private details" }], activity: [],
	})
	const edit = crypto.randomUUID()
	const save = { op: "updateTemplateDraft", task, draft: changed, edit } as const
	state.policy = { archiveDays: 0, deleteDays: 1 }
	act(state, { op: "life", id: task, action: "archive" })
	expect(state.items.find(i => i.id === task)?.life.deleteAt).toBeDefined()
	act(state, save)
	expect(state.items.find(i => i.id === task)?.life).toEqual({ pinned: false })
	expect(() => act(state, { ...save, draft: edited, edit: crypto.randomUUID() })).toThrow(Denied)
	expect(() => act(state, { op: "useTemplate", task, draft: edited, revision: "current" })).toThrow(Denied)
	expect(() => act(state, { op: "undoTemplate", task, revision: "current" })).toThrow(Denied)
	const draft = { ...changed, edit }
	act(state, { op: "life", id: task, action: "settle" })
	const snapshot = capture(state, {}, crypto.randomUUID())
	const peer = stateSchema.parse({ ...state, items: [] })
	applyData(peer, decodeSnapshot(wireSchema.parse({ ledger: snapshot.ledger, values: [...snapshot.data.values()] })).data)
	const before = visit(peer, { ...viewer, reads: [{ key: "chat:" + task }] }, (f) => f(peer))
	expect(before.contents).toEqual([])
	expect(before.catalog).toEqual([])
	const restored = workspace()
	restoreOwner(restored, {
		workspaceId: crypto.randomUUID(), checkpoint: crypto.randomUUID(), revision: "current",
		items: peer.items, settings: false, policy: {}, presets: [], detailed: false,
	})
	const recovered = restored.items.find((i) => i.kind === "task")
	expect(recovered?.templateDraft?.trial).not.toBe(draft.trial)
	expect(recovered?.templateDraft?.entries).toEqual(draft.entries)
	const adoption = { op: "useTemplate", task, draft, revision: "current" } as const
	const { open } = act(peer, adoption)
	expect(() => act(peer, adoption)).toThrow(Denied)
	act(peer, { op: "life", id: task, action: "delete", revision: "current" })
	const result = stateSchema.parse(peer)
	expect(result.items.filter(isRoot)).toHaveLength(1)
	const data = result.items.find((i) => i.kind === "data")
	if (!data) throw Error("Missing independent data")
	const rows = records(data)
	expect(rows).toHaveLength(2)
	expect(rows[0]?.values.title).toBe("Weekend")
	expect(rows[0]?.id).not.toBe(original.id)
	expect(rows[1]?.values).toMatchObject({ name: "Bread", list: rows[0]?.id })
	const after = visit(result, { ...viewer, reads: [{ key: "view:" + open }] }, (f) => f(result))
	expect(JSON.stringify(after)).not.toContain("Private")
	expect(after.contents[0]?.inputs.map((i) => i.rows.length)).toEqual([1, 1])
})

test("only saving the reviewed authoring draft completes a template request, even across chats", () => {
	const state = workspace()
	const starter = starterTemplates.find(t => t.design.title === "Grocery Lists")
	if (!starter) throw Error("Missing grocery starter")
	const { open } = act(state, { op: "useTemplate", draft: trialFor(starter), revision: "current" })
	const app = state.items.find(i => i.id === open)
	if (app?.kind !== "application") throw Error("Missing starter app")
	const current = app.history.at(-1)
	if (!current) throw Error("Missing app program")
	current.css += "body::after{content:'Private details'}"
	const origin = { task: crypto.randomUUID(), step: crypto.randomUUID() }
	const request: Task = {
		kind: "task", id: origin.task, title: "Make a template", life: { pinned: false }, status: "finished",
		updated: 2, messages: [], activity: [],
		steps: [{ id: origin.step, kind: "template", status: "pending", target: app.id, request: "Make a template" }],
	}
	state.items.push(request)
	const draft = { ...draftFromApp(state.items, app, "ShoppingCart"), origin }
	expect(JSON.stringify(draft)).not.toContain("Private details")
	const changed = editTrial(draft, "setup", { op: "insert", name: "self", values: { title: "Weekly", complete: false } })
	const task = crypto.randomUUID()
	state.items.push({ ...request, steps: [], activity: [], id: task, templateDraft: changed, previousDraft: draft })
	const save = { op: "saveTemplate", task, draft: changed, revision: "current" } as const
	expect(() => act(state, { ...save, draft: { ...changed, design: { ...changed.design, title: app.id } } })).toThrow(Denied)
	expect(request.steps?.[0]?.status).toBe("pending")
	const cancelled = structuredClone(state)
	act(cancelled, { op: "decideStep", ...origin, apply: false, revision: "current" })
	expect(() => act(cancelled, save)).toThrow(Denied)
	expect(cancelled.templates ?? []).toHaveLength(0)
	act(state, save)
	expect(request.steps?.[0]?.status).toBe("done")
	expect(state.templates?.[0]?.design.setup?.[0]?.values).toMatchObject({ title: "Weekly", complete: false })
	expect(JSON.stringify(state.templates)).not.toContain(origin.task)
})

test("template snapshots isolate personal data, code and connections and recheck targeted grants", () => {
	const state = workspace()
	const shared = invite(state, "workspace", "view")
	const editor = invite(state, "workspace", "edit")
	const program = { html: "Private label", css: "", js: "console.log('Private note')" }
	const fields = [{ name: "name", type: "string" as const, default: "Private default" }]
	const records = [{ name: "Private entry" }]
	const source = createApplication(state, { title: "Journal", program, fields, records }, 1)
	const connected = createApplication(state, { title: "Class", program, fields, records }, 2,
		[{ id: source.id, name: "source1", access: "view" }])
	createApplication(state, { title: "Summary", program, fields, records: [] }, 3, [], connected.id)
	const appOnly = invite(state, "resource", "view", connected.id)
	const draft = draftFromApp(state.items, connected, "BookOpen")
	const examples = draft.examples.map(row => ({ ...row, file: { name: "Private.txt", url: "data:text/plain;base64,SGk=" } }))
	expect(() => act(state, { op: "saveTemplate", draft: { ...draft, examples }, revision: "current" })).toThrow()
	act(state, { op: "saveTemplate", draft, revision: "current" })
	const template = state.templates?.[0]
	if (!template) throw Error("Missing snapshot")
	const saved = JSON.stringify(template)
	for (const text of ["Private", source.id, connected.id]) expect(saved).not.toContain(text)
	expect(template.design.views).toHaveLength(1)
	const key = "template:" + template.id
	const direct = invite(state, "template", "edit", template.id)
	const read = (auth: typeof direct) => visitResult.parse(visit(state, {
		...auth, reads: [{ key }, { key: "view:" + connected.id }],
	}, (f) => f(state)))
	expect(read(shared).contents.find((c) => c.key === key)?.template).toEqual(template)
	expect(read(appOnly).catalog.some((e) => e.key === key)).toBeFalse()
	const restricted = read(direct)
	expect(restricted.catalog.map((r) => r.key)).toEqual([key])
	expect(JSON.stringify(restricted)).not.toContain("Private")
	const stale = trialFor(template)
	const first = act(state, { op: "useTemplate", draft: trialFor(template), revision: "current" }).open
	const update = { op: "editTemplate", ...template, design: { ...template.design, title: "School" } }
	const edit = (auth: typeof shared, action: object) =>
		visit(state, { ...auth, edit: { operation: crypto.randomUUID(), action } }, (f) => f(state))
	expect(() => edit(shared, update)).toThrow(Denied)
	expect(() => edit(direct, { op: "useTemplate", id: template.id, version: 1, stamp: template.stamp })).toThrow(Denied)
	serveInvitations(state, { op: "revoke", id: direct.invite }, (f) => f(state))
	expect(() => edit(direct, update)).toThrow(Denied)
	edit(editor, update)
	expect(() => act(state, { op: "useTemplate", draft: stale, revision: "current" })).toThrow(Denied)
	const latest = state.templates?.[0]
	if (!latest) throw Error("Missing updated template")
	act(state, { op: "life", id: connected.id, action: "delete", revision: "current" })
	const second = act(state, { op: "useTemplate", draft: trialFor(latest), revision: "current" }).open
	act(state, { op: "removeTemplate", id: latest.id, version: latest.version, stamp: latest.stamp, revision: "current" })
	expect(read(shared).catalog.some((e) => e.key === key)).toBeFalse()
	expect(state.items.find((item) => item.id === first)).toMatchObject({ title: "Class", bindings: [] })
	expect(state.items.find((item) => item.id === second)).toMatchObject({ title: "School", bindings: [] })
})
