import { expect, test } from "bun:test"
import { beginBuild, finishBuild } from "../src/app-domain"
import { sourceRows } from "../src/bindings"
import { change, finish, maintain } from "../src/domain"
import { readInputs, writeRecord } from "../src/records"
import { viewRevision } from "../src/resource-views"
import { stateSchema, type State } from "../src/shared"
import { indexMissingViews } from "../src/view-edits"

test.each(["temporary", "saved"])("a customized %s list keeps duplicate identities and its lifetime", (lifetime) => {
	const saved = lifetime === "saved"
	const state: State = { items: [], shares: [], devices: [], presets: [], detailed: false, policy: { archiveDays: 0 } }
	const run = function (action: Parameters<typeof change>[1]) {
		const result = change(state, action, 1, true, "", "r")
		maintain(state, 1)
		return result
	}
	const { open } = run({ op: "run", prompt: "Groceries", request: { via: "sample", example: "list" } })
	indexMissingViews(state)
	const task = state.items.find((item) => item.id === open)
	if (task?.kind !== "task") throw Error("Missing example conversation")
	const list = state.items.find((item) => item.id === task.messages.at(-1)?.resource)
	if (list?.kind !== "resource") throw Error("Missing checklist")
	const first = sourceRows(list)[0]
	if (!first) throw Error("Missing example entry")
	const path = [viewRevision(list)]
	writeRecord(state.items, { path, write: {
		operation: crypto.randomUUID(), mutation: { name: "self", op: "insert", values: first.values },
	} }, 1)
	writeRecord(state.items, { path, write: {
		operation: crypto.randomUUID(),
		mutation: { name: "self", op: "update", id: first.id, version: first.version, values: { done: true } },
	} }, 1)
	if (saved) run({ op: "setHome", id: list.id, view: list.id })
	const before = sourceRows(list)
	const prompt = "Add quantities and let me take notes."
	const { job } = run({
		op: "run", task: task.id, source: list.id, version: list.history.length, prompt,
		request: { via: "ollama", model: "local", permission: "once", historyThrough: task.messages.length },
	})
	if (!job || !("requestIndex" in job)) throw Error("Missing conversation request")
	expect(job.revisionTarget).toBe(list.id)
	finish(state, task, {
		title: list.title, reply: "Review these changes.",
		appSuggestion: { requestIndex: job.requestIndex, revise: job.revisionTarget },
	}, 1)
	const build = beginBuild(state, {
		op: "build", task: task.id, app: job.revisionTarget, prompt,
		model: "local", references: [], revision: "r", historyThrough: task.messages.length,
	}, 1)
	if (!build.job.previous) throw Error("Missing list context")
	finishBuild(state, task, build.job, {
		title: list.title, reply: "Added quantities and notes.", records: [],
		fields: [
			...build.job.previous.fields,
			{ name: "quantity", type: "number", optional: true },
			{ name: "notes", type: "string", optional: true },
		],
		change: { mode: "revise" },
		program: { html: "", css: "", js: "d3.read('self')" },
	}, 1)
	if (!task.proposal) throw Error("Missing proposal")
	run({ op: "review", task: task.id, proposal: task.proposal.id, apply: true, revision: "r" })
	const app = stateSchema.parse(state).items.find((item) => item.id === list.id)
	if (app?.kind !== "application") throw Error("Expected a customized app")
	const rows = readInputs(state.items, [viewRevision(app)])[0]?.rows
	expect(rows?.map(({ id, values }) => ({ id, values }))).toEqual(before.map(({ id, values }) => ({ id, values })))
	run({ op: "life", action: "delete", id: task.id, revision: "r" })
	expect(state.items.some((item) => item.id === list.id)).toBe(saved)
	expect(state.items.some((item) => item.id === app.data)).toBe(saved)
	if (saved) expect(state.home).toEqual({ resourceId: list.id, viewId: list.id })
})
