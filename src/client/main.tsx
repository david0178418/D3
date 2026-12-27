import { GuestSwitcher, GuestWorkspace } from "./GuestWorkspace"
import { ManagedSignIn } from "./Managed"
import { DesktopSetup, WorkspaceSwitcher, InstallHelp, Welcome } from "./Companion"
import { lockManaged, managedAccount, managedLocked, subscribeManagedLock } from "./managed-session"
import { useDesktopActivity } from "./DesktopSettings"
import { SelectiveStorage, SelectivePin, SelectiveRows, remoteRows } from "./Selective"
import type { AITarget } from "../remote-ai-protocol"
import { useEffect, useRef, useState, useSyncExternalStore } from "react"
import { createRoot } from "react-dom/client"
import {
	Archive,
	AppWindow,
	Database,
	ChartColumn,
	ChevronRight,
	CircleCheck,
	Clock3,
	FileText,
	Home,
	Images,
	Layers3,
	ListChecks,
	Menu,
	MessageSquare,
	Pin,
	Plus,
	Search,
	Settings as Gear,
	X,
} from "lucide-react"
import { z } from "zod"
import {
	latest,
	modelAction,
	pending,
	resolveResource,
	resultSchema,
	runningTurn,
	type Action,
	type Item,
	type Workspace,
} from "../shared"
import { records, sourceFields } from "../bindings"
import { section } from "../lifecycle"
import { PendingContext, OfflineContext, submitModel, checkSubmission, clearSubmission } from "./connection"
import { PreparedActions } from "./PreparedActions"
import { SubmissionStatus } from "./SubmissionStatus"
import { Sync, Recovery } from "./Sync"
import {
	selectItem,
	snapshot,
	readCopy,
	refreshCopy,
	project,
	queueAction,
	queueRow,
	hasCopy,
	forgetCopy,
	type Copy,
} from "./offline"
import type { Mutation } from "../applications"
import { ownerReceiptSchema } from "../owner-protocol"
import { ManagedFailure } from "../managed-protocol"
import { authorizationRefused, call, chooseWorkspace, date, hosted, params, RequestDenied, workspaceKey, selectionChanged, ownerKey, Incompatible, Unavailable } from "./api"
import { Compose, Examples } from "./Compose"
import { RecordPrompt } from "./RecordPrompt"
import { ReceiveResource } from "./ResourceSharing"
import { Work, Viewer } from "./Work"
import { LiveView } from "./Applications"
import { isRoot, resolveView } from "../resource-views"
import { GuestPage } from "./Sharing"
import { Settings } from "./Settings"

const tabs = [
	{ name: "Home", icon: Home },
	{ name: "Conversations", icon: MessageSquare },
	{ name: "Resources", icon: Layers3 },
	{ name: "Snoozed", icon: Clock3 },
	{ name: "Settled", icon: CircleCheck },
	{ name: "Archive", icon: Archive },
	{ name: "Settings", icon: Gear },
]
const Pair = function ({ invitation }: { invitation?: string }) {
	const [error, setError] = useState("")
	const [name, setName] = useState("My phone")
	const [number, setNumber] = useState(sessionStorage.getItem("number"))
	const request = async function () {
		try {
			const { code } = z
				.object({ token: z.string(), code: z.string() })
				.parse(await call("/pair", { invitation, name }))
			forgetCopy()
			sessionStorage.setItem("number", code)
			setNumber(code)
			params.delete("pair")
			history.replaceState(null, "", "/")
		} catch (e) {
			setError(String(e))
		}
	}
	return (
		<div className="guest stack">
			<h1>D3</h1>
			{number ? (
				<>
					<h2>Approve {number} on your desktop</h2>
					<p>If five minutes have passed, ask for a new invitation.</p>
					<button
						onClick={() => {
							void call("/cancel-pair", {}).catch(() => {})
							localStorage.removeItem("desktop")
							sessionStorage.removeItem("number")
							location.replace("/")
						}}
					>
						Cancel
					</button>
				</>
			) : invitation ? (
				<>
					<h2>Pair this browser</h2>
					<p>Use only your own phone. This gives full owner access.</p>
					<input value={name} onChange={(e) => setName(e.target.value)} maxLength={60} />
					<button className="primary" onClick={request}>
						Request approval
					</button>
				</>
			) : (
				<p>
					{localStorage.getItem("desktop") && "Owner access expired or was revoked. This copy is locked. "}
					Open D3 on your computer. To pair this browser, go to Settings → Owner devices in D3.
				</p>
			)}
			{error}
		</div>
	)
}

