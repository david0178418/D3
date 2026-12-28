import { contextData, requestView } from "./request-context"
import { referenceTo } from "./resource-views"
import { sameDraft, validateTemplateDraft } from "./templates"
import type { RequestStep } from "./request-schema"
import { destination } from "./providers"
import { reopen } from "./lifecycle"
import { conversationApp, reviewedHistory } from "./conversation"
import { Denied, legacyValues } from "./bindings"
import {
	latest,
	sampleView,
	type Action,
	type State,
	type Item,
	type Resource,
	type View,
	type Task,
} from "./shared"
import type { Job } from "./domain"

type Run = Extract<Action, { op: "run" }>
type Creation = { task: string; resource: string; rows: string[] }

export const requireItem = function (state: Pick<State, "items">, id: string) {
	const item = state.items.find((i) => i.id === id)
	if (!item) throw new Denied("This item is no longer available.")
	return item
}
const conflict = "This has changed. Review the latest version and try again."
export const current = function (item: Item, version?: number) {
	if (item.kind !== "resource" || item.history.length !== version) throw new Denied(conflict)
	return item
}

export const record = function (title: string, now: number) {
	return { id: crypto.randomUUID(), title, updated: now, life: { pinned: false } }
}
export const resource = function (title: string, view: View, now: number): Resource {
	return { ...record(title, now), kind: "resource", history: [view], fixed: false }
}

export type ConversationResult = { title: string; reply: string; fulfilled?: boolean } & (
	| { view: View }
	| { answer: true }
	| { steps: RequestStep[] }
	| { appSuggestion: { requestIndex: number; revise?: string } }
	| { recover: string }
	| { clarify: true }
)

export const finish = function (
	state: Pick<State, "items">,
	task: Task,
	output: ConversationResult,
	now: number,
	creation?: Creation,
) {
	// A model request records its selection, even when empty. Owner and
	// guest decisions arriving during inference were not part of that turn.
	const request = task.messages.at(-1)
	if (output.fulfilled && request?.role === "you" && request.contexts !== undefined &&
		!("clarify" in output || "appSuggestion" in output || "recover" in output))
		task.fulfilledThrough = task.messages.length + 1
	else delete task.fulfilledThrough
	task.unread = true
	if (!("view" in output)) {
		if (task.messages.length === 1) task.title = output.title
		const message = { role: "assistant", text: output.reply } as const
		if ("appSuggestion" in output) {
			task.messages.push({ ...message, appSuggestion: output.appSuggestion })
			task.activity.push("Suggested an app request · generation requires separate approval")
		} else if ("recover" in output) {
			task.messages.push({ ...message, recover: output.recover })
			task.activity.push("Offered version history")
		} else {
			task.messages.push(message)
			if ("steps" in output) {
				task.steps = [...(task.steps ?? []), ...output.steps]
				task.activity.push("Prepared changes for review")
			} else task.activity.push("clarify" in output ? "Asked a question" : "Answered")
		}
		task.updated = now
		task.status = "finished"
		return
	}
	const result = resource(output.title, output.view, now)
	if (creation) {
		result.id = creation.resource
		if (output.view.kind !== "compare") {
			if (
				creation.rows.length !== legacyValues(output.view).length ||
				new Set(creation.rows).size !== creation.rows.length
			)
				throw new Denied("The new result contains missing or repeated row IDs.")
			result.rowHistory = [creation.rows.map((id) => ({ id, version: 1 }))]
		}
	}
	result.task = task.id
	state.items.push(result)
	if (task.messages.length === 1) task.title = output.title
	task.messages.push({ role: "assistant", text: output.reply, resource: result.id })
	task.activity.push("Created " + output.view.kind + " · version 1")
	task.updated = now
	task.status = "finished"
}

