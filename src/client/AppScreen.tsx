import { useContext, useState, type ReactNode } from "react"
import {
	ArrowLeft, ChevronRight, Clock3, Ellipsis, History, MessageSquarePlus, Pencil, Search,
	Settings, SlidersHorizontal, Trash2, X,
} from "lucide-react"
import { conversationApps } from "../conversation"
import { section } from "../lifecycle"
import { isRoot, resolveView } from "../resource-views"
import { latest, resolveResource, type Item } from "../shared"
import { date, type Panel } from "./api"
import { AppIcon, Audience, ChooseIcon, iconName } from "./AppIcons"
import { AppHistory, ApplicationCopy, Connections, ViewPicker } from "./Applications"
import { Favorite } from "./Apps"
import { catalog, viewName } from "./item-labels"
import { Compose, Modal } from "./Compose"
import { OfflineContext } from "./connection"
import { QuickNav } from "./Navigation"
import { openDependency } from "./offline"
import { discard } from "./PreparedActions"
import { RecordPrompt } from "./RecordPrompt"
import { ResourceSharing, ShareItem, SyncStatus } from "./ResourceSharing"
import { Snooze } from "./Snooze"
import { CreateTemplate } from "./Templates"
import { Tool } from "./Tool"
import {
	DeleteReview, HomeButton, ItemContent, ResourceCopy, ResourceTools, Work,
	type Display, type WorkProps,
} from "./Work"

type AppEntry = Exclude<Item, { kind: "task" | "data" }>
type Props = WorkProps & {
	item: AppEntry
	initialView?: string
	pin: ReactNode
	search: () => void
	ask: Panel["send"]
}

const Identify = function ({ item, send, busy, close }: WorkProps & { item: Display; close: () => void }) {
	const [title, setTitle] = useState(item.title)
	const [icon, setIcon] = useState(iconName(item))
	return <Modal title="Rename or change icon" close={close}>
		<label>App name
			<input value={title} onChange={event => setTitle(event.target.value)} maxLength={200} />
		</label>
		<h3>Icon</h3>
		<ChooseIcon icon={icon} choose={setIcon} />
		<button className="primary" disabled={busy || !title.trim()} onClick={async () => {
			if (await send({ op: "identify", id: item.id, title: title.trim(), icon })) close()
		}}>Save changes</button>
	</Modal>
}

const Manage = function ({ root, view, select, ...props }: WorkProps & {
	root: Display; view: Display; select: (id: string) => void
}) {
	const { w, open, reload } = props
	const received = root.kind === "application" && root.received
	const data = root.kind === "application" && root.data
	const entries = root.kind === "resource" ? latest(root).kind !== "compare" : !!data
	const personal = view.kind === "application" && view.personalFor ? view : undefined
	return <div className="stack app-management">
		<section className="stack">
			<h3>Views</h3>
			<ViewPicker key={view.id} {...props} root={root} selected={personal} select={select} />
			{!received && <CreateTemplate {...props} app={root} />}
		</section>
		{entries && <section className="stack">
			<h3>Data</h3>
			<small>All views of {root.title} use these entries. Changes appear wherever the data is used.</small>
			{root.kind === "resource" && <details>
				<summary>View entries</summary>
				<Tool view={latest(root)} />
			</details>}
			<div className="row controls">
				<ResourceSharing {...props} item={root} />
				<RecordPrompt w={w} reload={reload} item={root} />
			</div>
		</section>}
		{view.kind === "application" && !view.received && !!view.bindings.length && <section>
			<h3>Connections</h3>
			<Connections key={view.id} {...props} app={view} />
		</section>}
		<section className="stack">
			<h3>Access</h3>
			{received ? <small>The owner manages access to this app.</small> : <>
				<Audience w={w} />
				<small>{w.sharedIds?.includes(view.id) || w.sharedIds?.includes(root.id)
					? "This app is shared. Check guest invitations and reusable links in Settings."
					: "Share this view or review other ways to give someone access."}</small>
				<div className="row controls">
					<ShareItem key={view.id} {...props} item={root} view={view} />
					<button onClick={() => open("", "Settings")}><Settings /> Manage access in Settings</button>
				</div>
			</>}
		</section>
		{(!received || personal) && <section className="stack">
			<h3>History</h3>
			<div className="row controls">
				{view.kind === "application" && <AppHistory key={view.id} {...props} app={view} />}
				{data && !received && <button onClick={() => open(data)}>Record history</button>}
				{root.kind === "resource" && <ResourceTools {...props} r={root} />}
			</div>
		</section>}
	</div>
}

