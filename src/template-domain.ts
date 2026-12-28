import { checksum } from "./peer-state"
import { validateProgram } from "./program-validation"
import { createApplication, finishApp, type BuildJob } from "./app-domain"
import { type AppRow, fieldsFor } from "./applications"
import { Denied } from "./bindings"
import { reopen } from "./lifecycle"
import { completeStep } from "./request-steps"
import { starterTemplates } from "./template-starters"
import type { Action, Result, State, Task } from "./shared"
import {
	sameDraft, savedTemplateSchema, templateStructure, validateTemplateDraft, type SavedTemplate, type TemplateDesign,
} from "./templates"

// Re-key every row in one pass, including references into reusable setup.
// An adoption starts at version 1 with no prior app, trial or receipt history.
const freshRows = function (design: TemplateDesign, rows: AppRow[]): AppRow[] {
	const schema = templateStructure(design)
	const ids = new Map(rows.map((r) => [r.id, crypto.randomUUID()]))
	const remap = function (id: unknown) {
		const next = typeof id === "string" && ids.get(id)
		if (!next) throw new Denied("A linked entry is missing. Review this template.")
		return next
	}
	return rows.map((row) => {
		const values = { ...row.values }
		for (const field of fieldsFor(schema, row.collection) ?? [])
			if (field.references && Object.hasOwn(values, field.name)) values[field.name] = remap(values[field.name])
		return { ...row, version: 1, id: remap(row.id), values }
	})
}

export const adoptDesign = function (
	state: Pick<State, "items">, design: TemplateDesign, entries: AppRow[], now: number, id: string,
) {
	if (state.items.some((item) => item.id === id)) throw new Denied("This trial has already been used.")
	for (const { program } of [design, ...design.views]) validateProgram(program)
	const { fields, program, title, collections, views, setup = [] } = design
	const app = createApplication(state, {
		fields, program, title, records: [],
		collections: collections?.map((group) => ({ ...group, records: [] })),
	}, now)
	app.id = id
	app.icon = design.icon
	const data = state.items.find((item) => item.id === app.data)
	if (data?.kind === "data") data.history = [{ rows: freshRows(design, [...setup, ...entries]) }]
	for (const view of views) createApplication(state, { ...view, fields, records: [] }, now, [], id)
	return id
}

// Save only a design and fictional data. Never spread a draft into a public
// snapshot. In particular, a draft holds private entries and source identities.
export const saveDesign = function (
	state: State, design: TemplateDesign, examples: AppRow[], id: string, version?: number, stamp?: string,
) {
	const list = state.templates ??= []
	const existing = list.find((template) => template.id === id)
	if (version !== existing?.version || stamp !== existing?.stamp) throw new Denied("This template changed or was removed. Review it again.")
	for (const { program } of [design, ...design.views]) validateProgram(program)
	const { setup, ...presentation } = design
	const sample = [...setup ?? [], ...examples]
	const schema = templateStructure(design)
	const literals = sample.map((row) => {
		const values = { ...row.values }
		for (const field of fieldsFor(schema, row.collection) ?? []) if (field.references) delete values[field.name]
		return values
	})
	// Known credentials, embedded assets and live identities must be corrected
	// even when an author has confirmed the review of other arbitrary text.
	if (/\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b|data:(image|audio|video)\/|\bBearer\s+\S+|-----BEGIN [A-Z ]*PRIVATE KEY-----/i
		.test(JSON.stringify([presentation, literals])))
		throw new Denied("Remove live IDs, embedded assets and credentials before saving this template.")
	const fresh = freshRows(design, sample)
	const count = setup?.length ?? 0
	const snapshot: SavedTemplate = savedTemplateSchema.parse({
		id, version: (version ?? 0) + 1, design: { ...presentation, setup: count ? fresh.slice(0, count) : undefined },
		examples: fresh.slice(count),
	})
	snapshot.stamp = checksum([snapshot.design, snapshot.examples])
	if (existing) list.splice(list.indexOf(existing), 1, snapshot)
	else list.push(snapshot)
	return id
}

