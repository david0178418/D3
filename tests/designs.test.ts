import { expect, test } from "bun:test"
import { beginBuild, createApplication } from "../src/app-domain"
import { Denied, records } from "../src/bindings"
import { approvedDesigns, findDesigns, verifyDesigns } from "../src/designs"
import { isRoot } from "../src/resource-views"
import { stateSchema, type State } from "../src/shared"
import { finishTemplateBuild, saveDesign } from "../src/template-domain"
import { reviseDraft } from "../src/template-generation"
import { starterTemplates } from "../src/template-starters"
import { trialFor, validateTemplateDraft } from "../src/templates"

const workspace = function (): State {
	return { items: [], shares: [], policy: {}, presets: [], devices: [], detailed: false }
}
const grocery = function () {
	const template = starterTemplates.find(t => t.design.title === "Grocery Lists")
	if (!template) throw Error("Missing grocery starter")
	return structuredClone(template)
}

test("design guidance separates a chosen view from its private program, defaults, records and dependencies", () => {
	const state = workspace()
	const program = { html: "PRIVATE_SOURCE", css: "", js: "document.onpointermove = () => d3.read('self')" }
	const fields = [{ name: "privateTitle", type: "string" as const, default: "PRIVATE_DEFAULT" }]
	const app = createApplication(state, {
		title: "PRIVATE_TITLE", program, fields, records: [{ privateTitle: "PRIVATE_ROW" }],
	}, 1)
	const view = createApplication(state, { title: "Night shift", program, fields, records: [] }, 1, [], app.id)
	const template = grocery()
	template.id = crypto.randomUUID()
	template.design.title = "PRIVATE_TEMPLATE"
	state.templates = [template]
	const prompt = "Borrow the swipe controls from Night shift"
	expect(findDesigns(state, prompt).map(option => option.id)).toEqual([view.id])
	expect(findDesigns(state, "Make a grocery checklist from scratch")).toEqual([])
	expect(findDesigns(state, "Make a grocery checklist")[0]?.id).toBe(template.id)
	expect(findDesigns(state, "Draw an astrolabe")).toEqual([])
	const selected = approvedDesigns(state, [view.id, template.id], prompt)
	expect(selected).toHaveLength(2)
	expect(JSON.stringify(selected)).not.toMatch(/private|Night shift|Milk|Apples/i)
	expect(selected?.[0]?.shape.interactions).toContain("pointer gestures")
	verifyDesigns(stateSchema.parse(state), selected)
	app.bindings.push({ name: "source1", access: "read", id: crypto.randomUUID() })
	expect(approvedDesigns(state, [view.id], prompt)).toEqual([])
	expect(() => verifyDesigns(state, selected)).toThrow(Denied)
})

test("whole template generation keeps setup and alternate views, leaving example entries behind", () => {
	const state = workspace()
	const template = grocery()
	template.id = crypto.randomUUID()
	const { design } = template
	design.views.push({ title: "Compact", program: design.program })
	design.setup = [{ id: crypto.randomUUID(), version: 4, values: { title: "Recurring", complete: false } }]
	state.templates = [template]
	const { job } = beginBuild(state, {
		op: "build", prompt: "Make my Grocery Lists app", references: [], revision: "v1",
		model: "fixture", selectSkills: true, designs: [template.id],
	}, 1)
	const task = state.items.find(i => i.id === job.id)
	if (task?.kind !== "task") throw Error("Missing conversation")
	finishTemplateBuild(state, task, job, template.id, 2)
	delete state.templates
	const copy = stateSchema.parse(state)
	const root = copy.items.find(isRoot)
	if (root?.kind !== "application") throw Error("Missing independent app")
	expect(root.bindings).toEqual([])
	const data = copy.items.find(i => i.id === root.data)
	if (data?.kind !== "data") throw Error("Missing records")
	expect(records(data)).toHaveLength(1)
	expect(records(data)[0]?.id).not.toBe(design.setup[0]?.id)
	expect(records(data)[0]?.values.title).toBe("Recurring")
	expect(copy.items.some(i => i.kind === "application" && i.title === "Compact" && i.personalFor === root.id &&
		i.data === data.id)).toBeTrue()
})

test("template revisions can retire fictional data without deleting personal entries or breaking trip links", () => {
	const initial = trialFor(grocery())
	const collections = initial.design.collections?.map(group => ({
		...group, fields: group.fields.filter(f => f.name !== "price"),
	}))
	const remove = { reply: "Removed prices.", patches: [], collections, add: [] }
	const clean = reviseDraft(initial, remove).draft
	expect(clean.examples.some(row => "price" in row.values)).toBeFalse()
	const { draft } = reviseDraft(initial, {
		reply: "Saturday is ready.", patches: [],
		add: [
			{ collection: "self", cells: ["Saturday", false] },
			...["Bread", "Eggs"].map(name => ({ collection: "items", cells: ["@1", name, false, "", "2", ""] })),
		],
	})
	expect(() => reviseDraft(draft, remove)).toThrow("remove information")
	expect(() => reviseDraft(draft, { reply: "Broken", add: [], patches: [
		{ part: "js", find: draft.design.program.js, replace: "function broken(" },
	] })).toThrow("previous draft")
	expect(draft.entries.map(row => row.values.name ?? row.values.title)).toEqual(["Saturday", "Bread", "Eggs"])
	expect(draft.entries[1]?.values.list).toBe(draft.entries[0]?.id)
	expect(initial.entries).toHaveLength(0)
})

test("a peer's different edit of the same version cannot inherit a template approval", () => {
	const state = workspace()
	const id = crypto.randomUUID()
	const original = grocery()
	saveDesign(state, original.design, [], id)
	const peer = structuredClone(state)
	const update = function (workspace: State, css: string) {
		const base = workspace.templates?.[0]
		if (!base) throw Error("Missing starting template")
		const design = { ...base.design, program: { ...base.design.program, css } }
		saveDesign(workspace, design, [], id, base.version, base.stamp)
		const saved = workspace.templates?.[0]
		if (!saved) throw Error("Missing saved template")
		return saved
	}
	const first = update(state, "body { color: blue }")
	const second = update(peer, "body { color: green }")
	expect(first.version).toBe(second.version)
	const trial = trialFor(first, true)
	const { job } = beginBuild(state, {
		op: "build", prompt: "Use Grocery Lists", references: [], revision: "v2", model: "fixture",
		selectSkills: true, designs: [id],
	}, 2)
	const task = state.items.find(i => i.id === job.id)
	if (task?.kind !== "task") throw Error("Missing conversation")
	state.templates = [second]
	expect(() => validateTemplateDraft(state, trial)).toThrow(Denied)
	expect(() => verifyDesigns(state, job.designs)).toThrow(Denied)
	expect(() => finishTemplateBuild(state, task, job, id, 3)).toThrow(Denied)
	expect(() => saveDesign(state, first.design, [], id, first.version, first.stamp)).toThrow(Denied)
	expect(state.items.filter(isRoot)).toHaveLength(0)
})
