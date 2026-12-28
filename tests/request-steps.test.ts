import { expect, test } from "bun:test"
import { beginBuild, createApplication, finishBuild } from "../src/app-domain"
import { conversationApp, conversationApps } from "../src/conversation"
import { change, Denied, finish, maintain } from "../src/domain"
import { section } from "../src/lifecycle"
import { combineWorkspaces } from "../src/peer-join"
import { readInputs, writeRecord } from "../src/records"
import { currentContext, currentContexts, requestView } from "../src/request-context"
import { planSteps } from "../src/request-steps"
import { isRoot } from "../src/resource-views"
import { actionSchema, stateSchema, type Action, type State, type Task } from "../src/shared"
import { adoptDesign } from "../src/template-domain"
import { starterTemplates } from "../src/template-starters"

const workspace = function (): State {
	return { items: [], devices: [], shares: [], presets: [], detailed: false, policy: {} }
}
const act = function (state: State, action: Action) {
	const now = Math.max(10, ...state.items.map(item => item.updated))
	const result = change(state, actionSchema.parse(action), now, true, "", "current")
	maintain(state, now)
	return result
}
const conversation = function (state: State, id: string) {
	const task = state.items.find(i => i.id === id)
	if (task?.kind !== "task") throw Error("Missing conversation")
	return task
}
// Only the model's choice is simulated. Exercise the same reviewed context,
// proposal preparation, persisted decisions and completion checks as the host.
const ask = function (state: State, ids: string[], prompt: string, prior?: Task) {
	const { job } = act(state, {
		op: "run", task: prior?.id, prompt, revision: "current",
		request: { via: "ollama", model: "fixture", permission: "once", historyThrough: prior?.messages.length },
		contexts: ids.map(id => ({ id, version: 1, records: true })),
	})
	if (!job || !("requestIndex" in job) || !job.apps) throw Error("Missing app context")
	const { apps } = job
	const task = conversation(state, job.id)
	const propose = function (parts: Parameters<typeof planSteps>[2]) {
		const now = task.updated + 1
		const steps = planSteps(state.items, apps, parts, now)
		finish(state, task, { reply: "Review these changes.", title: "Shopping", steps, fulfilled: true }, now)
		maintain(state, now)
		return steps
	}
	return { task, propose, job }
}
const program = { js: "d3.read('self')", html: "", css: "" }
const fields = [{ name: "label", type: "string" as const }, { name: "done", type: "boolean" as const }]
const checklist = function (state: State, title: string) {
	return createApplication(state, { title, program, fields, records: [{ label: "Milk", done: false }] }, 1)
}
const checkMilk = function (target: number) {
	return {
		kind: "records" as const, target, request: "Check off milk",
		changes: [{ op: "update" as const, record: 1, cells: [{ field: "done", value: true }] }],
	}
}
const inputs = function (state: State, id: string, name = "self") {
	const input = readInputs(state.items, [{ id, version: 1 }]).find(i => i.name === name)
	if (!input || input.error) throw Error("Missing records")
	return input.rows
}

