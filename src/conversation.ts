import { Denied } from "./bindings"
import { archive, reopen, settle, type Policy, type Subject } from "./lifecycle"
import { currentContext } from "./request-context"
import { awaitingReview, latest, type Item, type Resource, type Task } from "./shared"

export type MessageText = Pick<Task["messages"][number], "role" | "text">
export type History = { messages: MessageText[]; omitted: number }

// Use the same text-only projection for the review and the model. Keep whole
// messages, with room for each role and the surrounding JSON.
export const recentMessages = function (lines: readonly MessageText[], limit: number): History {
	let remaining = limit
	const messages: MessageText[] = []
	for (let i = lines.length - 1; i >= 0; i--) {
		const line = lines[i]
		if (!line || line.text.length > remaining) break
		messages.push({ role: line.role, text: line.text })
		remaining -= line.text.length + 32
	}
	return { messages: messages.reverse(), omitted: lines.length - messages.length }
}

export const reviewedHistory = function (task: Task, through: number | undefined) {
	// Older clients never reviewed history. The count binds a new request to
	// the append-only conversation visible at review, before its own prompt.
	if (through === undefined) return
	if (through !== task.messages.length)
		throw new Denied("The conversation changed. Review the messages again.")
	if (through === 0) return
	return recentMessages(task.messages, 20_000)
}

export const editableList = function (item: Resource) {
	return !item.fixed && !item.choice && !item.defaultView && latest(item).kind === "list"
}

// Discovery only. This never authorizes an app, attaches its records or
// chooses a different context when a referenced view becomes unavailable.
export const conversationApps = function (items: readonly Item[], task: Task): string[] {
	if (task.templateDraft) return []
	const ids = new Set(task.apps)
	const add = function (id?: string) {
		if (!id) return
		const item = items.find((i) => i.id === id)
		if (item?.kind === "resource") ids.add(id)
		if (item?.kind === "application") ids.add(item.personalFor ?? id)
	}
	add(task.source)
	add(task.proposal?.app)
	for (const message of task.messages) {
		for (const context of message.contexts ?? []) add(context)
		add(message.resource)
		add(message.recover)
		add(message.appSuggestion?.revise)
	}
	for (const step of task.steps ?? []) add(step.target)
	return [...ids]
}

// Apply the same safeguards in the host and the paired browser's local queue.
export const organizeConversation = function (
	item: Item, subject: Subject, action: "settle" | "archive" | "reopen", policy: Policy, now: number,
) {
	if (action === "reopen") {
		item.life = reopen(item.life)
	} else {
		if (item.kind !== "task") return
		if (subject.running) throw new Denied("Finish or stop the running action first.")
		if (awaitingReview(item)) throw new Denied("Apply or decline pending changes first.")
		item.life = action === "settle" ? settle(subject, policy, now) : archive(subject, policy, now)
	}
	if (item.kind === "task") delete item.fulfilledThrough
}

// A conversational answer can follow an app or checklist without replacing
// its revision target. Never turn an immutable snapshot into an editable app.
export const conversationApp = function (items: readonly Item[], task: Task) {
	const id = currentContext(task)
	const item = items.find((item) => item.id === id)
	if ((item?.kind === "application" && !item.received && !item.defaultView) ||
		(item?.kind === "resource" && editableList(item))) return item
}
