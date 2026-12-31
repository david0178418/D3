import { contextData, requestView } from "./request-context"
import { referenceTo } from "./resource-views"
import { sameDraft, validateTemplateDraft } from "./templates"
import type { RequestStep } from "./request-schema"
import { destination } from "./providers"
import { reopen } from "./lifecycle"
import { conversationApp, reviewedHistory } from "./conversation"
import { Denied } from "./bindings"
import { attachFiles } from "./attachments"
import type { Action, Item, State, Task } from "./shared"
import type { Job } from "./domain"

type Run = Extract<Action, { op: "run" }>
export const requireItem = function (state: Pick<State, "items">, id: string) {
	const item = state.items.find((i) => i.id === id)
	if (!item) throw new Denied("This item is no longer available.")
	return item
}
export const record = function (title: string, now: number) {
	return { id: crypto.randomUUID(), title, updated: now, life: { pinned: false } }
}
export type ConversationResult = { title: string; reply: string; fulfilled?: boolean } & (
	| { answer: true }
	| { steps: RequestStep[] }
	| { recover: string }
	| { clarify: true }
)

export const finish = function (
	_state: Pick<State, "items">,
	task: Task,
	output: ConversationResult,
	now: number,
) {
	const request = task.messages.at(-1)
	if (output.fulfilled && request?.role === "you" && request.contexts !== undefined &&
		!("clarify" in output || "recover" in output))
		task.fulfilledThrough = task.messages.length + 1
	else delete task.fulfilledThrough
	task.unread = true
	if (task.messages.length === 1) task.title = output.title
	const message = { role: "assistant", text: output.reply } as const
	if ("recover" in output) {
		task.messages.push({ ...message, recover: output.recover })
		task.activity.push("Offered version history")
	} else {
		task.messages.push(message)
		if ("steps" in output) {
			const requestIndex = task.messages.length - 2
			task.steps = [...(task.steps ?? []), ...output.steps.map(step =>
				request?.attachments?.length ? { ...step, requestIndex } : step)]
			task.activity.push("Prepared actions for review")
		} else task.activity.push("clarify" in output ? "Asked a question" : "Answered")
	}
	task.updated = now
	task.status = "finished"
}

export const begin = function (
	state: Pick<State, "items" | "templates">,
	a: Run,
	now: number,
): { open: string; job?: Job } {
	const { request, attachments, prompt } = a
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
	if (a.templateDraft) {
		if (a.source || a.contexts || attachments || !a.revision ||
			(a.task && !sameDraft(task.templateDraft, a.templateDraft)))
			throw new Denied("Review the latest private draft first.")
		validateTemplateDraft(state, a.templateDraft)
		task.templateDraft = a.templateDraft
	} else if (task.templateDraft && !task.templateDraft.published)
		throw new Denied("Continue in the private template draft.")
	if (a.contexts && (a.source || (a.contexts.length && !a.revision) ||
		new Set(a.contexts.map(r => r.id)).size !== a.contexts.length))
		throw new Denied("Review the current apps first.")
	const apps = a.contexts?.map(ref => ({ ref, input: contextData(state.items, ref) }))
	const selected = a.source ? requireItem(state, a.source) : undefined
	// Starting from an app identifies a revision target only. Its program and
	// bindings stay out of the conversation request.
	if (selected && (selected.kind !== "application" || a.task || selected.received || selected.defaultView ||
		selected.history.length !== a.version)) throw new Denied("Review the current app first.")
	const history = reviewedHistory(task, request.historyThrough)
	if (attachments && (!a.revision || request.permission !== "once"))
		throw new Denied("Review and approve the selected files for this request.")
	if (request.via === "ollama" && request.permission === "granted") {
		if (task.grant !== request.model) throw new Denied("Approve this model first.")
		if (request.historyThrough !== undefined && !task.grantIncludesHistory)
			throw new Denied("Review and approve conversation history first.")
	}
	const input = {
		prompt, history, apps, createApp: a.createApp,
		revisionTarget: apps ? apps[0]?.ref.id : conversationApp(state.items, task)?.id,
	}
	const approved = attachments && attachFiles(state, attachments, input, now)
	if (!a.task) state.items.push(task)
	task.life = reopen(task.life)
	delete task.fulfilledThrough
	// A reply starts a new request. Keep unresolved decisions actionable.
	// Completed and declined outcomes remain in the conversation activity.
	if (task.steps) task.steps = task.steps.filter(step => step.status === "pending" || step.status === "review")
	delete task.unread
	// Keep the selection, including detaching every app, separate from
	// historical associations. Each request reviews access and entries anew.
	const contexts = !a.templateDraft ? a.contexts?.map(r => r.id) ?? (a.source ? [a.source] : []) : undefined
	if (contexts?.length) {
		const roots = contexts.flatMap(id => {
			const view = requestView(state.items, id)
			return view ? [referenceTo(view).resourceId] : []
		})
		task.apps = [...new Set([...(task.apps ?? []), ...roots])]
		task.buildingWith = [...new Set([...roots, ...contexts])]
	} else delete task.buildingWith
	if (approved) task.buildingWith = [...task.buildingWith ?? [], ...approved.ids]
	task.messages.push({ role: "you", text: prompt, attachments: approved?.ids, contexts })
	task.updated = now
	if (request.permission === "remember") {
		task.grant = request.model
		task.grantIncludesHistory = request.historyThrough !== undefined ? true : undefined
	}
	task.model = request.model
	task.status = "working"
	task.activity.push("Request to " + destination(request.model))
	return {
		open: task.id,
		job: {
			id: task.id, ...input,
			autoBuild: a.autoBuild && !a.source && !a.templateDraft && !attachments && !apps?.length &&
				!history?.messages.some(m => m.role === "guest"),
			requestIndex: task.messages.length - 1,
			templateDraft: a.templateDraft,
			model: request.model,
			attachments: approved?.files,
		},
	}
}