test("a reviewed trip and second view share checkmarks, then a reply resumes with current entries", () => {
	const initial = workspace()
	const grocery = starterTemplates.find(t => t.design.title === "Grocery Lists")
	if (!grocery) throw Error("Missing starter")
	const id = adoptDesign(initial, grocery.design, [
		{ id: crypto.randomUUID(), version: 1, values: { title: "Last week", complete: true } },
	], 1, crypto.randomUUID())
	act(initial, { op: "setHome", id, view: id })
	const { task: original, propose } = ask(initial, [id], "Start a barbecue trip with corn and buns. Add an aisle view too.")
	const [trip, view] = propose([
		{ kind: "records", request: "Create barbecue trip", target: 1, changes: [
			{ op: "update", record: 0, collection: "self", cells: [{ field: "title", value: "Barbecue" }] },
		] },
		{ kind: "records", request: "Add the items", target: 1, changes: [
			...["Corn", "Buns"].map(name => ({ op: "insert" as const, collection: "items", cells: [
				{ field: "list", value: 2 }, { field: "name", value: name },
			] })),
		] },
		{ kind: "view", target: 1, request: "Shop by aisle" },
	])
	if (!trip || !view) throw Error("Missing plan")
	const previous = inputs(initial, id)
	expect(previous).toHaveLength(1)
	const state = stateSchema.parse(initial)
	const task = conversation(state, original.id)
	expect(section(task.life, 11)).toBe("active")
	expect(() => act(state, { op: "life", id: task.id, action: "settle" })).toThrow("pending")
	const apply = { op: "decideStep", step: trip.id, task: task.id, apply: true, revision: "current" } as const
	act(state, apply)
	expect(() => act(state, apply)).toThrow(Denied)
	const trips = inputs(state, id)
	expect(trips).toHaveLength(2)
	expect(trips[0]).toEqual(previous[0])
	expect(inputs(state, id, "items").map(r => r.values.list)).toEqual([trips[1]?.id, trips[1]?.id])
	expect(section(task.life, 12)).toBe("active")
	const build = beginBuild(state, {
		op: "build", step: view.id, task: task.id, personalFor: id, references: [], revision: "current",
		prompt: view.request, model: "fixture", historyThrough: task.messages.length,
	}, 12)
	finishBuild(state, task, build.job, {
		title: "By aisle", fields: grocery.design.fields, records: [], program: { ...program, js: "d3.read('items')" },
		reply: "Added By aisle.",
	}, 13)
	maintain(state, 13)
	expect(section(task.life, 13)).toBe("settled")
	expect(task.unread).toBeTrue()
	expect(state.items.filter(isRoot)).toHaveLength(1)
	expect(state.home).toEqual({ resourceId: id, viewId: id })
	const alternate = task.messages.at(-1)?.resource
	if (!alternate || alternate === id) throw Error("Missing alternate view")
	const buns = inputs(state, alternate, "items").find(row => row.values.name === "Buns")
	if (!buns) throw Error("Missing buns")
	writeRecord(state.items, { path: [{ id: alternate, version: 1 }], write: {
		operation: crypto.randomUUID(), mutation: {
			op: "update", id: buns.id, version: buns.version, name: "items", values: { checked: true },
		},
	} }, 14)
	const entries = inputs(state, id, "items")
	expect(entries.find(row => row.id === buns.id)?.values.checked).toBeTrue()
	const { job, task: continued } = ask(state, [id], "What's left?", task)
	expect(continued.id).toBe(task.id)
	expect(section(continued.life, 15)).toBe("active")
	expect(job.history?.messages.at(-1)?.text).toBe("Added By aisle.")
	expect(JSON.stringify(job.apps?.[0]?.input)).not.toContain(buns.id)
	expect(job.apps?.[0]?.input).toMatchObject({ records: expect.arrayContaining([
		expect.objectContaining({ values: expect.objectContaining({ checked: true, list: 2 }) }),
	]) })
	finish(state, continued, { title: "Shopping", reply: "Just corn.", answer: true, fulfilled: true }, 15)
	maintain(state, 15)
	const reopened = stateSchema.parse(state)
	expect(section(conversation(reopened, task.id).life, 16)).toBe("settled")
	expect(inputs(reopened, id, "items")).toEqual(entries)
	expect(inputs(reopened, alternate, "items")).toEqual(entries)
})