const ConversationHistory = function ({ w, id, choose }: Pick<Props, "w"> & {
	id: string; choose: (id: string) => void
}) {
	const now = Date.now()
	const offline = useContext(OfflineContext)
	const rows = catalog(w, now).filter(item => item.kind === "task" &&
		("messages" in item ? conversationApps(w.items, item) : item.apps)?.includes(id))
		.sort((a, b) => Number(b.life.pinned) - Number(a.life.pinned) || b.updated - a.updated)
	if (!rows.length) return <p className="muted">No conversations about this app yet.</p>
	return <div className="rows">
		{rows.map(row => {
			const needsConnection = offline && !("messages" in row)
			const status = section(row.life, now)
			return <div key={row.id} className="library-entry">
				<button disabled={needsConnection} onClick={() => choose(row.id)}>
					<span className="grow">
						<b>{row.title}</b>
						<small>{"unread" in row && row.unread && "Unread · "}{status === "archive" ? "archived" : status} · {date(row.updated)}</small>
						{needsConnection && <small>Reconnect to open</small>}
					</span>
					<ChevronRight />
				</button>
			</div>
		})}
	</div>
}

type Mode = "ask" | "more" | "manage" | "history" | { task: string }
const titles = { ask: "Ask D3", more: "More", manage: "Manage app", history: "Conversation history" }