export const begin = function (
	state: Pick<State, "items" | "templates">,
	a: Run,
	now: number,
	creation?: Creation,
): { open: string; job?: Job } {
	const { request, images, prompt } = a
	if (
		creation &&
		(creation.task === creation.resource ||
			state.items.some((i) => i.id === creation.task || i.id === creation.resource))
	)
		throw new Denied("An item already uses this identifier.")
	const task: Item = a.task
		? requireItem(state, a.task)
		: {
				...record(prompt.slice(0, 70), now),
				kind: "task",
				messages: [],
				activity: [],
				status: "finished",
				source: a.contexts?.[0]?.id ?? a.source,
			}
	if (task.kind !== "task" || task.status === "working" || task.proposal)
		throw new Denied("Finish the current request or review before replying.")
	const model = request.via === "ollama" || request.via === "cloud"
	if (a.templateDraft) {
		if (!model || a.source || a.contexts || a.images || !a.revision ||
			(a.task && !sameDraft(task.templateDraft, a.templateDraft)))
			throw new Denied("Review the latest private draft first.")
		validateTemplateDraft(state, a.templateDraft)
		task.templateDraft = a.templateDraft
	} else if (task.templateDraft && !task.templateDraft.published)
		throw new Denied("Continue in the private template draft.")
	if (a.contexts && (!model || a.source || (a.contexts.length && !a.revision) ||
		new Set(a.contexts.map(r => r.id)).size !== a.contexts.length))
		throw new Denied("Review the current apps first.")
	const apps = a.contexts?.map(ref => ({ ref, input: contextData(state.items, ref) }))
	const selected = a.source ? requireItem(state, a.source) : undefined
	// Starting from an app identifies a revision target only. Its program and
	// bindings stay out of the conversation request.
	const app = selected?.kind === "application" && !a.task && !selected.received && !selected.defaultView &&
		selected.history.length === a.version && (request.via === "ollama" || request.via === "cloud")
	const source = selected && !app ? current(selected, a.version) : undefined
	if (source && task.source !== source.id && !task.messages.some((m) => m.resource === source.id))
		throw new Denied("Start a new conversation about this app.")
	const history =
		request.via === "ollama" || request.via === "cloud"
			? reviewedHistory(task, request.historyThrough)
			: undefined
	if (request.via === "ollama" && request.permission === "granted") {
		if (task.grant !== request.model) throw new Denied("Approve this model first.")
		if (request.historyThrough !== undefined && !task.grantIncludesHistory)
			throw new Denied("Review and approve conversation history first.")
	}
	if (!a.task) {
		if (creation) task.id = creation.task
		state.items.push(task)
	}
	task.life = reopen(task.life)
	delete task.fulfilledThrough
	// A reply starts a new request. Keep unresolved decisions actionable.
	// Completed and declined outcomes remain in the conversation activity.
	if (task.steps) task.steps = task.steps.filter(step => step.status === "pending" || step.status === "review")
	delete task.unread
	// Keep the selection, including detaching every app, separate from
	// historical associations. Each request reviews access and entries anew.
	const contexts = model && !a.templateDraft ? a.contexts?.map(r => r.id) ?? (a.source ? [a.source] : []) : undefined
	if (contexts?.length) {
		const roots = contexts.flatMap(id => {
			const view = requestView(state.items, id)
			return view ? [referenceTo(view).resourceId] : []
		})
		task.apps = [...new Set([...(task.apps ?? []), ...roots])]
		task.buildingWith = [...new Set([...roots, ...contexts])]
	} else delete task.buildingWith
	task.messages.push({ role: "you", text: prompt, images, contexts })
	task.updated = now
	const input = source ? latest(source) : undefined
	const open = task.id
	if (request.via === "ollama" || request.via === "cloud") {
		if (request.permission === "remember") {
			task.grant = request.model
			task.grantIncludesHistory = request.historyThrough !== undefined ? true : undefined
		}
		task.model = request.model
		task.status = "working"
		task.activity.push("Request to " + destination(request.model))
		return {
			open,
			job: {
				id: open,
				prompt,
				history,
				requestIndex: task.messages.length - 1,
				apps,
				createApp: a.createApp,
				templateDraft: a.templateDraft,
				revisionTarget: apps ? apps[0]?.ref.id : conversationApp(state.items, task)?.id,
				model: request.model,
				images,
				source: input,
			},
		}
	}
	if (request.via === "reuse") {
		if (!source || !input) throw new Denied("Select an app first.")
		if (input.kind === "compare" && images) {
			finish(
				state,
				task,
				{
					title: "New comparison",
					view: { kind: "compare", images },
					reply: "Compare the new pair. The original is unchanged.",
				},
				now,
				creation,
			)
		} else {
			task.status = "finished"
			if (!a.task) task.title = source.title
			task.messages.push({
				role: "assistant",
				text: source.fixed
					? "This is a read-only copy. Changes to the original stay separate."
					: "You’re using the original. Edits here will appear wherever you use it.",
				resource: source.id,
			})
		}
	} else {
		if (request.example === "compare" && !images) throw new Denied("Select both images.")
		const title = { compare: "Two color studies", list: "Household list", chart: "Monthly budget" }[
			request.example
		]
		task.activity.push("Opened a built-in example")
		finish(
			state,
			task,
			{
				title,
				view: sampleView(request.example, images),
				reply: {
					compare: "Move the divider to compare both versions, then choose one.",
					list: "Coffee needs an aisle. Use Choose group to put it with the other groceries.",
					chart: "Here is the monthly breakdown.",
				}[request.example],
			},
			now,
			creation,
		)
	}
	return { open }
}