const iconFor = function (items: Item[], item: Item) {
	if (item.kind === "task") return MessageSquare
	if (item.kind === "application") return AppWindow
	if (item.kind === "data") return Database
	const r = resolveResource(items, item)
	if (!r) return Layers3
	return { compare: Images, chart: ChartColumn, list: ListChecks, document: FileText }[latest(r).kind]
}
const searchable = function (item: Item, items: Item[]) {
	if (item.kind === "data") return (item.title + " " + JSON.stringify(records(item))).toLowerCase()
	const views = items.filter((i) => i.kind === "application" && i.personalFor === item.id)
	const titles = [item.title, ...views.map((i) => i.title)].join(" ")
	if (item.kind === "application") {
		const data = items.find((i) => i.id === item.data)
		if (data?.kind === "data") return (titles + " " + JSON.stringify(records(data))).toLowerCase()
	}
	const r = resolveResource(items, item)
	const data =
		item.kind === "task" ? item.messages.map((m) => m.text) : r?.history.filter((v) => v.kind !== "compare")
	return [titles, JSON.stringify(data), r?.choice?.note].join(" ").toLowerCase()
}

const matchingChat = function (item: Item, query: string) {
	if (!query || item.kind !== "task") return
	return item.sideChats?.find((chat) =>
		chat.turns.some(
			({ prompt, result }) =>
				prompt.toLowerCase().includes(query) ||
				(result && "reply" in result && result.reply.toLowerCase().includes(query)),
		),
	)
}

