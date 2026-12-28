import { expect, test } from "bun:test"
import { beginBuild, finishBuild } from "../src/app-domain"
import type { AppOutput, Values } from "../src/applications"
import { records, resourceSource } from "../src/bindings"
import { change, maintain } from "../src/domain"
import { readInputs, writeRecord } from "../src/records"
import { referenceTo, viewRevision } from "../src/resource-views"
import { stateSchema, type State } from "../src/shared"

// Simulated app definitions use different schemas and have no D3-specific
// field conventions. Exercise the shared revision and live record path.
const examples: { title: string; fields: AppOutput["fields"]; entries: Values[]; edit: Values }[] = [
	{
		title: "Grouped checklist",
		fields: [{ name: "zone", type: "string" }, { name: "inspection", type: "string" }, { name: "passed", type: "boolean" }],
		entries: [{ zone: "West", inspection: "Gate", passed: false }, { zone: "West", inspection: "Gate", passed: false }],
		edit: { passed: true },
	},
	{
		title: "Multi-series chart",
		fields: [{ name: "month", type: "string" }, { name: "min", type: "number" }, { name: "max", type: "number" }],
		entries: [{ month: "Jan", min: -2, max: 12 }, { month: "Feb", min: 1, max: 13 }],
		edit: { max: 15 },
	},
	{
		title: "Editable note",
		fields: [{ name: "body", type: "string" }],
		entries: [{ body: "Draft" }],
		edit: { body: "Edited\ntext" },
	},
]

for (const { title, fields, entries, edit } of examples) test(title + " keeps its records and alternate view after a revision", () => {
	const state: State = { items: [], shares: [], devices: [], presets: [], detailed: false, policy: {} }
	const run = function (action: Parameters<typeof change>[1]) {
		change(state, action, 1, true, "", "r")
		maintain(state, 1)
	}
	const program = { html: "", css: "", js: "d3.read('self')" }
	const request: Parameters<typeof beginBuild>[1] = { op: "build", model: "fixture", prompt: title, revision: "r", references: [] }
	const { job } = beginBuild(state, request, 1)
	const task = state.items.find(item => item.id === job.id)
	if (task?.kind !== "task") throw Error("Missing conversation")
	finishBuild(state, task, job, { title, reply: "Ready.", fields, records: entries, program }, 2)
	const app = state.items.find(item => item.id === task.messages.at(-1)?.resource)
	if (app?.kind !== "application") throw Error("Missing app")
	const view = beginBuild(state, { ...request, task: task.id, personalFor: app.id }, 3)
	finishBuild(state, task, view.job, { title: "Details", reply: "Added.", fields, records: [], program }, 4)
	const alternate = state.items.find(item => item.id === task.messages.at(-1)?.resource)
	if (alternate?.kind !== "application") throw Error("Missing alternate view")
	run({ op: "setHome", id: app.id, view: alternate.id })
	const data = resourceSource(state.items, app.id)
	const original = records(data)
	const first = original[0]
	if (!first) throw Error("Missing entry")
	writeRecord(state.items, { path: [viewRevision(alternate)], write: {
		operation: crypto.randomUUID(),
		mutation: { name: "self", op: "update", id: first.id, version: first.version, values: edit },
	} }, 5)
	const revised = beginBuild(state, { ...request, task: task.id, app: app.id, prompt: "Add annotations" }, 6)
	finishBuild(state, task, revised.job, {
		title, reply: "Review annotations.", records: [],
		fields: [...fields, { name: "annotation", type: "string", optional: true }],
		change: { mode: "revise" }, program: { ...program, html: "<output></output>" },
	}, 7)
	if (!task.proposal) throw Error("Missing review")
	expect(data.fields).toEqual(fields)
	expect(app.history).toHaveLength(1)
	run({ op: "review", task: task.id, proposal: task.proposal.id, apply: true, revision: "r" })
	run({ op: "life", action: "delete", id: task.id, revision: "r" })
	const saved = stateSchema.parse(JSON.parse(JSON.stringify(state)))
	const source = resourceSource(saved.items, app.id)
	expect(source.id).toBe(data.id)
	expect(source.fields.at(-1)?.name).toBe("annotation")
	expect(saved.home).toEqual(referenceTo(alternate))
	const rows = readInputs(saved.items, [{ id: app.id, version: 2 }])[0]?.rows
	expect(rows?.map(row => row.id)).toEqual(original.map(row => row.id))
	expect(rows?.[0]?.values).toEqual({ ...first.values, ...edit })
	expect(rows?.slice(1)).toEqual(original.slice(1))
	expect(readInputs(saved.items, [viewRevision(alternate)])[0]?.rows).toEqual(rows)
})