test("clarification keeps the original instruction but only the chosen app remains approved", () => {
	const state = workspace()
	const first = checklist(state, "Home groceries")
	const second = checklist(state, "Office groceries")
	const prompt = "Check off milk"
	const { task } = ask(state, [first.id, second.id], prompt)
	const question = "Home or office?"
	finish(state, task, { title: "Shopping", reply: question, clarify: true, fulfilled: true }, 11)
	maintain(state, 11)
	expect(section(task.life, 11)).toBe("active")
	expect(currentContexts(task)).toEqual([first.id, second.id])
	const { job, propose } = ask(state, [second.id], "Office", task)
	expect(job.history?.messages).toEqual([{ role: "you", text: prompt }, { role: "assistant", text: question }])
	expect(job.apps?.map(app => app.ref.id)).toEqual([second.id])
	const [milk, stale] = propose([checkMilk(1), checkMilk(2)])
	if (!milk || !stale) throw Error("Missing steps")
	expect(stale.status).toBe("failed")
	act(state, { op: "decideStep", task: task.id, step: milk.id, apply: true, revision: "current" })
	expect(inputs(state, first.id)[0]?.values.done).toBeFalse()
	expect(inputs(state, second.id)[0]?.values.done).toBeTrue()
	expect(section(task.life, 13)).toBe("active")
	const reopened = stateSchema.parse(state)
	const continued = conversation(reopened, task.id)
	expect(currentContexts(continued)).toEqual([second.id])
	const detached = act(reopened, {
		op: "run", task: task.id, prompt: "Explain pasteurization.", contexts: [],
		request: { via: "ollama", model: "fixture", permission: "once" },
	}).job
	if (!detached || !("requestIndex" in detached)) throw Error("Missing fresh question")
	expect(detached.apps).toEqual([])
	expect(detached.revisionTarget).toBeUndefined()
	expect(detached.history).toBeUndefined()
	finish(reopened, continued, { title: "Milk", reply: "Heating milk...", answer: true }, 14)
	expect(currentContexts(continued)).toEqual([])
	expect(conversationApps(reopened.items, continued)).toEqual([first.id, second.id])
})

test("a stale second edit and a discarded revision cannot undo an approved edit or settle the bundle", () => {
	const state = workspace()
	const first = checklist(state, "Groceries")
	const second = checklist(state, "Pantry")
	const peer = structuredClone(state)
	const rename = function (workspace: State, label: string, now: number) {
		const row = inputs(workspace, second.id)[0]
		if (!row) throw Error("Missing pantry entry")
		writeRecord(workspace.items, { path: [{ id: second.id, version: 1 }], write: {
			operation: crypto.randomUUID(), mutation: {
				op: "update", id: row.id, version: row.version, name: "self", values: { label },
			},
		} }, now)
	}
	// Disconnected desktops can each produce a different version 2.
	rename(state, "Whole milk", 2)
	rename(peer, "Oats", 2)
	const { task, propose } = ask(state, [first.id, second.id], "Check off milk in both apps and make Groceries larger.")
	const [milk, pantry, revision] = propose([
		checkMilk(1), checkMilk(2),
		{ kind: "revise", target: 1, request: "Larger text" },
	])
	if (!milk || !pantry || !revision) throw Error("Missing bundle")
	expect(conversationApps(state.items, task)).toEqual([first.id, second.id])
	const decide = function (step: string, apply = true, workspace = state) {
		return act(workspace, { op: "decideStep", step, task: task.id, apply, revision: "current" })
	}
	decide(milk.id)
	peer.items.push(structuredClone(task))
	expect(() => decide(pantry.id, true, peer)).toThrow(Denied)
	expect(inputs(peer, second.id)[0]?.values).toEqual({ label: "Oats", done: false })
	rename(state, "Oats", 12)
	expect(() => decide(pantry.id)).toThrow(Denied)
	expect(inputs(state, second.id)[0]?.values).toEqual({ label: "Oats", done: false })
	decide(pantry.id, false)
	const request = {
		op: "build" as const, task: task.id, step: revision.id, model: "fixture",
		prompt: revision.request, references: [], revision: "current",
	}
	expect(() => beginBuild(state, { ...request, app: second.id }, 13)).toThrow(Denied)
	const { job } = beginBuild(state, { ...request, app: first.id }, 13)
	finishBuild(state, task, job, {
		title: first.title, program: { ...program, css: "body{font-size:22px}" }, fields, records: [], reply: "Larger text",
	}, 14)
	maintain(state, 14)
	if (!task.proposal) throw Error("Expected a staged revision")
	expect(first.history).toHaveLength(1)
	expect(() => act(state, { op: "life", action: "archive", id: task.id })).toThrow("pending")
	act(state, { op: "review", task: task.id, proposal: task.proposal.id, apply: false, revision: "current" })
	expect(task.steps?.map(step => step.status)).toEqual(["done", "declined", "declined"])
	expect(first.history).toHaveLength(1)
	expect(inputs(state, first.id)[0]?.values.done).toBeTrue()
	expect(state.items.filter(i => i.kind === "task")).toHaveLength(1)
	expect(section(task.life, 15)).toBe("active")
	act(state, { op: "life", action: "settle", id: task.id })
	expect(section(task.life, 16)).toBe("settled")
})

