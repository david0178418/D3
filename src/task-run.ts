import { destination } from "./providers"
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

export type ConversationResult = { title: string; reply: string } & (
	| { view: View }
	| { appSuggestion: { requestIndex: number; revise?: string } }
	| { recover: string }
	| { clarify: true }
)

export const finish = function (
	state: Pick<State, "items">,
	task: Task,
	output: ConversationResult,
	now: number,
	temporary = true,
	creation?: Creation,
) {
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
			task.activity.push("Asked a question")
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
	result.temporary = temporary
	state.items.push(result)
	if (task.messages.length === 1) task.title = output.title
	task.messages.push({ role: "assistant", text: output.reply, resource: result.id })
	task.activity.push((temporary ? "Created " : "Saved ") + output.view.kind + " · version 1")
	task.updated = now
	task.status = "finished"
}

export const begin = function (
	state: Pick<State, "items">,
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
				source: a.source,
			}
	if (task.kind !== "task" || task.status === "working" || task.proposal || task.life.settledAt !== undefined)
		throw new Denied("Open an active conversation and wait for any running request to finish.")
	const selected = a.source ? requireItem(state, a.source) : undefined
	// Starting from an app identifies a revision target only. Its program and
	// bindings stay out of the conversation request.
	const app = selected?.kind === "application" && !a.task && !selected.received && !selected.defaultView &&
		selected.history.length === a.version && (request.via === "ollama" || request.via === "cloud")
	const source = selected && !app ? current(selected, a.version) : undefined
	if (source?.temporary && source.task !== task.id) throw new Denied("Save this result before using it in another conversation.")
	if (source && task.source !== source.id && !task.messages.some((m) => m.resource === source.id))
		throw new Denied("Start a new conversation about this item.")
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
	task.messages.push({ role: "you", text: prompt, images })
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
				temporary: request.temporary ?? true,
				requestIndex: task.messages.length - 1,
				revisionTarget: conversationApp(state.items, task)?.id,
				model: request.model,
				images,
				source: input,
			},
		}
	}
	if (request.via === "reuse") {
		if (!source || !input) throw new Denied("Select an item first.")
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
				true,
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
			true,
			creation,
		)
	}
	return { open }
}
