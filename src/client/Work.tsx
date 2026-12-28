import { currentContext } from "../request-context"
import { Snooze } from "./Snooze"
import { conversationApp, conversationApps, editableList } from "../conversation"
import { deletionSet, isRoot, referenceTo } from "../resource-views"
import { discard, prepare } from "./PreparedActions"
import { ContentEditor } from "./ContentEditor"
import { isLocal } from "./offline"
import { createContext, useContext, useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react"
import {
	Archive,
	ArrowUpRight,
	ChevronRight,
	CircleCheck,
	Clock3,
	Copy,
	Ellipsis,
	History,
	Home,
	MessageSquare,
	MessagesSquare,
	Pencil,
	Pin,
	Share2,
	Trash2,
	Undo2,
} from "lucide-react"
import {
	awaitingReview,
	covers,
	latest,
	resolveResource,
	runningTurn,
	subjects,
	type Application,
	type Item,
	type Resource,
	type Task,
	type View,
} from "../shared"
import { section } from "../lifecycle"
import { type Panel, call, date } from "./api"
import { Compose, Modal, readImages } from "./Compose"
import { Sharing, shareTitles } from "./Sharing"
import { SidePanel, useSideChats } from "./SideChats"
import { AppHistory, DataViewer, LiveView, ReviewRevision } from "./Applications"
import { AppIcon, Audience, iconName } from "./AppIcons"
import { Favorite } from "./Apps"
import { TemplateConversation } from "./Templates"
import { ShareItem } from "./ResourceSharing"
import { Tool } from "./Tool"
import { catalog, itemNoun } from "./item-labels"

export type WorkProps = Panel & {
	busy: boolean
	open: (id: string, page?: string, chat?: string, view?: string) => void
	reload: () => Promise<void>
}
export type Display = Resource | Application

const Viewer = function ({ r, w, send, busy, changeRow }: WorkProps & { r: Resource }) {
	const [editing, setEditing] = useState(false)
	const view = latest(r)
	const version = r.history.length
	const editable = !r.fixed && !r.choice
	return (
		<>
			<Tool
				key={r.id}
				view={view}
				version={version}
				choice={r.choice}
				busy={busy}
				onChoose={editable ? (choice) => send({ op: "choose", id: r.id, version, choice }) : undefined}
				index={editable && changeRow ? r.rowHistory?.at(-1) : undefined}
				mutate={
					editable && changeRow && r.rowHistory?.length ? (mutation) => changeRow(r.id, mutation) : undefined
				}
				onEdit={editable ? (view) => send({ op: "edit", id: r.id, version, view }) : undefined}
			/>
			{editable && (view.kind === "chart" || view.kind === "document") && (
				<div className="row controls">
					<button onClick={() => setEditing(true)}><Pencil /> Edit {view.kind}</button>
					{editing && (
						<ContentEditor
							key={r.id}
							id={r.id}
							version={version}
							view={view}
							busy={busy}
							send={send}
							close={() => setEditing(false)}
						/>
					)}
				</div>
			)}
			{w.shares.some((s) => s.item === r.id && s.mode === "decision" && s.version !== version) && (
				<p className="danger">
					An older decision link shows a different pair. It cannot submit. Revoke it and share the current
					version.
				</p>
			)}
		</>
	)
}

const ResourceHistory = function ({ r }: { r: Resource }) {
	const [history, setHistory] = useState(false)
	return (
		<>
			<button onClick={() => setHistory(true)}>
				<History /> Version history
			</button>
			{history && (
				<Modal title="Version history" close={() => setHistory(false)}>
					{r.history.map((v, i) => (
						<details key={i}>
							<summary>Version {i + 1}</summary>
							<Tool view={v} />
						</details>
					))}
				</Modal>
			)}
		</>
	)
}

export const ResourceTools = function ({ r, send }: WorkProps & { r: Resource }) {
	const [preview, setPreview] = useState<{ view: View; base: number }>()
	const [error, setError] = useState("")
	const view = latest(r)
	const version = r.history.length
	const previous = r.history.at(-2)
	const editable = !r.fixed && !r.choice
	return (
		<>
			<div className="row controls">
				<small>Version {version}</small>
				{previous && <ResourceHistory r={r} />}
				{editable && previous && (
					<button onClick={() => setPreview({ view: previous, base: version })}>
						<Undo2 /> Undo
					</button>
				)}
				{editable && view.kind === "compare" && (
					<label className="button">
						Replace pair
						<input
							hidden
							type="file"
							multiple
							accept="image/jpeg,image/webp,image/png"
							onChange={async (e) => {
								try {
									setError("")
									setPreview({
										view: { kind: "compare", images: await readImages(e.target.files) },
										base: version,
									})
								} catch (e) {
									setError(String(e))
								}
							}}
						/>
					</label>
				)}
			</div>
			{error && <p className="danger">{error}</p>}
			{preview && (
				<Modal title={"Preview replacement for v" + preview.base} close={() => setPreview(undefined)}>
					<Tool view={preview.view} />
					{preview.base !== version && (
						<p className="danger">This {itemNoun(r)} changed. Close and review the latest version.</p>
					)}
					<p>
						All linked copies will update. Earlier versions stay in history.
						{view.kind === "compare" && " Older decision links will stop accepting responses."}
					</p>
					<button
						className="primary"
						disabled={preview.base !== version}
						onClick={async () => {
							if (await send({ op: "edit", id: r.id, version: preview.base, view: preview.view }))
								setPreview(undefined)
						}}
					>
						Apply as version {version + 1}
					</button>
				</Modal>
			)}
		</>
	)
}

export const ResourceCopy = function ({ r, send, busy, w }: WorkProps & { r: Resource }) {
	const [copy, setCopy] = useState(false)
	const [name, setName] = useState((r.title + " copy").slice(0, 200))
	if (r.defaultView) return null
	return (
		<>
			<button onClick={() => setCopy(true)}><Copy /> Make a copy</button>
			{copy && (
				<Modal title={"Copy this " + itemNoun(r)} close={() => setCopy(false)}>
					<label>
						Name
						<input value={name} maxLength={200} onChange={(e) => setName(e.target.value)} />
					</label>
					<p>A linked copy uses the original data. Changes appear in both places.</p>
					<p>A snapshot keeps this version and can’t be edited.</p>
					<Audience w={w} />
					<div className="row">
						{[true, false].map((live) => (
							<button
								key={String(live)}
								className="primary"
								disabled={busy || !name.trim()}
								onClick={() => send({ op: "copy", id: r.id, version: r.history.length, live, title: name })}
							>
								{live ? "Create linked copy" : "Save snapshot"}
							</button>
						))}
					</div>
				</Modal>
			)}
		</>
	)
}

export const HomeButton = function ({ view, w, send, busy }: WorkProps & { view: Display }) {
	const { resourceId, viewId } = referenceTo(view)
	if (w.home?.resourceId === resourceId && w.home.viewId === viewId)
		return <small className="saved-status"><Home /> Home on this device</small>
	return (
		<button disabled={busy} onClick={() => send({ op: "setHome", id: resourceId, view: viewId })}>
			<Home /> Set as Home
		</button>
	)
}

export const ItemContent = function ({ view, ...props }: WorkProps & { view: Display }) {
	return view.kind === "application" ? (
		<LiveView key={view.id} apps={[view]} w={props.w} reload={props.reload} />
	) : (
		<Viewer {...props} r={view} />
	)
}

const InlineResult = function ({ view, ...props }: WorkProps & { view: Display }) {
	const owner = isRoot(view) ? view : props.w.items.find((i) => i.id === view.personalFor)
	if (!isRoot(owner)) return <p className="muted">This app is no longer available.</p>
	return (
		<div className="card stack inline-result">
			<div className="row between result-status saved">
				<div className="row">
					<AppIcon icon={iconName(owner)} />
					<div>
						<b>{owner.title}</b>
						<small>In Apps{view.id !== owner.id && " · " + view.title}</small>
					</div>
				</div>
				<div className="row result-buttons">
					<Favorite {...props} id={owner.id} compact />
					<button className="primary" onClick={() => props.open(owner.id, "Apps", undefined, view.id)}>
						Open {owner.title} <ArrowUpRight />
					</button>
				</div>
				<Audience w={props.w} />
			</div>
			<ItemContent {...props} view={view} />
			<div className="row controls inline-actions">
				<HomeButton {...props} view={view} />
				<ShareItem {...props} item={owner} view={view} />
			</div>
		</div>
	)
}

// Keep replies in memory in the current owner session. Never restore a draft
// into a new request or submit one when a connection comes back.
type Drafts = Record<string, string>
export const ReplyDrafts = createContext<{ drafts: Drafts; update: Dispatch<SetStateAction<Drafts>> } | undefined>(undefined)

const useReadReceipt = function (reload: WorkProps["reload"], task?: Task) {
	const unread = task?.unread
	const id = task?.id
	const updated = task?.updated
	useEffect(() => {
		if (!unread || !id || !updated) return
		const read = function () {
			if (!document.hidden) void call("/action", { op: "read", id, updated }).then(() => reload()).catch(() => {
				// Keep an offline reply marked new until it can be acknowledged.
			})
		}
		read()
		window.addEventListener("online", read)
		document.addEventListener("visibilitychange", read)
		return () => {
			window.removeEventListener("online", read)
			document.removeEventListener("visibilitychange", read)
		}
	}, [id, unread, updated])
}

export const Work = function ({
	item,
	chatRequest,
	...props
}: WorkProps & { item: Extract<Item, { kind: "task" | "data" }>; chatRequest?: { id: string } }) {
	const { w, busy, open, send } = props
	const task = item.kind === "task" ? item : undefined
	const side = useSideChats(task, chatRequest)
	useReadReceipt(props.reload, task)
	const replies = useContext(ReplyDrafts)
	const conversation = replies?.drafts[item.id] ?? ""
	const setConversation = function (next: string) {
		replies?.update(previous => ({ ...previous, [item.id]: next }))
	}
	const [options, setOptions] = useState(false)
	const [proposal, setProposal] = useState<{ index: number; text: string; active: boolean }>()
	const [retry, setRetry] = useState<{
		reply: number
		requestIndex: number
		revise: string
		additions: NonNullable<Task["proposal"]>["additions"]
	}>()
	const reply = task?.messages.findLastIndex((message) => message.role === "assistant") ?? -1
	const editing = retry?.reply === reply ? retry : undefined
	const suggestion = editing ?? task?.messages[reply]?.appSuggestion
	const original = suggestion && task?.messages[suggestion.requestIndex]
	const pending = original?.role === "you" ? suggestion : undefined
	const saved = proposal && proposal.index === pending?.requestIndex ? proposal : undefined
	const preparing = !!saved?.active
	const draft = preparing ? saved.text : conversation
	const setDraft = function (text: string) {
		if (preparing) setProposal({ ...saved, text })
		else setConversation(text)
	}
	const prepareApp = function (active: boolean) {
		if (pending && original) setProposal({ index: pending.requestIndex, text: saved?.text ?? original.text, active })
	}
	const editor = useRef<HTMLTextAreaElement>(null)
	const target = task && conversationApp(w.items, task)
	const preview = task?.proposal
	const requestIndex = task?.messages.findLastIndex((m) => m.build) ?? -1
	const request = task?.messages[requestIndex]
	// Keep a pending chat draft separate. A corrected request still needs a
	// fresh review of the current records, permissions and provider.
	const revise = preview && request && target?.id === preview.app ? function () {
		setRetry({ reply, requestIndex, revise: preview.app, additions: preview.additions })
		setProposal({ index: requestIndex, active: true, text: request.text })
		requestAnimationFrame(() => editor.current?.focus())
	} : undefined
	const add = function (text: string) {
		const next = draft ? draft + "\n\n" + text : text
		if (next.length > 8000) return false
		setDraft(next)
		side.setOpen(false)
		requestAnimationFrame(() => editor.current?.focus())
		return true
	}
	const [dialog, setDialog] = useState<"snooze" | "delete" | "share">()
	const close = function () {
		setDialog(undefined)
	}
	const now = Date.now()
	const status = section(item.life, now)
	const life = async function (action: "settle" | "archive" | "snooze" | "pin" | "reopen" | "delete", until?: number) {
		if (
			await send({
				op: "life",
				action,
				id: item.id,
				until,
				revision: action === "delete" ? w.revision : undefined,
			})
		) {
			close()
			if (action === "delete") {
				discard(w, { kind: "item", id: item.id })
				setConversation("")
			}
			if (action === "delete" || action === "snooze") open("", "Conversations")
		}
	}
	const running = item.kind === "task" && item.status === "working"
	const sideRunning = task?.sideChats?.some(runningTurn)
	const sideCount = task?.sideChats?.length ?? 0
	const sideButton = task && (!task.life.settledAt || sideCount > 0) && (
		<button className={side.open ? "side-active" : "plain"} onClick={() => side.setOpen(!side.open)}>
			{sideRunning ? <span className="spin" /> : <MessagesSquare />}
			Side chat{sideCount > 0 ? " · " + sideCount : ""}
		</button>
	)
	const last = item.kind === "task" ? item.messages.findLast((m) => m.resource) : undefined
	const context = task && currentContext(task)
	const source = context ? resolveResource(w.items, w.items.find(i => i.id === context)) : undefined
	const attached = task?.source && w.items.find(i => i.id === task.source)
	const needsReview = task && awaitingReview(task)
	const example = task?.status === "finished" && task.messages.length === 2 &&
		task.activity.includes("Opened a built-in example")
	const content = (
		<div className="stack work">
			<div className="row between work-nav">
				<button className="plain" onClick={() => open("", task ? "Conversations" : "Apps")}>
					{task ? <><MessageSquare /> Conversations</> : "Apps"}
				</button>
				<div className="row controls">
					{sideButton}
					<button onClick={() => setOptions(!options)} className={options ? "side-active" : ""}>
						<Ellipsis /> Options
					</button>
				</div>
			</div>
			<h1>{item.title}</h1>
			{(item.life.pinned || status !== "active") && (
				<div className="row work-state">
					{item.life.pinned && <small>Pinned</small>}
					{status === "snoozed" && <small>Returns {date(item.life.snoozeUntil)}</small>}
					{item.life.settledAt !== undefined && (
						<small>
							{status === "archive" ? "Archived" : "Settled"}
							{status === "settled" && item.life.archiveAt && " · Archives " + date(item.life.archiveAt)}
							{item.life.deleteAt && " · Automatic deletion " + date(item.life.deleteAt)}
							{" · Reply to resume"}
						</small>
					)}
					{status !== "active" && <button onClick={() => life("reopen")}>Reopen</button>}
				</div>
			)}
			{options && <div className="card stack work-options">
				<div className="row controls">
					{task && <>
						<button onClick={() => life("pin")}>
							<Pin /> {item.life.pinned ? "Unpin" : "Pin"}
						</button>
						{status === "active" && (
							<button onClick={() => setDialog("snooze")}><Clock3 /> Snooze</button>
						)}
						{task.life.settledAt === undefined && (
							<button disabled={running || sideRunning || needsReview} onClick={() => life("settle")}>
								<CircleCheck /> Settle
							</button>
						)}
						{status !== "archive" && <button disabled={running || sideRunning || needsReview}
							onClick={() => life("archive")}>
							<Archive /> Archive
						</button>}
						{!task.templateDraft && <button onClick={() => setDialog("share")}>
							<Share2 /> Share messages
						</button>}
					</>}
					<button className="danger" disabled={running || sideRunning} onClick={() => setDialog("delete")}>
						<Trash2 /> Delete {itemNoun(item)}
					</button>
				</div>
				{needsReview && <small>Review or decline pending changes before settling or archiving.</small>}
				{task && status === "active" && w.policy.archiveDays !== undefined &&
					<small>{w.policy.archiveDays ? "Settled conversations archive after " + w.policy.archiveDays + " days."
						: "Settling archives this conversation immediately."}</small>}
			</div>}
			{item.kind === "data" && (
				<>
					<DataViewer {...props} data={item} />
					{!item.replica && (
						<>
							<h2>Build an app with this data</h2>
							<Compose {...props} data={item} />
						</>
					)}
				</>
			)}
			{item.kind === "task" && (
				<>
					{item.source && (attached ? (
						<button onClick={() => open(attached.id)}>
							{attached.title} <ChevronRight />
						</button>
					) : <small>The original app or view is no longer available.</small>)}
					{item.messages.map((m, i) => {
						// The build stores its approved prompt independently. Don't show
						// the same request twice unless it was edited before approval.
						const accepted = item.messages[i - 1]?.appSuggestion
						if (m.build && accepted && item.messages[accepted.requestIndex]?.text === m.text) return null
						const linked = w.items.find((i) => i.id === m.resource)
						const recover = m.recover ? w.items.find((i) => i.id === m.recover) : undefined
						const result = linked?.kind === "application" ? linked : resolveResource(w.items, linked)
						// The proposal below has its own read-only preview. Keeping
						// a second, live copy of the source above it invites edits
						// to the original during a one-time import.
						const linkOnly = item.proposal?.app === result?.id ||
							(m !== last && (result?.kind === "application" || result?.id === last?.resource))
						return (
							<div key={i} className="stack conversation-message">
								<div className={"message " + m.role}>
									{m.role === "assistant" && <img className="reply-icon" src="/icon-192.png" />}
									{m.role === "guest" && <small>Guest</small>}
									<p>{m.text}</p>
									{m.role === "assistant" && !item.life.settledAt && (
										<button
											className="plain side-quote"
											title="Ask in side chat"
											onMouseDown={(e) => e.preventDefault()}
											onClick={(e) => {
												const selection = window.getSelection()
												const message = e.currentTarget.closest(".message")?.querySelector("p")
												const selected =
													selection &&
													message?.contains(selection.anchorNode) &&
													message.contains(selection.focusNode) &&
													selection.toString().trim()
												side.start("“" + (selected || m.text) + "”\n\n")
											}}
										>
											<MessagesSquare />
										</button>
									)}
									{m.images && (
										<details>
											<summary>Two original images</summary>
											{m.images.map((src, n) => (
												<img style={{ width: "50%" }} key={n} src={src} />
											))}
										</details>
									)}
								</div>
								{recover?.kind === "application" && !recover.received && !recover.defaultView &&
									<AppHistory {...props} app={recover} />}
								{recover?.kind === "resource" && editableList(recover) && <ResourceHistory r={recover} />}
								{m.resource && !result && <small>This app or view was removed or is no longer available.</small>}
								{result && (result.defaultView || linkOnly ? (
									<button className="plain" onClick={() => open(result.id)}>
										{result.defaultView && "Original view removed · Open "}{result.title} <ChevronRight />
									</button>
								) : (
									<InlineResult {...props} view={result} />
								))}
							</div>
						)
					})}
					{running && (
						<div className="row">
							<span className="spin" />
							{item.activity.at(-1)}
							<button onClick={() => send({ op: "stop", id: item.id })}>Stop</button>
						</div>
					)}
					{(item.status === "failed" || item.status === "interrupted") && (
						<div className="danger">
							{item.status} · {item.activity.at(-1)}
						</div>
					)}
					<div className="row between conversation-status">
						<details key={String(w.detailed)} open={w.detailed}>
							<summary>
								{example ? <><CircleCheck /> Example complete</> : "Activity · " + item.status}
							</summary>
							<ol>
								{item.activity.map((line, i) => (
									<li key={i}>{line}</li>
								))}
							</ol>
							<label>
								<input
									type="checkbox"
									checked={w.detailed}
									onChange={(e) => send({ op: "options", detailed: e.target.checked })}
								/>{" "}
								Always show details for all conversations
							</label>
						</details>
					</div>
					{sideRunning && (
						<small>Finish or stop the running side chat before closing or deleting this conversation.</small>
					)}
					{draft && (running || item.proposal) && (
						<small>Your unsent draft will be here when this conversation is ready.</small>
					)}
					{item.proposal && <ReviewRevision {...props} task={item} revise={revise} />}
					{item.templateDraft ? <TemplateConversation {...props} task={item} /> : !running && !item.proposal && (
						<div>
							<Compose
								key={editing?.reply}
								{...props}
								task={item}
								source={source}
								app={target}
								draft={{
									additions: editing?.additions,
									text: draft, change: setDraft, editor, side: side.start, suggestion: pending, preparing,
									prepare: prepareApp,
									clearSubmitted: () => replies?.update(current => current[item.id] === draft
										? { ...current, [item.id]: "" } : current),
								}}
							/>
						</div>
					)}
					{dialog === "share" && (
						<Modal title="Share messages" close={close}>
							<Sharing workspace={w} item={item} send={send} />
						</Modal>
					)}
				</>
			)}
			{dialog === "snooze" && (
				<Snooze presets={w.presets} close={close} confirm={until => life("snooze", until)} />
			)}
			{dialog === "delete" && <DeleteReview {...props} item={item} close={close} confirm={() => life("delete")} />}
		</div>
	)
	return (
		<div className={side.open ? "with-side" : undefined}>
			{content}
			{task && side.open && (
				<>
					<div className="side-shade" onClick={() => side.setOpen(false)} />
					<SidePanel key={side.chat?.id ?? ""} {...props} task={task} side={side} add={add} />
				</>
			)}
		</div>
	)
}

export const DeleteReview = function ({ item, w, busy, close, confirm }: WorkProps & {
	item: Item
	close: () => void
	confirm: () => void
}) {
	const offline = isLocal(w)
	const base = (offline ? "offline/" : "connected/") + w.revision
	const [reviewed, setReviewed] = useState(base)
	const [prepareError, setPrepareError] = useState(false)
	const task = item.kind === "task" ? item : undefined
	const sideCount = task?.sideChats?.length ?? 0
	const now = Date.now()
	const entries = catalog(w, now)
	const views = entries.filter(entry => entry.kind === "application" && entry.personalFor === item.id)
	const removed = deletionSet(w.items, item)
	for (const view of views) removed.add(view.id)
	// A paired browser may have only the index for an app that depends on
	// these records. Show the reason before asking for permanent deletion.
	const local = new Map(subjects(w, now).map(subject => [subject.id, subject]))
	const dependencies = entries.filter(entry => {
		const subject = local.get(entry.id) ?? ("retention" in entry && entry.retention)
		return subject && !removed.has(entry.id) && (!task || subject.running) &&
			subject.requires.some(id => removed.has(id))
	})
	const shares = w.shares.filter((s) => Array.from(removed).some((id) => covers(w.items, s, id)))
	const linked = new Set(task && conversationApps(w.items, task))
	const results = task ? entries.filter(entry => linked.has(entry.id) ||
		("task" in entry && entry.task === task.id && isRoot(entry))) : []
	const running = task?.status === "working" || task?.sideChats?.some(runningTurn)
	const noun = item.kind === "live" ? "linked copy" : itemNoun(item)
	return (
		<Modal title={"Delete this " + noun + "?"} close={close}>
			<b>{item.title}</b>
			{task ? (
				<p>
					This permanently deletes the messages. Apps, records and views stay in place.
					{task.templateDraft && " This also deletes the private template draft."}
					{sideCount > 0 && ` This also deletes all side chats (${sideCount}).`}
				</p>
			) : (
				<p>
					This permanently deletes the {noun} and its history.
					{item.kind === "live" && " The original stays in Apps."}
					{item.kind === "application" && !item.received && item.data &&
						" Its records will also be deleted. Independent sources stay in place."}
					{item.kind === "application" && item.received &&
						" This discards pending edits to your copy. The owner keeps the original."}
				</p>
			)}
			{w.home && removed.has(w.home.viewId) && <p className="danger">This device’s Home will be unavailable until you choose a different app.</p>}
			{views.length > 0 && <p>This also removes your other views ({views.length}).</p>}
			{offline && <p>Reconnect to check active shares and confirm permanent deletion.</p>}
			{w.sharedIds?.some((id) => removed.has(id)) && <p>Guests will lose access to the deleted content.</p>}
			{shares.length > 0 && (
				<div>
					<b>Links that will stop working ({shares.length})</b>
					{shares.map((s) => <p key={s.id}>{shareTitles[s.mode]} · Expires {date(s.expires)}</p>)}
				</div>
			)}
			{results.map((result) => (
				<div key={result.id} className="row between deletion-result">
					<div>
						<b>{result.title}</b>
						<small className="saved-status"><CircleCheck /> Stays in Apps</small>
					</div>
				</div>
			))}
			{dependencies.map((s) => (
				<p key={s.id}>Still needed by {s.title}</p>
			))}
			{!offline && base !== reviewed && (
				<>
					<p>Check the updated details above before deleting.</p>
					<button disabled={busy} onClick={() => setReviewed(base)}>I’ve reviewed the changes</button>
				</>
			)}
			{prepareError && <p className="danger">Could not save this reminder. Check browser storage.</p>}
			{offline ? (
				<button
					onClick={() => {
						if (prepare(w, { kind: "item", id: item.id })) close()
						else setPrepareError(true)
					}}
				>
					Save deletion for review
				</button>
			) : (
				<button
					className="danger"
					disabled={busy || running || !!dependencies.length || base !== reviewed}
					onClick={confirm}
				>
					Delete permanently
				</button>
			)}
		</Modal>
	)
}