export const AppScreen = function ({ item, initialView, pin, search, ask, ...props }: Props) {
	const { w, busy, open, reload, send } = props
	const offline = useContext(OfflineContext)
	const root = isRoot(item) ? item : undefined
	const linked = item.kind === "live" ? resolveResource(w.items, item) : undefined
	const [chosen, select] = useState(initialView || root?.preferredView || root?.defaultView || root?.id)
	const [mode, setMode] = useState<Mode>()
	const [dialog, setDialog] = useState<"identify" | "delete" | "snooze">()
	const close = function () { setDialog(undefined) }
	const data = root?.kind === "application" && w.items.find(entry => entry.id === root.data)
	const replica = data && data.kind === "data" && data.replica
	const view = root && chosen ? resolveView(w.items, { resourceId: root.id, viewId: chosen })
		: linked && !linked.defaultView ? linked : undefined
	const now = Date.now()
	const snoozed = section(item.life, now) === "snoozed"
	const received = root?.kind === "application" && root.received
	const views = root ? catalog(w, now).filter(entry => entry.kind === "application" && entry.personalFor === root.id) : []
	const shared = w.workspaceGuests || w.sharedIds?.includes(item.id) || received
	const history = typeof mode === "object" ? w.items.find(i => i.id === mode.task) : undefined
	const choose = function (id: string) {
		select(id)
		if (!w.items.some(entry => entry.id === id) && root && !offline) void openDependency(root.id, reload)
	}
	const switchMode = function (next: Mode) {
		setMode(next)
		// Home only downloads its selected view. Fetch the other views when
		// managing the app, never by enumerating every app in the workspace.
		if (root && next === "manage" && !offline && views.some(entry => !("history" in entry)))
			void openDependency(root.id, reload)
	}
	const chooseConversation = function (id: string) {
		setMode({ task: id })
		if (!w.items.some(item => item.id === id) && !offline) void openDependency(id, reload)
	}
	const sendHere: Panel["send"] = async function (action, target) {
		if (action.op !== "run" && action.op !== "build" && action.op !== "review") return send(action, target)
		const result = await ask(action, target)
		if (result?.open && action.op !== "review") setMode({ task: result.open })
		return result
	}
	const share = root && view && <ShareItem key={view.id} {...props} item={root} view={view} />
	const remove = async function () {
		if (await send({ op: "life", id: item.id, action: "delete", revision: w.revision })) {
			discard(w, { kind: "item", id: item.id })
			open("", "Apps")
		}
	}
	return <div className={"app-screen" + (mode ? " panel-open" : "")}>
		<div className="stack app-surface">
			<div className="app-bar">
				<div className="row app-name">
					<AppIcon icon={iconName(item)} />
					<h1 className="grow" title={item.title}>{item.title}</h1>
					<button className={"d3-button" + (shared ? " is-shared" : "")} onClick={() => switchMode(view && root ? "ask" : "more")}>D3</button>
				</div>
				{root && views.length + Number(!root.defaultView) > 1 && <label className="view-switcher">
					<select title="View" value={chosen} onChange={event => choose(event.target.value)}>
						{!root.defaultView && <option value={root.id}>{viewName(root)}</option>}
						{views.map(entry => <option value={entry.id} key={entry.id}>{entry.title}</option>)}
					</select>
				</label>}
				<div className="row app-buttons">
					{view && root && <button className="primary" onClick={() => switchMode("ask")}>
						<MessageSquarePlus /> Ask D3
					</button>}
					{share}
					<button onClick={() => switchMode("more")}><Ellipsis /> More</button>
				</div>
			</div>
			{(snoozed || linked || (root?.kind === "resource" && root.fixed)) && <div className="row controls">
				{snoozed && <>
					<small>Returns {date(item.life.snoozeUntil)}</small>
					<button onClick={() => send({ op: "life", id: item.id, action: "reopen" })}>End snooze</button>
				</>}
				{linked && <button onClick={() => open(linked.id)}>Linked copy of {linked.title}</button>}
				{root?.kind === "resource" && root.fixed && <small>Snapshot · Read only</small>}
			</div>}
			{root && replica && <SyncStatus id={root.id} replica={replica} send={send} />}
			{root?.kind === "resource" && root.defaultView && latest(root).kind === "compare" && (
				<details className="card" open={!root.choice && !root.fixed}>
					<summary>{root.choice ? "Recorded decision" : "Compare original images"}</summary>
					<Tool view={latest(root)} version={root.history.length} choice={root.choice} busy={busy}
						onChoose={!root.fixed && !root.choice ? choice => send({
							op: "choose", id: root.id, version: root.history.length, choice,
						}) : undefined} />
				</details>
			)}
			{view ? <div className="card stack app-body"><ItemContent {...props} view={view} /></div> :
				<div className="card stack">
					<p>{offline ? "This view isn’t saved here. Reconnect to open it." : "This view is unavailable."}</p>
					<div className="row">
						{root && <button onClick={() => choose(root.defaultView ?? root.id)}>Use default view</button>}
						<button onClick={() => open("", "Apps")}>Back to Apps</button>
					</div>
				</div>}
		</div>
		{mode && <>
			<div className="panel-shade" onClick={() => setMode(undefined)} />
			<section className="context-panel">
				<div className="row between panel-title">
					{mode !== "ask" && mode !== "more" && <button className="plain" onClick={() => switchMode(typeof mode === "object" ? "history" : "more")}>
						<ArrowLeft />
					</button>}
					<h2 className="grow">{typeof mode === "object" ? "Conversation" : titles[mode]}</h2>
					<button className="plain" title="Close D3" onClick={() => setMode(undefined)}><X /></button>
				</div>
				<div className="stack panel-body" key={typeof mode === "object" ? mode.task : mode}>
					{typeof mode === "object" ? history?.kind === "task" ?
						<Work {...props} item={history} send={sendHere} open={(id, page, chat, target) => {
							if (id !== item.id && !views.some(entry => entry.id === id)) return open(id, page, chat, target)
							if (id !== item.id) choose(id)
							else if (target) choose(target)
							setMode(undefined)
						}} />
						: <p>{w.index?.some(row => row.id === mode.task) ? "Opening…" : "Conversation unavailable."}</p>
					: mode === "history" && root ? <ConversationHistory w={w} id={root.id} choose={chooseConversation} />
					: mode === "manage" && root && view ? <Manage {...props} send={sendHere} root={root} view={view} select={select} />
					: <>
						{view && root && mode === "ask" && <>
							<small>New conversation</small>
							<Compose key={view.id} {...props} send={sendHere} app={view} source={root.kind === "resource" ? root : undefined} />
						</>}
						{(!view || !root || mode !== "ask") && <Audience w={w} />}
						<div className="row controls panel-actions">
							{root && view && mode !== "ask" && <button onClick={() => switchMode("ask")}><MessageSquarePlus /> Ask D3</button>}
							{root && <button onClick={() => switchMode("history")}><History /> Conversation history</button>}
							{share}
							{root && view && <button onClick={() => switchMode("manage")}><SlidersHorizontal /> Manage app</button>}
						</div>
						<div className="panel-routes stack">
							<QuickNav open={(id, page) => { setMode(undefined); open(id, page) }} />
							<div className="row controls">
								<button onClick={search}><Search /> Search all work</button>
								<button onClick={() => open("", "Settings")}><Settings /> Settings</button>
							</div>
						</div>
						<div className="row controls panel-organize">
							{root && <Favorite {...props} id={root.id} />}
							{root && !received && <button disabled={offline} onClick={() => setDialog("identify")}><Pencil /> Rename or change icon</button>}
							{root && view && <HomeButton {...props} view={view} />}
							{root?.kind === "application" && <ApplicationCopy {...props} app={root} />}
							{root?.kind === "resource" && <ResourceCopy {...props} r={root} />}
							{!snoozed && <button onClick={() => setDialog("snooze")}><Clock3 /> Snooze</button>}
							{pin}
						</div>
						<div className="panel-delete">
							<button className="plain danger" onClick={() => setDialog("delete")}>
								<Trash2 /> Delete {linked ? "linked copy" : "app"}
							</button>
						</div>
					</>}
				</div>
			</section>
		</>}
		{dialog === "identify" && root && <Identify {...props} item={root} close={close} />}
		{dialog === "snooze" && <Snooze presets={w.presets} close={close} confirm={async until => {
			if (await send({ op: "life", id: item.id, action: "snooze", until })) {
				close()
				open("", "Apps")
			}
		}} />}
		{dialog === "delete" && <DeleteReview {...props} item={item} close={close} confirm={remove} />}
	</div>
}