type TemplateAction = Extract<Action, { op: "saveTemplate" | "useTemplate" | "removeTemplate" | "updateTemplateDraft" }>
export const manageTemplate = function (state: State, action: TemplateAction, now: number): Result {
	if (action.op === "removeTemplate") {
		if (!state.templates?.some((t) => t.id === action.id && t.version === action.version && t.stamp === action.stamp))
			throw new Denied("Review the latest template before deleting.")
		state.templates = state.templates.filter((t) => t.id !== action.id)
		for (const grant of state.invitations ?? [])
			if (grant.scope === "template" && grant.target === action.id) grant.revoked = true
		return {}
	}
	const { draft } = action
	const task = state.items.find((item) => item.id === action.task)
	if (action.task && (task?.kind !== "task" || !sameDraft(task.templateDraft, draft) || task.status === "working"))
		throw new Denied("This draft changed. Review the latest version.")
	validateTemplateDraft(state, draft)
	if (action.op === "updateTemplateDraft") {
		if (task?.kind !== "task" || action.edit === draft.edit) throw new Denied("Review the latest draft first.")
		task.templateDraft = { ...draft, edit: action.edit }
		delete task.previousDraft
		task.life = reopen(task.life)
		task.updated = now
		return {}
	}
	const saving = action.op === "saveTemplate"
	if (saving !== !!draft.author || (saving && draft.entries.length))
		throw new Denied("Keep personal entries separate from templates.")
	const origin = draft.origin && state.items.find((item) => item.id === draft.origin?.task)
	const step = origin?.kind === "task" ? origin.steps?.find((item) => item.id === draft.origin?.step) : undefined
	if (draft.origin && (origin?.kind !== "task" || origin.status === "working" || origin.proposal ||
		step?.status !== "pending" || step.kind !== "template" || step.target !== draft.original?.id))
		throw new Denied("This template request is no longer pending. Check the original conversation.")
	const id = saving
		? saveDesign(state, draft.design, draft.examples, draft.source?.id ?? draft.trial, draft.source?.version, draft.source?.stamp)
		: adoptDesign(state, draft.design, draft.entries, now, draft.trial)
	if (origin?.kind === "task" && step) completeStep(origin, step, true, now)
	if (task?.kind === "task") {
		task.templateDraft = { ...draft, published: id }
		delete task.previousDraft
		task.messages.push(saving ? { role: "assistant", text: "Saved the workspace template." } :
			{ role: "assistant", text: "Created your independent app.", resource: id })
		task.updated = now
	}
	return saving ? {} : { open: id }
}

// A whole template is installed locally. Never copy trial examples, chat,
// model prompts, source permissions or the template identity into the app.
export const finishTemplateBuild = function (state: State, task: Task, job: BuildJob, id: string, now: number) {
	const step = task.steps?.find(s => s.id === job.step)
	const option = job.designs?.find(d => d.id === id && (d.origin === "starter" || d.origin === "workspace template"))
	const template = [...starterTemplates, ...state.templates ?? []].find(t => t.id === id)
	if (!job.selectSkills || !option || !template || template.version !== option.version || template.stamp !== option.stamp || job.references.length ||
		job.target || job.personalFor || job.history || (job.step && (step?.kind !== "create" || step.status !== "pending")))
		throw new Denied("Review the current template and destination again.")
	const appId = adoptDesign(state, template.design, [], now, crypto.randomUUID())
	const app = state.items.find(item => item.id === appId)
	if (app?.kind !== "application") throw new Denied("Could not create this app.")
	app.task = task.id
	if (step) completeStep(task, step, true, now)
	finishApp(task, app.id, app.title, "Created an independent app from " + template.design.title + ".", now, step?.id)
}
