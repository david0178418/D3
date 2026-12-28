import { Snooze } from "./Snooze"
import { conversationApp, editableList } from "../conversation"
import { deletionSet, isRoot, referenceTo } from "../resource-views"
import { discard, prepare } from "./PreparedActions"
import { ContentEditor } from "./ContentEditor"
import { isLocal } from "./offline"
import { useRef, useState } from "react"
import {
	Archive,
	ArrowUpRight,
	Bookmark,
	ChevronDown,
	ChevronRight,
	CircleCheck,
	Clock3,
	Copy,
	Ellipsis,
	History,
	Home,
	Library,
	MessageSquare,
	MessagesSquare,
	Pencil,
	Pin,
	Share2,
	Trash2,
	Undo2,
} from "lucide-react"
import {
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
import { type Panel, date } from "./api"
import { Compose, Modal, readImages } from "./Compose"
import { Sharing, shareTitles } from "./Sharing"
import { SidePanel, useSideChats } from "./SideChats"
import { ApplicationTools, DataViewer, LiveView, ReviewRevision, ViewPicker } from "./Applications"
import { RecordPrompt } from "./RecordPrompt"
import { ResourceSharing, ShareItem, SyncStatus } from "./ResourceSharing"
import { Tool } from "./Tool"
import { itemNoun } from "./item-labels"

type Props = Panel & {
	busy: boolean
	open: (id: string, page?: string, chat?: string, view?: string) => void
	reload: () => Promise<void>
}
type Display = Resource | Application
type Selection = { owner: Display; view: Display }

export const Viewer = function ({ r, w, send, busy, changeRow }: Props & { r: Resource }) {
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

const ResourceTools = function ({ r, send, busy }: Props & { r: Resource }) {
	const [preview, setPreview] = useState<{ view: View; base: number }>()
	const [error, setError] = useState("")
	const view = latest(r)
	const version = r.history.length
	const previous = r.history.at(-2)
	const [copy, setCopy] = useState(false)
	const [name, setName] = useState(r.title + " copy")
	const editable = !r.fixed && !r.choice
	return (
		<>
			<div className="row controls">
				<small>Version {version}</small>
				{!r.temporary && (
					<button onClick={() => setCopy(true)}>
						<Copy /> Make a copy
					</button>
				)}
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
			{copy && (
				<Modal title={"Copy this " + itemNoun(r)} close={() => setCopy(false)}>
					<label>
						Name
						<input value={name} maxLength={200} onChange={(e) => setName(e.target.value)} />
					</label>
					<p>A linked copy uses the original data. Changes appear in both places.</p>
					<p>A snapshot keeps this version and can’t be edited.</p>
					<div className="row">
						{[true, false].map((live) => (
							<button
								key={String(live)}
								className="primary"
								disabled={busy || !name.trim()}
								onClick={() => send({ op: "copy", id: r.id, version, live, title: name })}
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

const SaveButton = function ({ item, send, busy }: Pick<Props, "send" | "busy"> & { item: Display }) {
	return (
		<button
			className="primary"
			disabled={busy}
			onClick={() => send({ op: "keep", id: item.id, version: item.history.length })}
		>
			<Bookmark /> Save {itemNoun(item)}
		</button>
	)
}

const HomeButton = function ({ owner, view, w, send, busy }: Props & Selection) {
	const { resourceId, viewId } = referenceTo(view)
	if (w.home?.resourceId === resourceId && w.home.viewId === viewId)
		return <small className="saved-status"><Home /> Home on this device</small>
	return (
		<button disabled={busy} onClick={() => send({ op: "setHome", id: resourceId, view: viewId })}>
			<Home /> {owner.temporary ? "Save & set as Home" : "Set as Home"}
		</button>
	)
}

const ResultStatus = function ({ owner, view, conversation, ...props }: Props & Selection & {
	conversation?: string
}) {
	const noun = itemNoun(owner)
	const original = owner.task && owner.task !== conversation
	return (
		<div className={"row between result-status" + (owner.temporary ? "" : " saved")}>
			<div>
				{owner.temporary ? (
					<>
						<b>{original ? "Only in the original conversation" : "Only in this conversation"}</b>
						<small>Deleting {original ? "that" : "the"} conversation will also delete this {noun}.</small>
					</>
				) : (
					<>
						<b><CircleCheck /> Saved to Library</b>
						<small>Deleting the conversation won’t remove this {noun}.</small>
					</>
				)}
			</div>
			<div className="row result-buttons">
				{owner.temporary ? (
					<SaveButton {...props} item={owner} />
				) : (
					<button
						className="primary"
						onClick={() => props.open(owner.id, "Home", undefined, view.id === owner.id ? "" : view.id)}
					>
						Open {noun} <ArrowUpRight />
					</button>
				)}
				<HomeButton {...props} owner={owner} view={view} />
			</div>
		</div>
	)
}

const ItemContent = function ({ view, ...props }: Props & { view: Display }) {
	return view.kind === "application" ? (
		<LiveView key={view.id} apps={[view]} w={props.w} reload={props.reload} />
	) : (
		<Viewer {...props} r={view} />
	)
}

const ItemTools = function ({ view, inline, ...props }: Props & { view: Display; inline?: boolean }) {
	return view.kind === "application" ? (
		<ApplicationTools key={view.id} {...props} app={view} inline={inline} />
	) : (
		<ResourceTools key={view.id} {...props} r={view} />
	)
}

const InlineResult = function ({ view, task, ...props }: Props & { view: Display; task: Task }) {
	const [more, setMore] = useState(false)
	const owner = isRoot(view) ? view : props.w.items.find((i) => i.id === view.personalFor)
	if (!isRoot(owner)) return <p className="muted">This result is no longer available.</p>
	const hasTools = view.kind === "application" || !view.temporary || view.history.length > 1 || latest(view).kind === "compare"
	return (
		<div className="card stack inline-result">
			<ResultStatus {...props} owner={owner} view={view} conversation={task.id} />
			{view.title !== task.title && <h3>{view.title}</h3>}
			<ItemContent {...props} view={view} />
			<div className="row controls inline-actions">
				<ShareItem {...props} item={owner} view={view} />
				{hasTools && (
					<button className="plain" onClick={() => setMore(!more)}>
						<Ellipsis /> {more ? "Less" : "More"}
					</button>
				)}
			</div>
			{more && hasTools && (
				<div className="stack">
					<ItemTools {...props} view={view} inline />
				</div>
			)}
		</div>
	)
}

export const Work = function ({
	item,
	initialView,
	chatRequest,
	...props
}: Props & { item: Item; initialView?: string; chatRequest?: { id: string } }) {
	const { w, busy, open, send } = props
	const task = item.kind === "task" ? item : undefined
	const side = useSideChats(task, chatRequest)
	const [conversation, setConversation] = useState("")
	const [options, setOptions] = useState(false)
	const [composeOpen, setComposeOpen] = useState(false)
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
		setComposeOpen(true)
		requestAnimationFrame(() => editor.current?.focus())
	} : undefined
	const add = function (text: string) {
		const next = draft ? draft + "\n\n" + text : text
		if (next.length > 8000) return false
		setDraft(next)
		setComposeOpen(true)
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
	const life = async function (action: "settle" | "snooze" | "pin" | "reopen" | "delete", until?: number) {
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
			if (action === "delete") discard(w, { kind: "item", id: item.id })
			if (["delete", "settle", "snooze"].includes(action)) open("")
		}
	}
	const resource = resolveResource(w.items, item)
	const [chosenView, setChosenView] = useState(initialView)
	const root = isRoot(item) ? item : undefined
	const requested = chosenView ?? root?.preferredView
	const viewId = requested && w.items.some((i) => i.id === requested) ? requested : root?.defaultView
	const candidate = viewId && w.items.find((i) => i.id === viewId)
	const personal =
		root && candidate && candidate.kind === "application" && candidate.personalFor === root.id
			? candidate
			: undefined
	const current = personal ?? (item.kind === "application" && !item.defaultView ? item : undefined)
	const find = function (id?: string) {
		return resolveResource(
			w.items,
			w.items.find((i) => i.id === id),
		)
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
	const source = item.kind === "task" ? find(last?.resource ?? item.source) : resource
	const view = current ?? (resource && !resource.defaultView ? resource : undefined)
	const list = view?.kind === "resource" && editableList(view)
	const owner = root ?? resource
	const noun = itemNoun(item.kind === "live" ? resource : item)
	const data = root?.kind === "application" && w.items.find((i) => i.id === root.data)
	const replica = data && data.kind === "data" && data.replica
	const originalTask = [view?.task, owner?.task].find((id) => id && (w.index ?? w.items).some((i) => i.id === id))
	const canCompose = view && !owner?.temporary && !(view.kind === "application" && view.received)
	const immediate = w.policy.archiveDays === 0
	const example = task?.status === "finished" && task.messages.length === 2 &&
		task.activity.includes("Opened a built-in example")
	const toggle = (
		<button onClick={() => setOptions(!options)} className={options ? "side-active" : ""}>
			<Ellipsis /> {task ? "Options" : "More"}
		</button>
	)
	const content = (
		<div className="stack work">
			<div className="row between work-nav">
				{task || root?.temporary ? (
					<button className="plain" onClick={() => open("", "Conversations")}>
						<MessageSquare /> Conversations
					</button>
				) : (
					<button className="plain" onClick={() => open("", "Resources")}>
						<Library /> Library
					</button>
				)}
				{task ? (
					<div className="row controls">{sideButton}{toggle}</div>
				) : !root?.temporary && (
					<small className="saved-status"><CircleCheck /> Saved to Library</small>
				)}
			</div>
			<div className="row between work-title">
				<h1>{item.title}</h1>
				{!task && (
					<div className="row work-actions">
						{owner && view && <ShareItem {...props} item={owner} view={view} />}
						{owner && view && !owner.temporary && <HomeButton {...props} owner={owner} view={view} />}
						{toggle}
					</div>
				)}
			</div>
			{(item.life.pinned || status !== "active" || w.sharedIds?.includes(item.id) || item.kind === "live" ||
				resource?.fixed || personal) && (
				<div className="row work-state">
					{item.life.pinned && <small>Pinned</small>}
					{status === "snoozed" && <small>Returns {date(item.life.snoozeUntil)}</small>}
					{item.life.settledAt && (
						<small>
							{status === "archive" ? "Archived" : "Archives " + date(item.life.archiveAt)}
							{item.life.deleteAt && " · Automatic deletion " + date(item.life.deleteAt)}
						</small>
					)}
					{status !== "active" && <button onClick={() => life("reopen")}>Reopen</button>}
					{w.sharedIds?.includes(item.id) && <small>Shared</small>}
					{item.kind === "live" && <small>Linked copy of {resource?.title}</small>}
					{resource?.fixed && <small>Snapshot · View only</small>}
					{personal && personal.title !== item.title && <small>Layout · {personal.title}</small>}
				</div>
			)}
			<div hidden={!options}>
				<div className="card stack work-options">
					{root && <ViewPicker {...props} root={root} selected={personal} select={setChosenView} />}
					{view && <ItemTools {...props} view={view} />}
					<div className="row controls">
						{root && <ResourceSharing {...props} item={root} />}
						{task && (
							<button onClick={() => life("pin")}>
								<Pin /> {item.life.pinned ? "Unpin" : "Pin"}
							</button>
						)}
						{status === "active" && !root?.temporary && item.kind !== "data" && (
							<button onClick={() => setDialog("snooze")}>
								<Clock3 /> Snooze
							</button>
						)}
						{task && !item.life.settledAt && (
							<button disabled={running || sideRunning} onClick={() => life("settle")}>
								<Archive /> {immediate ? "Archive" : "Finish conversation"}
							</button>
						)}
						{task && (
							<button onClick={() => setDialog("share")}>
								<Share2 /> Share messages
							</button>
						)}
						{!root?.temporary && (
							<button
								className="danger"
								disabled={running || sideRunning}
								onClick={() => setDialog("delete")}
							>
								<Trash2 /> Delete {item.kind === "live" ? "linked copy" : noun}
							</button>
						)}
					</div>
					{task && !item.life.settledAt && !immediate && (
						<small>
							Finished conversations are archived after {w.policy.archiveDays}{" "}
							{w.policy.archiveDays === 1 ? "day" : "days"}.
						</small>
					)}
				</div>
			</div>
			{root && view && root.temporary && <ResultStatus {...props} owner={root} view={view} />}
			{root && replica && <SyncStatus id={root.id} replica={replica} send={send} />}
			{item.kind === "live" && resource?.defaultView && (
				<div className="card stack">
					<p>The layout used by this copy was deleted.</p>
					<button onClick={() => open(resource.id)}>Open {resource.title}</button>
				</div>
			)}
			{item.kind === "resource" && item.defaultView && latest(item).kind === "compare" && (
				<details className="card" open={!item.choice && !item.fixed}>
					<summary>{item.choice ? "Recorded decision" : "Compare original images"}</summary>
					<Tool
						view={latest(item)}
						version={item.history.length}
						choice={item.choice}
						busy={busy}
						onChoose={
							item.fixed || item.choice
								? undefined
								: (choice) => send({ op: "choose", id: item.id, version: item.history.length, choice })
						}
					/>
				</details>
			)}
			{view && (
				<>
					<div className="card stack">
						<ItemContent {...props} view={view} />
					</div>
					<div className="row between work-links">
						{originalTask && (
							<button className="plain" onClick={() => open(originalTask)}>
								<MessageSquare /> Original conversation <ArrowUpRight />
							</button>
						)}
						{root && <RecordPrompt w={w} reload={props.reload} item={root} />}
						{canCompose && (
							<button className="plain" onClick={() => setComposeOpen(!composeOpen)}>
								<MessagesSquare /> {composeOpen ? "Close composer" : list
									? "Customize this list or ask a question"
									: "Start a new conversation with this " + noun}
							</button>
						)}
					</div>
					{canCompose && (
						<div hidden={!composeOpen}>
							<small className="new-conversation">
								{view.kind === "application" || list
									? "Ask for a change to this " + noun + ". You’ll review any proposed changes before applying them."
									: view.fixed
										? "This snapshot stays unchanged. New results appear in a separate conversation."
										: "New results appear in a separate conversation. Edits to the original apply everywhere it’s used."}
							</small>
							<Compose
								key={view.id}
								{...props}
								app={view.kind === "application" ? view : undefined}
								source={view.kind === "resource" ? view : undefined}
							/>
						</div>
					)}
				</>
			)}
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
					{item.source && (
						<button onClick={() => open(item.source ?? "")}>
							Using {w.items.find((i) => i.id === item.source)?.title} <ChevronRight />
						</button>
					)}
					{item.messages.map((m, i) => {
						// The build stores its approved prompt independently. Don't show
						// the same request twice unless it was edited before approval.
						const accepted = item.messages[i - 1]?.appSuggestion
						if (m.build && accepted && item.messages[accepted.requestIndex]?.text === m.text) return null
						const linked = w.items.find((i) => i.id === m.resource)
						const recover = m.recover ? w.items.find((i) => i.id === m.recover) : undefined
						const result = linked?.kind === "application" ? linked : resolveResource(w.items, linked)
						const earlier = m !== last && (result?.kind === "application" || result?.id === last?.resource)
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
									<ApplicationTools {...props} app={recover} historyOnly />}
								{recover?.kind === "resource" && editableList(recover) && <ResourceHistory r={recover} />}
								{result && (result.defaultView || earlier ? (
									<button className="plain" onClick={() => open(result.id)}>
										{result.title} <ChevronRight />
									</button>
								) : (
									<InlineResult {...props} view={result} task={item} />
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
						{example && !item.life.settledAt && (
							<button className="plain" onClick={() => setComposeOpen(!composeOpen)}>
								<MessageSquare /> Continue conversation <ChevronDown />
							</button>
						)}
					</div>
					{sideRunning && (
						<small>Finish or stop the running side chat before closing or deleting this conversation.</small>
					)}
					{draft && (running || item.proposal) && (
						<small>Your unsent draft will be here when this conversation is ready.</small>
					)}
					{item.proposal && <ReviewRevision {...props} task={item} revise={revise} />}
					{!running && !item.life.settledAt && !item.proposal && (
						<div hidden={example && !composeOpen && !preparing}>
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
									clearSubmitted: () => setConversation(current => current === draft ? "" : current),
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

const DeleteReview = function ({ item, w, send, busy, close, confirm }: Props & {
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
	const removed = deletionSet(w.items, item)
	const dependencies = subjects(w, Date.now()).filter(
		(s) => !removed.has(s.id) && (!task || s.running) && s.requires.some((id) => removed.has(id)),
	)
	const shares = w.shares.filter((s) => Array.from(removed).some((id) => covers(w.items, s, id)))
	const viewCount = w.items.filter((i) => i.kind === "application" && i.personalFor === item.id).length
	const linked = new Set(task?.messages.map((message) => message.resource))
	for (const result of w.items) {
		if (result.kind === "application" && result.personalFor && linked.has(result.id)) linked.add(result.personalFor)
	}
	const results = task ? w.items.filter(isRoot).filter((r) => r.task === task.id || linked.has(r.id)) : []
	const running = task?.status === "working" || task?.sideChats?.some(runningTurn)
	const noun = item.kind === "live" ? "linked copy" : itemNoun(item)
	return (
		<Modal title={"Delete this " + noun + "?"} close={close}>
			<b>{item.title}</b>
			{task ? (
				<p>
					This permanently deletes the messages and unsaved results. Items saved to Library stay there.
					{sideCount > 0 && ` This also deletes all side chats (${sideCount}).`}
				</p>
			) : (
				<p>
					This permanently deletes the {noun} and its history.
					{item.kind === "live" && " The original stays in your Library."}
					{item.kind === "application" && !item.received && item.data &&
						" Its records will also be deleted. Independent sources stay in place."}
					{item.kind === "application" && item.received &&
						" This discards pending edits to your copy. The owner keeps the original."}
				</p>
			)}
			{viewCount > 0 && <p>This also removes your personal layouts ({viewCount}).</p>}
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
						{removed.has(result.id) ? (
							<small className="danger">
								This {itemNoun(result)} will be deleted
								{result.kind === "application" && result.data ? " along with its records" : ""}.
							</small>
						) : result.temporary ? (
							<small>Stays in the original conversation</small>
						) : (
							<small className="saved-status"><CircleCheck /> Saved to Library</small>
						)}
					</div>
					{result.temporary && <SaveButton send={send} busy={busy} item={result} />}
				</div>
			))}
			{dependencies.map((s) => (
				<p key={s.id}>Still needed by {w.items.find((i) => i.id === s.id)?.title}</p>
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