const App = function () {
	const [w, setW] = useState<Workspace>()
	const [locked, setLocked] = useState(false)
	const refused = useSyncExternalStore(subscribeManagedLock, managedLocked)
	const [tab, setTab] = useState("Home")
	const [selected, setSelected] = useState(sessionStorage.getItem("item") ?? "")
	const [openedView, setOpenedView] = useState<string>()
	const [chatRequest, setChatRequest] = useState<{ id: string }>()
	const [search, setSearch] = useState("")
	const [menu, setMenu] = useState(false)
	const [offline, setOffline] = useState(false)
	const [busy, setBusy] = useState(false)
	const [error, setError] = useState("")
	const [now, setNow] = useState(Date.now())
	const revision = useRef("")
	const confirmed = useRef<Workspace | undefined>(undefined)
	const [copy, setCopy] = useState<Copy>()
	const [storage, setStorage] = useState("")
	const [alternatives, setAlternatives] = useState<Unavailable["alternatives"]>([])
	const [previous, setPrevious] = useState<Copy>()
	const [draft, setDraft] = useState<{ source: string; mutation: Mutation }>()
	useDesktopActivity(!!w?.background, busy || !!draft || !!copy?.pending.length)
	const sending = useRef(false)
	const invitation = params.get("pair") ?? undefined
	const load = async function (force = true) {
		const token = ownerKey()
		if (params.has("pair")) {
			setLocked(true)
			return
		}
		if (!token) {
			forgetCopy()
			setLocked(true)
			return
		}
		const run = async function () {
			if (token !== ownerKey()) return
			let live: Workspace | undefined
			try {
				live = await snapshot(force ? "" : revision.current)
				if (token !== ownerKey()) return
				if (!live) {
					setNow(Date.now())
					return
				}
				setAlternatives([])
				if (live.historyMissing)
					setError("Desktop history changed. Review restored work before making further edits.")
				checkSubmission(live)
				if (live.workspaceId && live.deviceId && live.checkpoint && navigator.locks) {
					const result = await refreshCopy(live)
					if (token !== ownerKey()) return
					setCopy(result.copy)
					setStorage("")
					setPrevious(undefined)
					live = result.w
					confirmed.current = live
					setW(project(result.copy, live))
				} else {
					forgetCopy()
					setCopy(undefined)
					setW(live)
				}
				revision.current = live.revision
				setLocked(false)
				sessionStorage.removeItem("number")
				setOffline(false)
				setNow(Date.now())
			} catch (e) {
				revision.current = ""
				if (token !== ownerKey()) return
				if (authorizationRefused(e) || e instanceof RequestDenied) {
					confirmed.current = undefined
					if (hosted && managedAccount()) lockManaged()
					else forgetCopy()
					clearSubmission()
					setStorage(e instanceof ManagedFailure ? e.message : "")
					setLocked(true)
					setW(undefined)
					setCopy(undefined)
					setDraft(undefined)
					return
				}
				if (managedLocked()) return
				if (hosted && managedAccount()) setLocked(false)
				if (
					live &&
					(e instanceof z.ZodError ||
						(e instanceof DOMException && e.name !== "TimeoutError" && e.name !== "AbortError"))
				) {
					confirmed.current = undefined
					try {
						localStorage.setItem(workspaceKey("d3-incomplete"), live.workspaceId + "/" + live.deviceId)
					} catch {
						forgetCopy()
					}
					setW(live)
					setOffline(false)
					setPrevious(await readCopy().catch(() => undefined))
					setCopy(undefined)
					setLocked(false)
					setStorage(
						"Offline copy incomplete. Check browser storage and free space. The previous copy was preserved.",
					)
					return
				}
				if (e instanceof Incompatible || e instanceof Unavailable || e instanceof ManagedFailure) setStorage(e.message)
				if (e instanceof Unavailable) setAlternatives(e.alternatives)
				if (e instanceof SyntaxError || e instanceof z.ZodError)
					setStorage(
						"Incomplete workspace download. Using the previous copy until a complete download succeeds.",
					)
				confirmed.current = undefined
				setOffline(true)
				try {
					const saved = await readCopy()
					if (saved && token === ownerKey()) {
						setW(project(saved))
						setCopy(saved)
						setNow(Date.now())
					}
				} catch {
					setStorage("Cannot read this offline copy. Reconnect to rebuild it.")
				}
			}
		}
		if (navigator.locks) await navigator.locks.request("d3-sync", run)
		else await run()
	}
	useEffect(() => {
		let stopped = false
		let timer: number | undefined
		const repeat = async function () {
			timer = undefined
			await load(false)
			// Each managed poll requires a fresh authorization at the coordinator.
			// Writes, explicit retries and foregrounding still refresh immediately.
			const delay = hosted && managedAccount() ? (document.hidden ? 30000 : 5000) : 1100
			if (!stopped) timer = window.setTimeout(repeat, delay)
		}
		const retry = function () {
			void load()
		}
		const visibility = function () {
			if (!hosted || !managedAccount()) return retry()
			if (document.hidden || timer === undefined) return
			clearTimeout(timer)
			void repeat()
		}
		const changed = function (e: StorageEvent) {
			if (e.key && selectionChanged(e.key)) {
				sessionStorage.removeItem("item")
				location.reload()
			} else if (!e.key || e.key === "desktop" || e.key === workspaceKey("d3-owner-key")) location.reload()
			else if (e.key === workspaceKey("d3-change")) retry()
		}
		const saved = async function () {
			try {
				const latest = await readCopy()
				if (latest) {
					setCopy(latest)
					const live = confirmed.current
					if (
						!live ||
						(live.workspaceId === latest.confirmed.workspaceId && live.deviceId === latest.confirmed.deviceId)
					)
						setW(project(latest, live))
				}
				localStorage.setItem(workspaceKey("d3-change"), crypto.randomUUID())
			} catch {
				setStorage("Could not refresh the local preview.")
			} finally {
				retry()
			}
		}
		window.addEventListener("online", retry)
		window.addEventListener("storage", changed)
		window.addEventListener("d3-saved", saved)
		document.addEventListener("visibilitychange", visibility)
		selectItem(selected)
		const savedFor = ownerKey()
		let starting = true
		if (savedFor && !managedLocked() && !invitation && !sessionStorage.getItem("number")) {
			void readCopy().then(saved => {
				if (!starting || stopped || !saved || ownerKey() !== savedFor || confirmed.current) return
				setW(project(saved))
				setOffline(true)
				setCopy(saved)
			}).catch(() => {})
		}
		void repeat().finally(() => { starting = false })
		return () => {
			stopped = true
			clearTimeout(timer)
			window.removeEventListener("online", retry)
			window.removeEventListener("storage", changed)
			window.removeEventListener("d3-saved", saved)
			document.removeEventListener("visibilitychange", visibility)
		}
	}, [])
	useEffect(() => {
		if (!copy) return
		const expiry = Math.min(
			...copy.confirmed.items.flatMap((i) => (i.kind === "data" && i.replica ? [i.replica.expires] : [])),
		)
		if (!Number.isFinite(expiry)) return
		const timer = window.setTimeout(
			() => {
				setW((previous) => (previous ? project(copy, confirmed.current) : previous))
				void load()
			},
			Math.min(2147483647, Math.max(0, expiry - Date.now())),
		)
		return () => clearTimeout(timer)
	}, [copy])
	const open = function (id: string, page = "Home", chat?: string, view?: string) {
		selectItem(id)
		if (id && !offline && w?.index?.some(row =>
			(row.id === id || row.personalFor === id) && !w.items.some(i => i.id === row.id))) void load()
		sessionStorage.setItem("item", id)
		setChatRequest(chat ? { id: chat } : undefined)
		setOpenedView(view)
		setTab(page)
		setSelected(id)
		setSearch("")
		setMenu(false)
		setError("")
		window.scrollTo(0, 0)
	}
	const send = async function (action: Action, target?: AITarget) {
		if (sending.current || !w) return
		sending.current = true
		setError("")
		setBusy(true)
		try {
			if (
				copy?.pending.length &&
				(action.op === "replaceDefault" ||
					action.op === "policy" ||
					action.op === "deleteSide" ||
					(action.op === "life" && action.action === "delete"))
			)
				throw new RequestDenied("Finish syncing edits before deletion or retention changes.")
			const result = offline
				? await queueAction(w, action)
				: resultSchema.parse(
						modelAction(action) ? await submitModel(w, "/action", action, undefined, target) : await call("/action", action),
					)
			if (result.open && result.open !== selected) selectItem(result.open)
			await load()
			if (result.open && result.open !== selected) open(result.open)
			if (action.op === "setHome") sessionStorage.removeItem("item")
			return result
		} catch (e) {
			setError(
				e instanceof TypeError
					? "Connection lost. Check for changes before retrying."
					: e instanceof Error
						? e.message
						: "Could not save.",
			)
			await load()
		} finally {
			sending.current = false
			setBusy(false)
		}
	}
	if (locked || refused) return invitation || sessionStorage.getItem("number") ? <Pair invitation={invitation} /> : <Welcome status={storage} />
	const recovery = alternatives.length > 0 && <section className="stack">
		<b>Open a different workspace</b>
		{alternatives.map(entry => <button key={entry.id} onClick={() => chooseWorkspace(entry.id)}>{entry.name}</button>)}
	</section>
	if (!w) {
		const managed = hosted && managedAccount()
		const waiting = managed ? "Waiting for your desktop" : "Desktop unreachable. No complete local copy here. Reconnect to finish setup."
		return (
			<div className="guest stack">
				<h2>{offline ? waiting : "Opening your workspace…"}</h2>
				{storage}
				{recovery}
				<button onClick={() => void load()}>Retry</button>
				<ManagedSignIn />
				<GuestSwitcher />
				{offline && managed && !alternatives.length && <DesktopSetup />}
			</div>
		)
	}
	const attached = new Set(
		w.items.flatMap((i) => (i.kind === "application" && !i.personalFor ? [i.data] : [])),
	)
	const hidden = new Set(w.index?.filter(row => row.hidden).map(row => row.id))
	const items = w.items
		.filter(i => !hidden.has(i.id))
		.filter((i) => !(i.kind === "application" && i.personalFor) && !(i.kind === "data" && attached.has(i.id)))
		.filter((i) => !isRoot(i) || !i.temporary)
		.sort((a, b) => Number(pending(w.items, b)) - Number(pending(w.items, a)) || b.updated - a.updated)
	const selectedItem = w.items.find((i) => i.id === selected)
	const owner = selectedItem?.kind === "application" && selectedItem.personalFor
	const item = owner ? w.items.find((i) => i.id === owner) : selectedItem
	const pins = (w.index ?? items).filter((i) => i.kind === "task" && i.life.pinned && section(i.life, now) === "active")
	const query = search.toLowerCase()
	const chatMatches = new Map<string, string>()
	const remote = remoteRows(w, tab, query, now)
	const visible = items.filter((i) => {
		if (search) {
			if (searchable(i, w.items).includes(query)) return true
			const match = matchingChat(i, query)
			if (match) chatMatches.set(i.id, match.id)
			return !!match
		}
		const where = section(i.life, now)
		if (tab === "Conversations") return where === "active" && i.kind === "task"
		if (tab === "Resources") return where === "active" && i.kind !== "task"
		return where === tab.toLowerCase()
	})
	const rows = function (list: Item[]) {
		return (
			<div className="rows">
				{list.map((i) => {
					const Icon = iconFor(items, i)
					const match = chatMatches.get(i.id)
					const status = section(i.life, now)
					const waiting = pending(w.items, i)
					const info =
						i.kind === "task"
							? i.sideChats?.some(runningTurn)
								? "Side chat working"
								: i.status
							: i.kind === "live"
								? "Live view"
								: i.kind === "application"
									? "Application"
									: i.kind === "data"
										? "Data"
										: i.fixed
											? "Snapshot"
											: "Resource"
					const data = i.kind === "application" && w.items.find((d) => d.id === i.data)
					const copy = data && data.kind === "data" && data.replica
					const description = match
						? "Side chat"
						: status === "active"
							? i.kind === "task"
								? "Task"
								: info
							: status
					const access = copy && (copy.access === "read" ? "View only" : "Shared")
					const sync = copy && (copy.error ? "Sync paused" : copy.online ? access : "Offline")
					return (
						<div key={i.id} className="library-entry">
							<button className="grow" onClick={() => open(i.id, "Home", match)}>
								<span className={"tile " + i.kind}>
									<Icon />
								</span>
								<span className="grow">
									<b>{i.title}</b>
									<small>
										{w.sharedIds?.includes(i.id) && "Shared · "}{sync || description} ·{" "}
										{copy && copy.pending.length > 0 && `${copy.pending.length} pending · `}
										{date(status === "snoozed" ? i.life.snoozeUntil : i.updated)}
									</small>
								</span>
								{i.life.pinned && <Pin />}
								{waiting ? (
									<span className="tag">{i.kind === "task" && i.proposal ? "Review" : "Choose"}</span>
								) : (
									i.kind === "task" && <small>{info}</small>
								)}
								<ChevronRight />
							</button>
							{(i.kind === "application" || (i.kind === "resource" && latest(i).kind !== "compare")) && (
								<RecordPrompt item={i} w={w} reload={load} />
							)}
						</div>
					)
				})}
			</div>
		)
	}
	const changeRow = async function (source: string, mutation: Mutation) {
		if (sending.current || !w) return
		sending.current = true
		setBusy(true)
		setError("")
		try {
			if (hasCopy(w)) await queueRow(w, source, mutation)
			else {
				const item = w.items.find((i) => i.id === source)
				if (item?.kind !== "resource") throw Error("Missing resource.")
				ownerReceiptSchema.parse(
					await call("/owner-write", {
						source,
						mutation,
						fields: sourceFields(item),
						operation: crypto.randomUUID(),
						workspaceId: w.workspaceId,
						deviceId: w.deviceId,
						checkpoint: w.checkpoint,
					}),
				)
			}
			setDraft(undefined)
			if (!hasCopy(w)) await load()
		} catch (e) {
			setError("Not saved. " + String(e))
			if (hasCopy(w)) setDraft({ source, mutation })
		} finally {
			sending.current = false
			setBusy(false)
		}
	}
	const props = {
		w,
		send,
		busy: busy || !!draft,
		open,
		reload: load,
		changeRow: w.workspaceId ? changeRow : undefined,
	}
	const atHome = tab === "Home" && !search && !selected
	const home = atHome && w.home ? resolveView(w.items, w.home) : undefined
	const firstTask = atHome && !(w.index ?? items).some((item) => item.kind === "task")
	const compose = firstTask || tab === "New task"
	return (
		<OfflineContext value={offline}>
			<PendingContext value={!!copy?.pending.length}>
				<div className="app">
					<header>
						<button onClick={() => setMenu(true)}>
							<Menu /> D3
						</button>
						<button onClick={() => open("", "New task")}>
							<Plus /> New task
						</button>
					</header>
					{menu && <div className="shade" onClick={() => setMenu(false)} />}
					<aside className={menu ? "shown" : ""}>
						<div className="brand">
							<img src="/icon-192.png" />
							<b>Workspace</b>
							<button onClick={() => setMenu(false)}>
								<X />
							</button>
						</div>
						<WorkspaceSwitcher w={w} busy={busy || !!draft} />
						<GuestSwitcher />
						<button className="primary" onClick={() => open("", "New task")}>
							<Plus /> New task
						</button>
						<label className="search">
							<Search />
							<input
								placeholder="Search all work"
								value={search}
								onChange={(e) => {
									setSelected("")
									setSearch(e.target.value)
									setTab("Home")
								}}
								onKeyDown={(e) => {
									if (e.key === "Enter") setMenu(false)
								}}
							/>
						</label>
						{search && <button onClick={() => setMenu(false)}>Show {visible.length + remote.length} results</button>}
						<nav>
							{tabs.map(({ icon: Icon, name }) => (
								<button
									className={!item && !search && tab === name ? "active" : ""}
									key={name}
									onClick={() => open("", name)}
								>
									<Icon />
									{name}
								</button>
							))}
						</nav>
						{pins.length > 0 && (
							<nav>
								<small className="eyebrow">Pinned</small>
								{pins.map((i) => (
									<button key={i.id} onClick={() => open(i.id)}>
										<Pin />
										<span>{i.title}</span>
									</button>
								))}
							</nav>
						)}
						{(!w.background || offline || busy) && (
							<div className="connection">
								<i className={offline ? "off" : ""} />
								{offline
									? "Disconnected · retrying"
									: busy
										? "Saving…"
										: copy?.pending.length
											? "Saved locally · pending"
											: copy
												? "Synced with desktop"
												: "Desktop connected"}
							</div>
						)}
					</aside>
					<main className={atHome || item?.kind === "application" ? "wide" : undefined}>
						<ManagedSignIn controls={tab === "Settings"} />
						{!w.desktop && <InstallHelp />}
						<SubmissionStatus w={w} open={open} />
						<PreparedActions w={w} open={open} />
						{storage && <p className="danger">{storage}</p>}
						{recovery}
						{draft && (
							<div className="card">
								Unsaved · {JSON.stringify(draft.mutation)}
								<button onClick={() => changeRow(draft.source, draft.mutation)}>Try saving again</button>
								<button onClick={() => setDraft(undefined)}>Discard</button>
							</div>
						)}
						{copy && (offline || copy.pending.length > 0) && (
							<Sync copy={copy} reload={load} offline={offline} />
						)}
						{error && (
							<button className="toast" onClick={() => setError("")}>
								{error}
								<X />
							</button>
						)}
						{w.notices?.map((n) => (
							<div key={n.id} className="card row resource-notice">
								<span className="grow">
									<b>{n.title}</b> ·{" "}
									{n.reason === "deleted"
										? "The owner deleted this resource"
										: n.reason === "expired"
											? "The invitation expired"
											: "The owner revoked access"}
									. D3 removed the shared copy, personal views and pending edits. Conversations, independent
									work and copies outside D3 remain. Data sent to providers cannot be recalled.
								</span>
								<button onClick={() => send({ op: "dismissNotice", id: n.id })}>Dismiss</button>
							</div>
						))}
						{item && w.index && <SelectivePin copy={copy} id={item.id} reload={load} />}
						{item ? (
							<Work
								key={selected}
								item={item}
								initialView={owner ? selected : openedView}
								chatRequest={chatRequest}
								{...props}
							/>
						) : tab === "Settings" ? (
							<Settings {...props}>
								{(previous || copy) && <SelectiveStorage copy={copy ?? previous} reload={load} />}
								{copy && <Recovery live={w} copy={copy} reload={load} />}
							</Settings>
						) : (
							<div className="stack page">
								{atHome ? (
									<>
										<div className="row between">
											<div>
												<small className="eyebrow">Home</small>
												<h1>{home?.title ?? "Resource unavailable"}</h1>
											</div>
											{w.home && home && (
												<button
													onClick={() =>
														w.home &&
														open(
															w.home.resourceId,
															"Home",
															undefined,
															w.home.viewId === w.home.resourceId ? "" : w.home.viewId,
														)
													}
												>
													Open resource <ChevronRight />
												</button>
											)}
										</div>
										{home?.kind === "application" ? (
											<section className="card stack">
												<LiveView apps={[home]} w={w} reload={load} />
											</section>
										) : home ? (
											<Viewer {...props} r={home} />
										) : (
											<div className="card stack">
												<p>Open a resource and choose Set as Home, or return to a conversation.</p>
												<div className="row">
													<button onClick={() => open("", "Resources")}>Browse resources</button>
													<button onClick={() => open("", "Conversations")}>View conversations</button>
												</div>
											</div>
										)}
									</>
								) : (
									<div>
										<small className="eyebrow">
											{search
												? "All conversations and resources"
												: new Date(now).toLocaleDateString([], {
														weekday: "long",
														month: "long",
														day: "numeric",
													})}
										</small>
										<h1>{search ? "Search results" : selected ? w.index?.some(row => row.id === selected) ? offline ? "Not saved here. Reconnect to open this item." : "Opening…" : "Resource unavailable" : tab}</h1>
									</div>
								)}
								{tab === "Resources" && <ReceiveResource {...props} />}
								{compose && <Compose {...props} />}
								{tab !== "New task" && visible.length > 0 && rows(visible)}
								{compose && <Examples send={send} busy={busy} />}
								<SelectiveRows w={w} tab={tab} query={query} now={now} open={open} offline={offline} />
								{!visible.length && !remote.length && !atHome && !selected && tab !== "New task" && (
									<p className="muted">
										{search
											? "No matches. Search includes snoozed and archived work."
											: tab === "Settled"
												? "Settled work moves straight to Archive unless you set a delay."
												: "Nothing here yet."}
									</p>
								)}
							</div>
						)}
					</main>
				</div>
			</PendingContext>
		</OfflineContext>
	)
}
const root = document.getElementById("root")
if (!root) throw Error("Workspace unavailable")
const guest = params.get("guest")
const invite = z.uuid().safeParse(params.get("invite"))
const workspace = z.uuid().safeParse(params.get("workspace"))
createRoot(root).render(guest ? <GuestPage id={guest} /> :
	invite.success && workspace.success ? <GuestWorkspace workspace={workspace.data} invite={invite.data} /> :
	params.has("invite") ? <Welcome /> : <App />)
