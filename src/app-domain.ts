import { stage, stageLayout, seedCollections, pin } from "./app-evolution"
import { recoverSnapshot, restoreLayout } from "./app-history"
import { definitionAt } from "./layout-data"
import { impact, inputStamp, recordStamp } from "./revision-review"
import {
	applicationDefinitionSchema, appOutputSchema, validRows, withDefaults, type AppOutput, type Reference,
} from "./applications"
import { Denied, modelContext, publicFields, sourceFields, viewSource } from "./bindings"
import { destination } from "./providers"
import { personalContext } from "./personal-views"
import { isDefault } from "./resource-views"
import { reviewedHistory, type History } from "./conversation"
import { indexView } from "./records"
import { latest, type Action, type Application, type DataResource, type Item, type Resource, type State, type Task } from "./shared"

type Build = Extract<Action, { op: "build" }>
export type BuildJob = {
	id: string
	selectSkills?: boolean
	model: string
	prompt: string
	history?: History
	references: Reference[]
	personalFor?: string
	inputs: string
	target?: { id: string; version: number; bindingCount: number; stamp: string }
} & ReturnType<typeof modelContext>

const base = function (title: string, now: number) {
	return { id: crypto.randomUUID(), title, updated: now, life: { pinned: false } }
}
const application = function (state: State, id: string, version?: number) {
	const app = state.items.find((item) => item.id === id)
	if (
		app?.kind !== "application" ||
		app.defaultView ||
		(version !== undefined && app.history.length !== version)
	)
		throw new Denied("The application changed or is unavailable. Review the latest version.")
	if (app.received)
		throw new Denied("Only the owner can change the default layout. You can create your own layout.")
	return app
}

// Existing aliases are immutable. Reusing a disconnected alias could give a
// restored program access to different data than the owner approved.
const extendsBindings = function (app: Application, next: Reference[]) {
	return (
		next.length <= 12 &&
		next.every((ref) => !app.disconnected.includes(ref.name)) &&
		app.bindings.every(({ id, name, access }, i) => {
			const ref = next[i]
			return ref?.id === id && ref.name === name && ref.access === access
		})
	)
}

const editable = function (state: State, id: string, version?: number) {
	const item = state.items.find((i) => i.id === id)
	if (item?.kind !== "resource") return application(state, id, version)
	if (latest(item).kind !== "list" || item.fixed || item.defaultView ||
		(version !== undefined && item.history.length !== version)) throw new Denied("Choose an editable checklist.")
	return item
}

export const beginBuild = function (state: State, action: Build, now: number) {
	const { model, prompt, references, personalFor } = action
	const app = action.app ? editable(state, action.app) : undefined
	if (app?.kind === "resource" && personalFor) throw new Denied("Choose the checklist itself to customize it.")
	if (app?.kind === "resource" && !app.rowHistory) indexView(app)
	if (app?.kind === "application" && (!extendsBindings(app, references) || app.personalFor !== personalFor))
		throw new Denied("Review the current application permissions before revising.")
	const context = personalFor
		? personalContext(state.items, personalFor, app?.kind === "application" ? app : undefined, references)
		: modelContext(state.items, references, app)
	const task: Item | undefined = action.task
		? state.items.find((item) => item.id === action.task)
		: {
				...base(prompt.slice(0, 70), now),
				kind: "task",
				messages: [],
				activity: [],
				status: "finished",
				source: personalFor ?? app?.id,
			}
	if (
		task?.kind !== "task" ||
		task.status === "working" ||
		task.life.settledAt !== undefined ||
		task.proposal
	)
		throw new Denied("Open an active conversation and finish reviewing any proposed changes first.")
	const history = reviewedHistory(task, action.historyThrough)
	if (!action.task) state.items.push(task)
	task.messages.push({ role: "you", text: prompt, build: true })
	task.activity.push("Approved once · application request to " + destination(model))
	task.model = model
	task.buildingWith = [
		...references.map((r) => r.id),
		...(app ? [app.id] : []),
		...(personalFor ? [personalFor] : []),
	]
	task.status = "working"
	task.updated = now
	const target = app
		? { id: app.id, version: app.history.length, bindingCount: app.kind === "application" ? app.bindings.length : 0, stamp: recordStamp(state, app) }
		: undefined
	const sourceId = personalFor ? viewSource(state.items, personalFor)?.id :
		app?.kind === "resource" ? app.id : app?.data
	const job: BuildJob = {
		inputs: inputStamp(state, references, sourceId),
		id: task.id,
		selectSkills: action.selectSkills,
		model,
		prompt,
		history,
		references,
		target,
		personalFor,
		...context,
	}
	return { open: task.id, job }
}