test("deleting the latest target ends its reviews without redirecting the conversation to an older app", () => {
	const state = workspace()
	const first = checklist(state, "Home")
	const second = checklist(state, "Office")
	const detached = structuredClone(state)
	const { task, propose } = ask(state, [first.id, second.id], "Make Office larger and check off milk there.")
	const [revision] = propose([{ kind: "revise", target: 2, request: "Larger text" }, checkMilk(2)])
	if (!revision) throw Error("Missing revision")
	const { job } = beginBuild(state, {
		op: "build", task: task.id, step: revision.id, model: "fixture", app: second.id,
		prompt: revision.request, references: [], revision: "current",
	}, 12)
	finishBuild(state, task, job, {
		title: second.title, program: { ...program, css: "body{font-size:22px}" }, fields, records: [], reply: "Larger text",
	}, 13)
	maintain(state, 13)
	expect(task.steps?.map(step => step.status)).toEqual(["review", "pending"])
	act(state, { op: "life", id: second.id, action: "delete", revision: "current" })
	expect(task.proposal).toBeUndefined()
	expect(task.steps?.map(step => step.status)).toEqual(["failed", "failed"])
	expect(task.steps?.some(step => step.edits)).toBeFalse()
	expect(currentContext(task)).toBe(second.id)
	expect(conversationApp(state.items, task)).toBeUndefined()
	expect(section(task.life, 14)).toBe("active")
	act(state, { op: "life", id: task.id, action: "settle" })
	act(state, { op: "life", id: first.id, action: "delete", revision: "current" })
	expect(task.source).toBe(first.id)
	combineWorkspaces(detached, stateSchema.parse(state))
	const imported = conversation(detached, task.id)
	const latest = currentContext(imported)
	if (!imported.source || !latest) throw Error("Missing context history")
	expect(latest).not.toBe(imported.source)
	expect(imported.messages[0]?.contexts).toEqual([imported.source, latest])
	expect(requestView(detached.items, imported.source)).toBeUndefined()
	expect(requestView(detached.items, latest)).toBeUndefined()
})

test("an import needs a separate approval and creates a new destination without changing the source", () => {
	const state = workspace()
	const source = checklist(state, "Groceries")
	const { task, propose } = ask(state, [source.id], "Use groceries to start a separate pantry inventory.")
	const [copy] = propose([{ kind: "import", target: 1, request: "Create Pantry from Groceries" }])
	if (!copy) throw Error("Missing import")
	const { job } = beginBuild(state, {
		op: "build", app: source.id, model: "fixture", prompt: copy.request, references: [],
		task: task.id, step: copy.id, revision: "current",
	}, 12)
	const answer = { title: "Pantry", fields, records: [], program, reply: "Review Pantry." }
	expect(() => finishBuild(state, task, job, { ...answer, change: { mode: "revise" } }, 13)).toThrow(Denied)
	finishBuild(state, task, job, { ...answer, change: { mode: "copy" } }, 13)
	maintain(state, 13)
	if (!task.proposal) throw Error("Missing review")
	expect(section(task.life, 13)).toBe("active")
	expect(state.items.filter(isRoot)).toHaveLength(1)
	const review = { op: "review", task: task.id, proposal: task.proposal.id, apply: true, revision: "current" } as const
	act(state, review)
	expect(() => act(state, review)).toThrow(Denied)
	const pantry = state.items.filter(isRoot).find(app => app.id !== source.id)
	if (!pantry) throw Error("Expected a separate pantry")
	const copied = inputs(state, pantry.id)[0]
	if (!copied) throw Error("Missing copied entry")
	expect(copied.id).not.toBe(inputs(state, source.id)[0]?.id)
	writeRecord(state.items, { path: [{ id: pantry.id, version: 1 }], write: {
		operation: crypto.randomUUID(), mutation: {
			op: "update", id: copied.id, version: copied.version, name: "self", values: { label: "Oat milk" },
		},
	} }, 15)
	expect(inputs(state, source.id)[0]?.values.label).toBe("Milk")
	expect(section(task.life, 15)).toBe("settled")
	expect(conversationApps(state.items, task)).toEqual([source.id, pantry.id])
})
