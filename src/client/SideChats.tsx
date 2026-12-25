import { isLocal } from "./offline"
import { discard, prepare as saveReview } from "./PreparedActions"
import { useModelPause } from "./connection"
import { PlanUsage } from "./ChatGPT"
import { destination, isCloud } from "../providers"
import { ModelOptions, selectedModel } from "./Providers"
import { useEffect, useRef, useState } from "react"
import { Bot, CornerDownLeft, MessagesSquare, Plus, ShieldCheck, Trash2, X } from "lucide-react"
import { runningTurn, type Action, type Task } from "../shared"
import { sideContext, sideInput } from "../side-chat"
import type { Panel } from "./api"
import { Modal } from "./Compose"
import { HistoryPreview } from "./HistoryPreview"

type Ask = Extract<Action, { op: "askSide" }>
type Review = { request: Ask; input: ReturnType<typeof sideInput> }

export const useSideChats = function (task?: Task, request?: { id: string }) {
	const chats = task?.sideChats ?? []
	const [open, setOpen] = useState(!!request)
	const [selected, select] = useState(
		() => request?.id ?? chats.findLast(runningTurn)?.id ?? chats.at(-1)?.id ?? "",
	)
	// A review can target a different chat of the already mounted task.
	// Treat each navigation as a new request, even for the same chat ID.
	const [handled, setHandled] = useState(request)
	if (request !== handled) {
		setHandled(request)
		if (request) {
			select(request.id)
			setOpen(true)
		}
	}
	const [drafts, setDrafts] = useState<Record<string, string>>({})
	const [focusRequest, requestFocus] = useState(0)
	const chat = chats.find((c) => c.id === selected)
	const key = chat?.id ?? ""
	const write = function (text: string) {
		setDrafts((prior) => ({ ...prior, [key]: text }))
	}
	const start = function (text = "") {
		if (text) setDrafts((prior) => ({ ...prior, "": [prior[""], text].filter(Boolean).join("\n\n") }))
		select("")
		requestFocus((n) => n + 1)
		setOpen(true)
	}
	return { open, setOpen, chat, select, start, focusRequest, prompt: drafts[key] ?? "", write }
}

const Preview = function ({ review }: { review: Review }) {
	const { parent, resource, history, question } = review.input
	return (
		<>
			<p>
				Send this question and the context below to <b>{destination(review.request.model)}</b>.
				Only text is included. The reply can’t run tools or change the task.
			</p>
			<div className="quote">{question}</div>
			<HistoryPreview history={parent} label="Main conversation" />
			{resource && (
				<details>
					<summary>
						{resource.title} · v{resource.version}
						{resource.truncated && " · excerpt only"}
					</summary>
					<div className="message-preview">{resource.text}</div>
				</details>
			)}
			<HistoryPreview history={history} label="Side chat" />
		</>
	)
}

type Props = Panel & {
	task: Task
	busy: boolean
	side: ReturnType<typeof useSideChats>
	add: (text: string) => boolean
}