// Generated resources and the supplied starter follow the same creation path.
// Extra views reuse the owner's data, including the absence of a dataset.
export const createApplication = function (
	state: Pick<State, "items">,
	definition: Pick<AppOutput, "title" | "fields" | "program" | "records" | "collections">,
	now: number,
	references: Reference[] = [],
	personalFor?: string,
): Application {
	const { title, program, fields, records, collections } = applicationDefinitionSchema.parse(definition)
	if (collections?.length && (personalFor || !fields.length))
		throw new Denied("Only an app that owns its records can add collections.")
	// Revalidate after generation in case a selected resource disappeared.
	modelContext(state.items, references)
	let dataId: string | undefined
	if (personalFor) {
		const source = viewSource(state.items, personalFor)
		if (records.length || JSON.stringify(fields) !== JSON.stringify(source ? publicFields(sourceFields(source)) : []))
			throw new Denied("A personal view cannot replace records or change their fields.")
		dataId = source?.id
	} else if (fields.length) {
		const seeds = seedCollections(collections)
		const data: DataResource = {
			...base(title + " · data", now),
			kind: "data",
			fields,
			receipts: [],
			collections: seeds.collections,
			history: [{ rows: [
				...records.map((values) => ({ id: crypto.randomUUID(), version: 1, values: withDefaults(fields, values) })),
				...seeds.rows,
			] }],
		}
		if (!validRows(data, data.history[0]?.rows ?? [])) throw new Denied("Check the initial entries and their links.")
		state.items.push(data)
		dataId = data.id
	}
	const app: Application = {
		...base(title, now),
		kind: "application",
		data: dataId,
		personalFor,
		history: [program],
		disconnected: [],
		bindings: references.filter((ref) => ref.access !== "model"),
	}
	for (const { id, name } of [{ id: dataId, name: "self" }, ...app.bindings]) {
		const source = state.items.find((item) => item.id === id)
		if (source?.kind === "resource" && !source.rowHistory) indexView(source)
		if (source?.kind === "data" && source.definitions)
			pin(app, name, 1, definitionAt(source).id, source.history.length)
	}
	state.items.push(app)
	return app
}

export const finishBuild = function (
	state: State,
	task: Task,
	job: BuildJob,
	answer: AppOutput,
	now: number,
) {
	const { program, title, reply, fields, records, change, collections, question } = appOutputSchema.parse(answer)
	let app: Application | Resource
	const target = job.target && state.items.find((i) => i.id === job.target?.id)
	const sourceId = job.personalFor ? viewSource(state.items, job.personalFor)?.id :
		target?.kind === "resource" ? target.id : target?.kind === "application" ? target.data : undefined
	if (job.inputs !== inputStamp(state, job.references, sourceId))
		throw new Denied("An input changed while preparing this app. Review its fields again.")
	if (job.target) {
		app = editable(state, job.target.id, job.target.version)
		const bindings = app.kind === "application" ? app.bindings : []
		if (bindings.length !== job.target.bindingCount ||
			(app.kind === "application" && !extendsBindings(app, job.references)) ||
			(job.personalFor && change) || records.length || (!change && (collections?.length ||
				JSON.stringify(fields) !== JSON.stringify(job.previous?.fields))))
			throw new Denied("Incompatible revision. The code, sources or schema changed. Your data is unchanged.")
		if (question) {
			task.messages.push({ role: "assistant", text: question, resource: app.id })
			task.status = "finished"
			task.updated = now
			return
		}
		const additions = job.references.slice(bindings.length).filter((ref) => ref.access !== "model")
		modelContext(state.items, additions)
		const data = viewSource(state.items, job.personalFor ?? app.id)
		const plan = change ?? (app.kind === "resource" ? { mode: "revise" as const } : undefined)
		if (plan && recordStamp(state, app) !== job.target.stamp)
			throw new Denied("Entries changed while preparing this revision. Review the latest records and ask again.")
		const proposal: NonNullable<Task["proposal"]> = {
			id: crypto.randomUUID(), app: app.id, version: job.target.version, bindingCount: bindings.length,
			additions: additions.length ? additions : undefined, program, fields,
			plan: plan && { title, change: plan, collections, stamp: job.target.stamp, at: data?.history.length ?? 1 },
		}
		const draft = plan || app.kind === "resource" ? stage(state.items, proposal, now)
			: stageLayout(state.items, app, proposal, now)
		const { messages, stamp } = impact(state, app, proposal, now, draft)
		task.proposal = { ...proposal, impact: messages, accessStamp: stamp }
		task.activity.push("Ready to review · original application and data unchanged")
	} else {
		if (change || question) throw new Denied("Select an app to revise.")
		app = createApplication(state, { title, program, fields, records, collections }, now, job.references, job.personalFor)
		app.task = task.id
		if (!job.personalFor) app.temporary = true
		task.activity.push(job.personalFor ? "Created another layout" : "Created an app in this conversation")
	}
	if (task.messages.length === 1) task.title = title
	task.messages.push({ role: "assistant", text: reply, resource: app.id })
	task.updated = now
	task.status = "finished"
}

