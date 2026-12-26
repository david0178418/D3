import { destination } from "./providers"
import { applicationDefinitionSchema, appOutputSchema, type AppOutput, type Reference } from "./applications"
import { Denied, modelContext, sourceFields, viewSource } from "./bindings"
import { personalContext } from "./personal-views"
import { isDefault } from "./resource-views"
import { reviewedHistory, type History } from "./conversation"
import { indexView } from "./records"
import type { Action, Application, DataResource, Item, State, Task } from "./shared"

type Build = Extract<Action, { op: "build" }>
export type BuildJob = {
	id: string
	selectSkills?: boolean
	model: string
	prompt: string
	history?: History
	references: Reference[]
	personalFor?: string
	target?: { id: string; version: number; bindingCount: number }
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
		throw new Denied("Only the owner can change the default view. Create a personal view instead.")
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

export const beginBuild = function (state: State, action: Build, now: number) {
	const { model, prompt, references, personalFor } = action
	const app = action.app ? application(state, action.app) : undefined
	if (app && (!extendsBindings(app, references) || app.personalFor !== personalFor))
		throw new Denied("Review the current application permissions before revising.")
	const context = personalFor
		? personalContext(state.items, personalFor, app, references)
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
		throw new Denied("Open an active task and finish reviewing any proposed changes first.")
	const history = reviewedHistory(task, action.historyThrough)
	if (!action.task) state.items.push(task)
	task.messages.push({ role: "you", text: prompt })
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
		? { id: app.id, version: app.history.length, bindingCount: app.bindings.length }
		: undefined
	const job: BuildJob = {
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
	definition: Pick<AppOutput, "title" | "fields" | "program" | "records">,
	now: number,
	references: Reference[] = [],
	personalFor?: string,
): Application {
	const { title, program, fields, records } = applicationDefinitionSchema.parse(definition)
	// Revalidate after generation in case a selected resource disappeared.
	modelContext(state.items, references)
	let dataId: string | undefined
	if (personalFor) {
		const source = viewSource(state.items, personalFor)
		if (records.length || JSON.stringify(fields) !== JSON.stringify(source ? sourceFields(source) : []))
			throw new Denied("A personal view cannot replace records or change their fields.")
		dataId = source?.id
	} else if (fields.length) {
		const data: DataResource = {
			...base(title + " · data", now),
			kind: "data",
			fields,
			receipts: [],
			history: [{ rows: records.map((values) => ({ id: crypto.randomUUID(), version: 1, values })) }],
		}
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
	for (const id of [dataId, ...app.bindings.map((b) => b.id)]) {
		const source = state.items.find((item) => item.id === id)
		if (source?.kind === "resource" && !source.rowHistory) indexView(source)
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
	const { program, title, reply, fields, records } = appOutputSchema.parse(answer)
	let app: Application
	if (job.target) {
		app = application(state, job.target.id, job.target.version)
		if (
			app.bindings.length !== job.target.bindingCount ||
			!extendsBindings(app, job.references) ||
			JSON.stringify(fields) !== JSON.stringify(job.previous?.fields) ||
			records.length
		)
			throw new Denied("Incompatible revision. The code, sources or schema changed. Your data is unchanged.")
		const additions = job.references.slice(app.bindings.length).filter((ref) => ref.access !== "model")
		modelContext(state.items, additions)
		task.proposal = {
			id: crypto.randomUUID(),
			app: app.id,
			version: job.target.version,
			bindingCount: app.bindings.length,
			additions: additions.length ? additions : undefined,
			program,
			fields,
		}
		task.activity.push("Ready to review · original application and data unchanged")
	} else {
		app = createApplication(state, { title, program, fields, records }, now, job.references, job.personalFor)
		app.task = task.id
		if (!job.personalFor) app.temporary = true
		task.activity.push(
			job.personalFor ? "Added a view · version 1" : "Created a resource in this task · version 1",
		)
	}
	if (task.messages.length === 1) task.title = title
	task.messages.push({ role: "assistant", text: reply, resource: app.id })
	task.updated = now
	task.status = "finished"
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
			throw new Denied("Open a saved resource first.")
		const source = viewSource(state.items, root.id)
		const view = action.view && application(state, action.view)
		if (view && (view.personalFor !== root.id || view.data !== source?.id))
			throw new Denied("Choose a view of this resource.")
		root.preferredView = action.view
		root.updated = now
		return
	}
	if (action.op === "review") {
		const task = state.items.find((item) => item.id === action.task)
		if (task?.kind !== "task" || !task.proposal || task.proposal.id !== action.proposal)
			throw new Denied("This proposal is no longer available.")
		if (action.apply) {
			const proposal = task.proposal
			const app = application(state, proposal.app, proposal.version)
			checkPromotion(app)
			const data = viewSource(state.items, app.personalFor ?? app.id)
			const next = [...app.bindings, ...(proposal.additions ?? [])]
			if (
				app.bindings.length !== proposal.bindingCount ||
				!extendsBindings(app, next) ||
				next.some((binding) => binding.access === "model") ||
				app.data !== data?.id ||
				JSON.stringify(data ? sourceFields(data) : []) !== JSON.stringify(proposal.fields)
			)
				throw new Denied("This revision is incompatible with the current data.")
			if (proposal.additions?.length) {
				if (app.personalFor) personalContext(state.items, app.personalFor, app, next)
				else modelContext(state.items, next, app)
				app.bindings = next
			}
			app.history.push(proposal.program)
			app.updated = now
		}
		delete task.proposal
		task.updated = now
		task.activity.push(action.apply ? "Applied code revision" : "Discarded code revision")
		return
	}
	const app = application(state, action.id, action.version)
	if (action.op === "restore") {
		checkPromotion(app)
		const program = app.history[action.from - 1]
		if (!program) throw new Denied("This version is unavailable.")
		app.history.push(program)
	} else {
		if (!app.bindings.some((ref) => ref.name === action.name && ref.id === action.target))
			throw new Denied("Unknown source.")
		app.disconnected.push(action.name)
		app.bindings = app.bindings.filter((ref) => ref.name !== action.name)
	}
	app.updated = now
}
