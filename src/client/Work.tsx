import { conversationApp } from "../conversation"
import { deletionSet, isRoot } from "../resource-views"
import { discard, prepare } from "./PreparedActions"
import { ContentEditor } from "./ContentEditor"
import { isLocal } from "./offline"
import { useRef, useState } from "react"
import {
	ArrowUpRight,
	Clock3,
	Copy,
	Pin,
	Share2,
	Trash2,
	Check,
	History,
	ChevronRight,
	Undo2,
	MessagesSquare,
} from "lucide-react"
import {
	covers,
	latest,
	resolveResource,
	runningTurn,
	subjects,
	type Item,
	type Resource,
	type View,
} from "../shared"
import { section } from "../lifecycle"
import { type Panel, date } from "./api"
import { Compose, Modal, readImages } from "./Compose"
import { Sharing } from "./Sharing"
import { SidePanel, useSideChats } from "./SideChats"
import { ApplicationViewer, DataViewer, ReviewRevision, SaveActions, ViewPicker } from "./Applications"
import { RecordPrompt } from "./RecordPrompt"
import { ResourceSharing } from "./ResourceSharing"
import { Tool } from "./Tool"

type Props = Panel & { busy: boolean; open: (id: string) => void; reload: () => Promise<void> }
export const Viewer = function ({
	r,
	w,
	send,
	busy,
	open,
	inline = false,
	changeRow,
}: { r: Resource; inline?: boolean } & Props) {
	const [preview, setPreview] = useState<{ view: View; base: number }>()
	const [error, setError] = useState("")
	const view = latest(r)
	const version = r.history.length
	const previous = r.history.at(-2)
	const [editing, setEditing] = useState(false)
	const [copy, setCopy] = useState(false)
	const [name, setName] = useState(r.title + " copy")
	const [share, setShare] = useState(false)
	const [history, setHistory] = useState(false)
	const editable = !r.fixed && !r.choice
	return (
		<div className="card stack">
			<div className="row between">
				{r.temporary ? (
					<h3>{r.title}</h3>
				) : (
					<button className="plain" onClick={() => open(r.id)}>
						<h3>{r.title}</h3>
						{inline && <ArrowUpRight />}
					</button>
				)}
				<small>
					{r.temporary ? "Task only" : r.fixed ? "Snapshot" : "Live"} · v{version}
				</small>
			</div>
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
			<div className="row controls">
				{inline && <SaveActions view={r} w={w} send={send} />}
				{!r.temporary && (
					<>
						<button onClick={() => setShare(true)}>
							<Share2 /> {inline || view.kind === "compare" ? "Share" : "More sharing options"}
						</button>
						<button onClick={() => setCopy(true)}>
							<Copy /> Keep view
						</button>
					</>
				)}
				{editable && (view.kind === "chart" || view.kind === "document") && (
					<>
						<button onClick={() => setEditing(true)}>Edit {view.kind}</button>
						{editing && (
							<ContentEditor
								id={r.id}
								version={version}
								view={view}
								busy={busy}
								send={send}
								close={() => setEditing(false)}
							/>
						)}
					</>
				)}
				{previous && (
					<button onClick={() => setHistory(true)}>
						<History /> Versions
					</button>
				)}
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
			{w.shares.some((s) => s.item === r.id && s.mode === "decision" && s.version !== version) && (
				<p className="danger">
					An older decision link shows a different pair. It cannot submit. Revoke it and share the current
					version.
				</p>
			)}
			{preview && (
				<Modal title={"Preview replacement for v" + preview.base} close={() => setPreview(undefined)}>
					<Tool view={preview.view} />
					{preview.base !== version && (
						<p className="danger">This resource changed. Close and review the latest version.</p>
					)}
					<p>
						All live views will update. Earlier versions stay in history. Older decision links will stop
						accepting responses.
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
			{copy && (
				<Modal title="Keep a separate view" close={() => setCopy(false)}>
					<input value={name} onChange={(e) => setName(e.target.value)} />
					<p>
						A live view follows the original and keeps its data safe. A fixed snapshot preserves only this
						version.
					</p>
					<div className="row">
						{[true, false].map((live) => (
							<button
								key={String(live)}
								className="primary"
								disabled={!name.trim()}
								onClick={() => send({ op: "copy", id: r.id, version, live, title: name })}
							>
								{live ? "Keep live view" : "Save snapshot"}
							</button>
						))}
					</div>
				</Modal>
			)}
			{share && (
				<Modal title="Share this resource" close={() => setShare(false)}>
					<Sharing workspace={w} item={r} send={send} />
				</Modal>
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
	const [proposal, setProposal] = useState<{ index: number; text: string; active: boolean }>()
	const suggestion = task?.messages.findLast((message) => message.role === "assistant")?.appSuggestion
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
	const add = function (text: string) {
		const next = draft ? draft + "\n\n" + text : text
		if (next.length > 8000) return false
		setDraft(next)
		side.setOpen(false)
		editor.current?.focus()
		return true
	}
	const [deletion, setDeletion] = useState("")
	const [prepareError, setPrepareError] = useState(false)
	const deletionBase = (isLocal(w) ? "offline/" : "connected/") + w.revision
	const [dialog, setDialog] = useState<"snooze" | "delete" | "share" | "application">()
	const [until, setUntil] = useState("")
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
	const removed = deletionSet(w.items, item)
	const dependencies = subjects(w, now).filter(
		(s) => !removed.has(s.id) && (!task || s.running) && s.requires.some((id) => removed.has(id)),
	)
	const shares = w.shares.filter((s) => Array.from(removed).some((id) => covers(w.items, s, id)))
	const viewCount = w.items.filter((i) => i.kind === "application" && i.personalFor === item.id).length
	const running = item.kind === "task" && item.status === "working"
	const sideRunning = task?.sideChats?.some(runningTurn)
	const sideCount = task?.sideChats?.length ?? 0
	const sideButton = task && (!task.life.settledAt || sideCount > 0) && (
		<button className={side.open ? "side-active" : ""} onClick={() => side.setOpen(!side.open)}>
			{sideRunning ? <span className="spin" /> : <MessagesSquare />}
			Side chat{sideCount > 0 ? " · " + sideCount : ""}
		</button>
	)
	const last = item.kind === "task" ? item.messages.findLast((m) => m.resource) : undefined
	const source = item.kind === "task" ? find(last?.resource ?? item.source) : resource
	const lastItem = w.items.find(
		(i) => i.id === (last?.resource ?? (item.kind === "task" ? item.source : undefined)),
	)
	const app =
		lastItem?.kind === "application" && !lastItem.received && !lastItem.defaultView ? lastItem : undefined
	const sharedApp = current ?? app
	const shareApp = function () {
		setDialog("application")
	}
	const content = (
		<div className="stack">
			<div className="row between controls">
				<small className="eyebrow">
					{item.kind === "task"
						? "Conversation"
						: item.kind === "live"
							? "Live view"
							: item.kind === "application"
								? "Application"
								: item.kind === "data"
									? "Data"
									: resource?.fixed
										? "Snapshot"
										: "Resource"}{" "}
					· {status}{w.sharedIds?.includes(item.id) && " · Shared"}
				</small>
				{sideButton}
			</div>
			<h1>{item.title}</h1>
			<div className="row controls">
				{task && (
					<button onClick={() => life("pin")}>
						<Pin /> {item.life.pinned ? "Unpin" : "Pin"} task
					</button>
				)}
				{item.kind === "live" && resource && !resource.defaultView && (
					<SaveActions {...props} view={resource} />
				)}
				{status === "active" && !root?.temporary && item.kind !== "data" && (
					<button onClick={() => setDialog("snooze")}>
						<Clock3 /> Snooze
					</button>
				)}
				{status !== "active" && <button onClick={() => life("reopen")}>Reopen</button>}
				{task && !item.life.settledAt && (
					<button disabled={running || sideRunning} onClick={() => life("settle")}>
						<Check /> Settle
					</button>
				)}
				{item.kind === "task" && (
					<button onClick={() => setDialog("share")}>
						<Share2 /> Share messages
					</button>
				)}
				{!root?.temporary && (
					<button
						title="Delete"
						disabled={running || sideRunning}
						onClick={() => {
							setPrepareError(false)
							setDeletion(deletionBase)
							setDialog("delete")
						}}
					>
						<Trash2 />
					</button>
				)}
			</div>
			{status === "snoozed" && <p>Returns {date(item.life.snoozeUntil)}</p>}
			{item.kind === "live" && resource?.defaultView && (
				<div className="card stack">
					<p>Resource unavailable · the selected view was deleted.</p>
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
			{item.life.settledAt && (
				<p>
					Archive {date(item.life.archiveAt)} · Automatic deletion {date(item.life.deleteAt)}
				</p>
			)}
			{root && (
				<>
					<div className="row controls">
						<ResourceSharing w={w} send={send} reload={props.reload} item={root} />
						<RecordPrompt w={w} reload={props.reload} item={root} />
					</div>
					<ViewPicker {...props} root={root} selected={personal} select={setChosenView} />
				</>
			)}
			{current && (
				<>
					<ApplicationViewer key={current.id} {...props} onShare={shareApp} app={current} />
					{current.task && w.items.some((i) => i.id === current.task) && (
						<button onClick={() => open(current.task ?? "")}>
							Original conversation <ChevronRight />
						</button>
					)}
					{!current.received && <Compose key={"compose-" + current.id} {...props} app={current} />}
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
			{resource && !personal && !resource.defaultView && (
				<>
					<Viewer {...props} r={resource} />
					{resource.task && w.items.some((i) => i.id === resource.task) && (
						<button onClick={() => open(resource.task ?? "")}>
							Original conversation <ChevronRight />
						</button>
					)}
					<h2>Start a task with this resource</h2>
					<Compose {...props} source={resource} />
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
						const r = find(m.resource)
						const linked = w.items.find((i) => i.id === m.resource)
						return (
							<div key={i} className="stack">
								<div className={"message " + m.role}>
									<small>
										{m.role === "assistant" ? "D3" : m.role === "you" ? "You" : "Guest"}
										{m.role === "assistant" && !item.life.settledAt && (
											<button
												className="plain side-quote"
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
												<MessagesSquare /> Ask in side chat
											</button>
										)}
									</small>
									<p>{m.text}</p>
									{m.images && (
										<details>
											<summary>Two original images</summary>
											{m.images.map((src, n) => (
												<img style={{ width: "50%" }} key={n} src={src} />
											))}
										</details>
									)}
								</div>
								{linked?.kind === "application" &&
									(m === last && !linked.defaultView ? (
										<ApplicationViewer {...props} onShare={shareApp} app={linked} inline />
									) : (
										<button className="plain" onClick={() => open(linked.id)}>
											{linked.title}
											<ChevronRight />
										</button>
									))}
								{r &&
									(r.defaultView ? (
										<button onClick={() => open(r.id)}>
											{r.title}
											<ChevronRight />
										</button>
									) : (
										<Viewer {...props} r={r} inline />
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
					<details key={String(w.detailed)} open={w.detailed}>
						<summary>Activity · {item.status}</summary>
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
							Always show details for all tasks
						</label>
					</details>
					{sideRunning && (
						<small>Finish or stop the running side chat before settling or deleting this task.</small>
					)}
					{draft && (running || item.proposal) && (
						<small>Your unsent draft will be available when this task is ready.</small>
					)}
					{item.proposal && <ReviewRevision {...props} task={item} />}
					{!running && !item.life.settledAt && !item.proposal && (
						<Compose
							{...props}
							task={item}
							source={source}
							app={conversationApp(w.items, item)}
							draft={{ text: draft, change: setDraft, editor, side: side.start, suggestion: pending, preparing, prepare: prepareApp }}
						/>
					)}
					{dialog === "share" && (
						<Modal title="Share a snapshot" close={close}>
							<Sharing workspace={w} item={item} send={send} />
						</Modal>
					)}
				</>
			)}
			{dialog === "application" && sharedApp && (
				<Modal title="Share this view" close={close}>
					<Sharing key={sharedApp.id} workspace={w} item={sharedApp} send={send} />
				</Modal>
			)}
			{dialog === "snooze" && (
				<Modal title="Return to current work" close={close}>
					<div className="row">
						{[60, 1440, 10080, ...w.presets].map((minutes, i) => (
							<button key={i} onClick={() => life("snooze", Date.now() + minutes * 60000)}>
								{["In an hour", "Tomorrow", "In a week"][i] ?? minutes + " min"}
							</button>
						))}
					</div>
					<input type="datetime-local" value={until} onChange={(e) => setUntil(e.target.value)} />
					<button
						className="primary"
						disabled={!(Date.parse(until) > now)}
						onClick={() => life("snooze", Date.parse(until))}
					>
						Snooze
					</button>
					<small>Add your own return times in Settings.</small>
				</Modal>
			)}
			{dialog === "delete" && (
				<Modal title="Permanently delete?" close={close}>
					<b>{item.title}</b>
					<p>
						{isLocal(w)
							? "Reconnect to check active shares and confirm permanent deletion."
							: "This removes its history and ends " + shares.length + " reusable links." +
								(w.sharedIds?.some((id) => removed.has(id)) ? " Guests will also lose access to the deleted content." : "")}{" "}
						{item.kind === "task"
							? "Saved resources remain available. Task-only replies will be removed."
							: ""}
						{sideCount > 0 && ` This also deletes all side chats (${sideCount}).`}
					</p>
					{item.kind === "application" && !item.received && item.data && (
						<p>This also deletes its records and history. Independent sources stay in place.</p>
					)}
					{viewCount > 0 && <p>This also removes your personal views of this resource ({viewCount}).</p>}
					{item.kind === "application" && item.received && (
						<p>This deletes your working copy and discards pending edits. The owner keeps the resource.</p>
					)}
					{shares.map((s) => (
						<p key={s.id}>
							{s.mode} · {date(s.expires)}
						</p>
					))}
					{item.kind === "task" &&
						item.messages.map(
							(m, i) =>
								m.resource && (
									<p key={i}>
										{removed.has(m.resource) ? "Remove" : "Keep"}{" "}
										{w.items.find((i) => i.id === m.resource)?.title}
									</p>
								),
						)}
					{dependencies.map((s) => (
						<p key={s.id}>Protected by {w.items.find((i) => i.id === s.id)?.title}</p>
					))}
					{deletionBase !== deletion && <p>Work changed. Close this preview and review the latest details.</p>}
					{prepareError && <p className="danger">Could not save this reminder. Check browser storage.</p>}
					{isLocal(w) ? (
						<button onClick={() => {
							if (prepare(w, { kind: "item", id: item.id })) close()
							else setPrepareError(true)
						}}>Save deletion for review</button>
					) : <button
						className="danger"
						disabled={!!dependencies.length || deletionBase !== deletion}
						onClick={() => life("delete")}
					>
						Delete permanently
					</button>}
				</Modal>
			)}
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