export const SidePanel = function ({ task, w, busy, send, side, add }: Props) {
	const { chat, prompt, write, select, setOpen } = side
	const chats = task.sideChats ?? []
	const last = chat?.turns.at(-1)
	const working = chat && runningTurn(chat)
	const settled = task.life.settledAt !== undefined
	const [review, setReview] = useState<Review>()
	const [error, setError] = useState("")
	const [override, setOverride] = useState("")
	const preferred = last?.model ?? task.model ?? task.grant
	const choice = override || preferred
	const model = selectedModel(w.models, choice)
	const pause = useModelPause()
	const ready = !pause && !busy && !working && !!prompt.trim() && prompt.length <= 8000 && !!model
	const transcript = useRef<HTMLDivElement>(null)
	const editor = useRef<HTMLTextAreaElement>(null)
	const version = chat?.turns.length ?? 0
	// A shortcut or quoted passage can target an already open editor. A reply
	// arriving in the background must leave focus in the main conversation.
	useEffect(() => {
		const input = editor.current
		if (!input) return
		input.focus({ preventScroll: true })
		input.setSelectionRange(input.value.length, input.value.length)
	}, [side.focusRequest])
	useEffect(() => {
		const element = transcript.current
		if (element) element.scrollTop = element.scrollHeight
	}, [version, !!working])

	const prepare = function () {
		if (review || !ready || !model) return
		const target = chat ? { chat: chat.id, version } : { context: sideContext(w.items, task) }
		setError("")
		setReview({
			request: {
				op: "askSide", task: task.id, target, prompt: prompt.trim(), model,
				providerSession: isCloud(model) ? w.providerSession : undefined,
			},
			input: sideInput(w.items, task, target, prompt),
		})
	}
	const stale = review?.request.providerSession !== undefined && review.request.providerSession !== w.providerSession
	const approve = async function () {
		if (!review || stale) return
		const result = await send(review.request)
		setReview(undefined)
		if (result?.chat) {
			write("")
			select(result.chat)
		}
	}
	const remove = async function () {
		if (!chat) return
		const reminder = { kind: "chat", id: task.id, chat: chat.id } as const
		if (isLocal(w)) {
			if (!confirm("Save this side chat for deletion review? Nothing will be deleted until you confirm online.")) return
			setError(saveReview(w, reminder) ? "" : "Could not save this reminder. Check browser storage.")
			return
		}
		if (!confirm("Permanently delete this side chat and its replies?")) return
		if (await send({ op: "deleteSide", task: task.id, chat: chat.id, version })) {
			discard(w, reminder)
			write("")
			const next = chats.findLast((c) => c.id !== chat.id)
			select(next?.id ?? "")
			if (!next && settled) setOpen(false)
		}
	}
	return (
		<section className="side-panel">
			<div className="stack side-heading">
				<div className="row controls">
					<MessagesSquare />
					<h2 className="grow">Side chat</h2>
					{!settled && chat && (
						<button onClick={() => side.start()}>
							<Plus /> New
						</button>
					)}
					<button className="plain" title="Close side chat" onClick={() => setOpen(false)}>
						<X />
					</button>
				</div>
				{chats.length > 0 && (
					<div className="row controls">
						<select className="grow" value={chat?.id ?? ""} onChange={(e) => select(e.target.value)}>
							{!chat && <option value="">New side chat</option>}
							{chats.map((c, index) => (
								<option key={c.id} value={c.id}>
									{runningTurn(c) ? "Working · " : ""}
									{index + 1}. {c.turns[0]?.prompt.slice(0, 65)}
								</option>
							))}
						</select>
						{chat && (
							<button title="Delete side chat" disabled={busy || !!working} onClick={remove}>
								<Trash2 />
							</button>
						)}
					</div>
				)}
				<small>
					{chat ? "From" : "Ask about"} <b>{task.title}</b>
					{chat && " · message " + chat.context.through}
				</small>
			</div>
			<div className="side-transcript stack" ref={transcript}>
				{!chat && (
					<div className="side-intro stack">
						<MessagesSquare />
						<h3>Ask a question on the side</h3>
						<p>Start with the current conversation. Follow-ups stay here, even while the main task runs.</p>
						<small>Saved with this task. Guests can’t see side chats.</small>
					</div>
				)}
				{chat?.turns.map(({ prompt: question, result }, index) => (
					<div className="stack" key={index}>
						<div className="message you">
							<small>You</small>
							{question}
						</div>
						{result &&
							("reply" in result ? (
								<div className="message">
									<small>D3</small>
									<p>{result.reply}</p>
									{!settled && (
										<button
											className="plain side-add"
											disabled={busy}
											onClick={() => {
												if (!add(result.reply))
													setError("Make room in the main draft first. It can hold 8,000 characters.")
											}}
										>
											<CornerDownLeft /> Add to main draft
										</button>
									)}
								</div>
							) : (
								<div className="row controls">
									<small className="danger">{result.error}</small>
									{!settled && !working && !prompt && (
										<button
											onClick={() => {
												write(question)
												editor.current?.focus()
											}}
										>
											Try again
										</button>
									)}
								</div>
							))}
					</div>
				))}
			</div>
			<div className="stack side-footer">
				{error && <small className="danger">{error}</small>}
				{settled ? (
					<small>Reopen the main task to continue.</small>
				) : chat && working ? (
					<div className="row controls">
						<span className="spin" />
						<small className="grow">Asking {working.model}…</small>
						<button
							disabled={busy}
							onClick={() => send({ op: "stopSide", task: task.id, chat: chat.id, version })}
						>
							Stop
						</button>
					</div>
				) : (
					<>
						<textarea
							ref={editor}
							disabled={!!review}
							rows={3}
							maxLength={8000}
							placeholder={chat ? "Ask a follow-up…" : "Ask a side question…"}
							value={prompt}
							onChange={(e) => write(e.target.value)}
							onKeyDown={(e) => {
								if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) prepare()
							}}
						/>
						{prompt.length > 8000 && (
							<small className="danger">Shorten the question to 8,000 characters.</small>
						)}
						<PlanUsage w={w} model={model} />
						{pause ? <small>{pause}</small> : w.models.length ? (
							<div className="row controls">
								<Bot />
								<select className="grow" value={model} onChange={(e) => setOverride(e.target.value)}>
									<ModelOptions models={w.models} />
								</select>
								<button className="primary" disabled={!ready} onClick={prepare}>
									<ShieldCheck /> Review
								</button>
							</div>
						) : (
							<small>Open Settings → Providers to connect a model.</small>
						)}
					</>
				)}
			</div>
			{review && (
				<Modal title="Review side question" close={() => setReview(undefined)}>
					{stale ? (
						<p className="danger">The provider changed. Close and review again.</p>
					) : (
						<PlanUsage w={w} model={review.request.model} />
					)}
					<Preview review={review} />
					{pause && <small>{pause}</small>}
					<button className="primary" disabled={!!pause || busy || settled || !!working || stale} onClick={approve}>
						<ShieldCheck /> Allow once
					</button>
				</Modal>
			)}
		</section>
	)
}
