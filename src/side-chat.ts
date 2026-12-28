import { Denied } from "./bindings"
import { recentMessages, type MessageText } from "./conversation"
import { runningTurn, type Action, type SideChat, type SideResult, type State, type Task } from "./shared"

type Ask = Extract<Action, { op: "askSide" }>
type Context = SideChat["context"]
const changed = "This conversation changed. Review the side chat again."

// A side chat is bound to the reviewed text at a fixed point in its parent.
// It never silently inherits access to apps, records or file attachments.
export const sideContext = function (task: Task): Context {
	return { through: task.messages.length }
}

const limit = 10000

export const sideInput = function (task: Task, target: Ask["target"], question: string) {
	const chat = "chat" in target ? task.sideChats?.find((c) => c.id === target.chat) : undefined
	if ("chat" in target && (!chat || chat.turns.length !== target.version || runningTurn(chat)))
		throw new Denied(changed)
	const context = "context" in target ? target.context : chat?.context
	if (!context || context.through > task.messages.length) throw new Denied(changed)
	const history: MessageText[] = []
	for (const turn of chat?.turns ?? []) {
		if (turn.result && "reply" in turn.result)
			history.push({ role: "you", text: turn.prompt }, { role: "assistant", text: turn.result.reply })
	}
	return {
		parent: recentMessages(task.messages.slice(0, context.through), limit),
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

export const askSide = function (task: Task, action: Ask) {
	if (task.life.settledAt !== undefined) throw new Denied("Reopen this conversation to ask a question.")
	const { model, prompt, target } = action
	const input = sideInput(task, target, prompt)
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
