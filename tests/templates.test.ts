import { test, expect } from "bun:test"
import { createApplication } from "../src/app-domain"
import { Denied, records } from "../src/bindings"
import { change, maintain } from "../src/domain"
import { serveInvitations, visit } from "../src/guest-host"
import { visitResult } from "../src/guest-protocol"
import { applyData, capture, decodeSnapshot, wireSchema } from "../src/peer-state"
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

test("a private trial survives sync and recovery without publishing the chat or adopting examples", () => {
	const state = workspace()
	const template = starterTemplates.find((t) => t.design.title === "Grocery Lists")
	if (!template) throw Error("Missing grocery starter")
	const viewer = invite(state, "workspace", "view")
	const trial = trialFor(template)
	const sample = trial.examples.find((r) => r.values.name === "Milk")
	if (!sample) throw Error("Missing example")
	const edited = editTrial(trial, "examples", { op: "update", name: "items", id: sample.id, version: 1, values: { checked: true } })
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
	expect(draft.design.program.js).toBe(starter.design.program.js)
	expect(JSON.stringify(draft)).not.toContain("Private details")
	const changed = editTrial(draft, "setup", { op: "insert", name: "self", values: { title: "Weekly" } })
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
