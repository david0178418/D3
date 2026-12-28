import { Denied } from "./bindings"
import { recentMessages, type MessageText } from "./conversation"
import { currentContext } from "./request-context"
import {
	latest,
	resolveResource,
	runningTurn,
	type Action,
	type Item,
	type SideChat,
	type SideResult,
	type State,
	type Task,
	resourceText,
} from "./shared"

type Ask = Extract<Action, { op: "askSide" }>
type Context = SideChat["context"]
const changed = "This conversation changed. Review the side chat again."

const parentResource = function (items: Item[], task: Task, through: number) {
	const id = currentContext({ messages: task.messages.slice(0, through), source: task.source })
	return resolveResource(
		items,
		items.find((item) => item.id === id),
	)
}

export const sideContext = function (items: Item[], task: Task): Context {
	const through = task.messages.length
	const resource = parentResource(items, task, through)
	return {
		through,
		resourceVersion: resource && latest(resource).kind !== "compare" ? resource.history.length : undefined,
	}
}

// Bound each part independently so a long document cannot displace the conversation.
const limit = 10000

export const sideInput = function (items: Item[], task: Task, target: Ask["target"], question: string) {
	const chat = "chat" in target ? task.sideChats?.find((c) => c.id === target.chat) : undefined
	if ("chat" in target && (!chat || chat.turns.length !== target.version || runningTurn(chat)))
		throw new Denied(changed)
	const context = "context" in target ? target.context : chat?.context
	if (!context || context.through > task.messages.length) throw new Denied(changed)
	const { through, resourceVersion } = context
	let resource
	if (resourceVersion) {
		const source = parentResource(items, task, through)
		const view = source?.history[resourceVersion - 1]
		if (!source || !view || view.kind === "compare") throw new Denied(changed)
		const text = resourceText(view)
		resource = {
			title: source.title,
			version: resourceVersion,
			text: text.slice(0, limit),
			truncated: text.length > limit,
		}
	}
	const history: MessageText[] = []
	for (const turn of chat?.turns ?? []) {
		if (turn.result && "reply" in turn.result)
			history.push({ role: "you", text: turn.prompt }, { role: "assistant", text: turn.result.reply })
	}
	return {
		parent: recentMessages(task.messages.slice(0, through), limit),
		resource,
		history: recentMessages(history, limit),
		question: question.trim(),
	}
}

export type SideJob = {
	id: string
	parent: string
	version: number
	model: string
	input: ReturnType<typeof sideInput>
}

export const askSide = function (items: Item[], task: Task, action: Ask) {
	if (task.life.settledAt !== undefined) throw new Denied("Reopen this conversation to ask a question.")
	const { model, prompt, target } = action
	const input = sideInput(items, task, target, prompt)
	const chats = (task.sideChats ??= [])
	const chat: SideChat | undefined =
		"context" in target
			? { id: crypto.randomUUID(), context: target.context, turns: [] }
			: chats.find((c) => c.id === target.chat)
	if (!chat) throw new Denied(changed)
	if ("context" in target) chats.push(chat)
	chat.turns.push({ model, prompt })
	const job: SideJob = { id: chat.id, parent: task.id, version: chat.turns.length, model, input }
	return { chat: chat.id, job }
}

export const finishSide = function (state: State, job: SideJob, result: SideResult) {
	const task = state.items.find((i) => i.id === job.parent)
	const chat = task?.kind === "task" && task.sideChats?.find((c) => c.id === job.id)
	if (!chat || chat.turns.length !== job.version) return
	const turn = runningTurn(chat)
	if (turn && task?.kind === "task") {
		turn.result = result
		task.unread = true
		task.updated = Date.now()
	}
}

export const manageSide = function (task: Task, action: Extract<Action, { op: "stopSide" | "deleteSide" }>) {
	const chat = task.sideChats?.find((c) => c.id === action.chat)
	if (!chat || action.version !== chat.turns.length) throw new Denied(changed)
	const turn = runningTurn(chat)
	if (action.op === "stopSide") {
		if (turn) turn.result = { error: "Stopped by you" }
		return
	}
	if (turn) throw new Denied("Stop the side chat first.")
	task.sideChats = task.sideChats?.filter((c) => c !== chat)
}