const publish = function (state: State, task: Task, proposal: NonNullable<Task["proposal"]>, now: number) {
	const app = editable(state, proposal.app, proposal.version)
	const bindings = app.kind === "application" ? app.bindings : []
	const next = [...bindings, ...proposal.additions ?? []]
	if (!proposal.accessStamp && next.length)
		throw new Denied("Review these connections again. Choose Revise request to check the current fields and sharing.")
	if (bindings.length !== proposal.bindingCount || next.some((b) => b.access === "model") ||
		(app.kind === "application" && !extendsBindings(app, next)))
		throw new Denied("This revision is incompatible with the current app permissions.")
	if (app.kind === "application" && app.personalFor)
		personalContext(state.items, app.personalFor, app, next)
	else modelContext(state.items, next, app)
	if (proposal.plan && recordStamp(state, app) !== proposal.plan.stamp)
		throw new Denied("Entries changed during review. Choose Revise request to use the latest entries.")
	const draft = proposal.plan || app.kind === "resource" ? stage(state.items, proposal, now)
		: stageLayout(state.items, app, proposal, now)
	if (proposal.accessStamp && proposal.accessStamp !== impact(state, app, proposal, now, draft).stamp)
		throw new Denied("This revision is incompatible with the current sharing or connected layouts. Review a new proposal.")
	if (proposal.plan) {
		state.items = draft.items
		if (proposal.plan.change.mode === "copy") {
			task.messages.push({ role: "assistant", text: "Saved an independent app.", resource: draft.app.id })
			return draft.app.id
		}
		if (app.kind === "resource") state.shares = state.shares.filter((s) =>
			s.item !== app.id || s.mode === "resource")
		return app.id
	}
	if (app.kind !== "application") throw new Denied("Open the latest version of this list.")
	const source = viewSource(state.items, app.personalFor ?? app.id)
	if (app.data !== source?.id || JSON.stringify(source ? publicFields(sourceFields(source)) : []) !== JSON.stringify(proposal.fields))
		throw new Denied("This revision is incompatible with the current data.")
	Object.assign(app, draft.app)
}

type Management = Extract<Action, { op: "review" | "restore" | "unbind" | "preferView" }>
export const manageApp = function (state: State, action: Management, now: number) {
	const checkPromotion = function (app: Application) {
		if (app.personalFor && isDefault(state.items, app) && !("revision" in action && action.revision))
			throw new Denied("Review this change again. This view is now the shared default.")
	}
	if (action.op === "preferView") {
		const root = state.items.find((i) => i.id === action.id)
		if (root?.kind !== "application" && root?.kind !== "resource")
			throw new Denied("Open a saved item first.")
		const source = viewSource(state.items, root.id)
		const view = action.view && application(state, action.view)
		if (view && (view.personalFor !== root.id || view.data !== source?.id))
			throw new Denied("Choose a layout for this item.")
		root.preferredView = action.view
		root.updated = now
		return
	}
	if (action.op === "review") {
		const task = state.items.find((item) => item.id === action.task)
		if (task?.kind !== "task" || !task.proposal || task.proposal.id !== action.proposal)
			throw new Denied("This proposal is no longer available.")
		const target = state.items.find((i) => i.id === task.proposal?.app)
		if (action.apply && target?.kind === "application") checkPromotion(target)
		if (action.apply && task.proposal.plan?.change.retire?.length && !action.confirmRetire)
			throw new Denied("Confirm removal of the listed fields before applying.")
		const open = action.apply ? publish(state, task, task.proposal, now) : undefined
		delete task.proposal
		task.updated = now
		task.activity.push(action.apply ? "Applied app revision" : "Discarded app revision")
		return open
	}
	const app = application(state, action.id, action.version)
	if (action.op === "restore") {
		checkPromotion(app)
		if (action.snapshot) {
			if (!action.revision) throw new Denied("Review the destination workspace first.")
			const recovered = recoverSnapshot(state.items, app, action.from, now)
			state.items.push(recovered.app, recovered.data)
			return recovered.app.id
		}
		restoreLayout(state.items, app, action.from, now)
	} else {
		if (!app.bindings.some((ref) => ref.name === action.name && ref.id === action.target))
			throw new Denied("Unknown source.")
		app.disconnected.push(action.name)
		app.bindings = app.bindings.filter((ref) => ref.name !== action.name)
	}
	app.updated = now
}
