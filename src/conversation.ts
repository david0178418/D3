import { Denied } from "./bindings"
import { latest, type Application, type Item, type Resource, type Task } from "./shared"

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

// A conversational answer can follow an app or checklist without replacing
// its revision target. Never turn an immutable snapshot into an editable app.
export const conversationApp = function (items: readonly Item[], task: Task) {
	const apps = new Map<string, Application | Resource>()
	for (const item of items) {
		if ((item.kind === "application" && !item.received && !item.defaultView) ||
			(item.kind === "resource" && editableList(item)))
			apps.set(item.id, item)
	}
	const id = task.messages.findLast((m) => m.resource && apps.has(m.resource))?.resource ?? task.source
	return id ? apps.get(id) : undefined
}
