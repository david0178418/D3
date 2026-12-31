import { useTurnProgress } from "./TurnProgress"
import { isLocal } from "./offline"
import { discard, prepare as saveReview } from "./PreparedActions"
import { useModelPause } from "./connection"
import { isCloud } from "../providers"
import { ProviderDetails, useAI, type AIProvider } from "./RemoteAI"
import { useEffect, useRef, useState } from "react"
import { ArrowUp, Bot, CornerDownLeft, MessagesSquare, Plus, ShieldCheck, Trash2, X } from "lucide-react"
import { runningTurn, type Action, type Task } from "../shared"
import { sideContext, sideInput } from "../side-chat"
import type { Panel } from "./api"
import { Modal } from "./Compose"
import { HistoryPreview } from "./HistoryPreview"

type Ask = Extract<Action, { op: "askSide" }>
type Review = { provider: AIProvider; revision: string; request: Ask; input: ReturnType<typeof sideInput> }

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
	const { parent, history, question } = review.input
	return (
		<>
			<p>
				Send this question and the context below to <b>{review.provider.description}</b>.
				Only text is included. The reply can’t run tools or change the conversation.
			</p>
			<div className="quote">{question}</div>
			<HistoryPreview history={parent} label="Main conversation" />
			<HistoryPreview history={history} label="Side chat" />
		</>
	)
}

type Props = Panel & {
	reload: () => Promise<void>
	task: Task
	busy: boolean
	side: ReturnType<typeof useSideChats>
	add: (text: string) => boolean
}

export const SidePanel = function ({ task, w, busy, send, side, add, reload }: Props) {
	const { chat, prompt, write, select, setOpen } = side
	const chats = task.sideChats ?? []
	const last = chat?.turns.at(-1)
	const working = chat && runningTurn(chat)
	const { elapsed, preview } = useTurnProgress(working ? chat.id : undefined,
		!!w.features?.includes("live-build") && working?.executionHost === w.desktopId)
	const settled = task.life.settledAt !== undefined
	const [review, setReview] = useState<Review>()
	const [error, setError] = useState("")
	const { picker, settings, connection, model, provider, available } = useAI(
		w, reload, last?.model ?? task.model ?? task.grant, last?.executionHost ?? task.executionHost ?? task.grantHost,
	)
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
	}, [version, !!working, preview?.text])

	const target = chat ? { chat: chat.id, version } : { context: sideContext(task) }
	const context = !working && !settled ? sideInput(task, target, prompt) : undefined
	const needsReview = model !== (last?.model ?? task.model ?? task.grant) ||
		provider?.target.desktopId !== (last?.executionHost ?? task.executionHost ?? task.grantHost ?? w.desktopId) ||
		(!chat && context?.parent.messages.some(message => message.role === "guest"))
	const submit = async function (request: Ask, destination: AIProvider) {
		const result = await send(request, destination.target)
		setReview(undefined)
		if (result?.chat) {
			write("")
			select(result.chat)
		}
	}
	const prepare = function () {
		if (review || !ready || !provider || !context) return
		setError("")
		const request: Ask = {
			op: "askSide", task: task.id, target, prompt: prompt.trim(), model,
			providerSession: isCloud(model) ? provider.target.providerSession : undefined,
		}
		if (!needsReview) return submit(request, provider)
		setReview({
			provider, revision: w.revision,
			request, input: context,
		})
	}
	const stale = review && (review.revision !== w.revision ||
		review.provider.target.desktopId !== provider?.target.desktopId ||
		review.provider.target.providerSession !== provider?.target.providerSession ||
		review.request.model !== model)
	const approve = async function () {
		if (!review || stale) return
		await submit(review.request, review.provider)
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
						<p>Start with the current conversation. Follow-ups stay here, even while the main request runs.</p>
						<small>Saved with this conversation. Guests can’t see side chats.</small>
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
				{working && preview && <div className="message"><small>D3</small><p>{preview.text}</p></div>}
			</div>
			<div className="stack side-footer">
				{error && <small className="danger">{error}</small>}
				{settled ? (
					<small>Reopen the main conversation to continue.</small>
				) : chat && working ? (
					<div className="row controls">
						<span className="spin" />
						<small className="grow">Asking {working.model} · {elapsed}</small>
						<button
							disabled={busy}
							onClick={() => send({ op: "stopSide", task: task.id, chat: chat.id, version })}
						>
							Stop
						</button>
					</div>
				) : (
					<>
						<HistoryPreview history={context?.parent} label="Main conversation text" />
						<HistoryPreview history={context?.history} label="Side chat text" />
						<textarea
							ref={editor}
							disabled={!!review || busy}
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
						{!pause && connection}
						{!pause && settings}
						<ProviderDetails provider={provider} editing={!!settings} />
						{pause ? <small>{pause}</small> : available && (
							<div className="row controls">
								<Bot />
								{picker}
								<button className="primary" disabled={!ready} onClick={prepare}>
									{needsReview ? <><ShieldCheck /> Review</> : <><ArrowUp /> Send</>}
								</button>
							</div>
						)}
					</>
				)}
			</div>
			{review && (
				<Modal title="Review side question" close={() => setReview(undefined)}>
					{stale ? (
						<p className="danger">The workspace or provider changed. Close and review again.</p>
					) : (
						<ProviderDetails provider={review.provider} />
					)}
					<Preview review={review} />
					{pause && <small>{pause}</small>}
					<button className="primary" disabled={!!pause || busy || settled || !!working || stale} onClick={approve}>
						<ShieldCheck /> Send question
					</button>
				</Modal>
			)}
		</section>
	)
}
