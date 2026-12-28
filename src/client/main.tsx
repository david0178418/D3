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
	Database,
	ChevronRight,
	Menu,
	MessageSquare,
	Pin,
	Plus,
	Search,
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
	openDependency,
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
import { Compose, Examples, useNewDraft } from "./Compose"
import { PickerExamples } from "./Composition"
import { Navigation, QuickNav } from "./Navigation"
import { StarterHome, isEmptyDashboard } from "./StarterHome"
import { catalog, itemType, viewMatches } from "./item-labels"
import { AppIcon, Audience, iconName } from "./AppIcons"
import { Apps, type Open } from "./Apps"
import { AppScreen } from "./AppScreen"
import { TemplateGallery } from "./Templates"
import { Work, ReplyDrafts } from "./Work"
import { isRoot, resolveView } from "../resource-views"
import { GuestPage } from "./Sharing"
import { Settings } from "./Settings"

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

const searchable = function (item: Item, items: Item[]) {
	if (item.kind === "data") return (item.title + " " + JSON.stringify(records(item))).toLowerCase()
	if (item.kind === "application") {
		const data = items.find((i) => i.id === item.data)
		if (data?.kind === "data") return (item.title + " " + JSON.stringify(records(data))).toLowerCase()
	}
	const r = resolveResource(items, item)
	const data =
		item.kind === "task" ? item.messages.map((m) => m.text) : r?.history.filter((v) => v.kind !== "compare")
	return [item.title, JSON.stringify(data), r?.choice?.note].join(" ").toLowerCase()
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

const BetaNotice = function () {
	const [dismissed, setDismissed] = useState(() => !!localStorage.getItem("d3-beta-dismissed"))
	if (dismissed) return null
	return (
		<div className="card row resource-notice">
			<span className="grow"><b>D3 is in beta.</b> Keep a separate copy of important information.</span>
			<button onClick={() => {
				setDismissed(true)
				localStorage.setItem("d3-beta-dismissed", "1")
			}}>Dismiss beta notice</button>
		</div>
	)
}

// Only New app follows the first completed creation. Navigating away
// cancels the redirect without cancelling the user's request.
const OpenCreation = function ({ w, task, open }: { w: Workspace; task: string; open: Open }) {
	const result = w.items.find(item => isRoot(item) && item.task === task)
	const id = result?.id
	useEffect(() => {
		if (id) open(id, "Apps")
	}, [id, open])
	return null
}

const historyTabs = [
	{ name: "Conversations", status: "active", title: "Active" },
	{ name: "Settled", status: "settled", title: "Settled" },
	{ name: "Snoozed", status: "snoozed", title: "Snoozed" },
	{ name: "Archive", status: "archive", title: "Archived" },
] as const

const App = function () {
	const [w, setW] = useState<Workspace>()
	const newDraft = useNewDraft(w)
	const appDraft = useNewDraft(w)
	const [drafts, update] = useState<Record<string, string>>({})
	const [creating, setCreating] = useState("")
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
	const composing = [newDraft, appDraft].some(draft => draft.text || draft.images || draft.loading) || Object.values(drafts).some(Boolean)
	useDesktopActivity(!!w?.background, busy || composing || !!draft || !!copy?.pending.length)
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
					update({})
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
		setCreating("")
		const row = id ? w?.items.find(item => item.id === id) ?? w?.index?.find(entry => entry.id === id) : undefined
		if (row?.kind === "application" && row.personalFor) {
			view = id
			id = row.personalFor
		}
		selectItem(id)
		if (!offline) {
			const visit = row?.kind === "resource" || row?.kind === "application" ? id :
				!id && page === "Home" ? w?.home?.resourceId : undefined
			// Count intentional opening separately from the browser's cache
			// LRU. A refreshed card or a background sync never comes here.
			if (visit) void call("/action", { op: "visit", id: visit }).catch(() => undefined).then(() => load())
			else if (id && !w?.items.some(item => item.id === id)) void load()
		}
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
	const send = async function (action: Action, target?: AITarget, inPanel = false) {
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
			const next = result.open && result.open !== selected ? result.open : undefined
			if (next && (inPanel || action.op === "review")) {
				await openDependency(next, load)
			} else {
				if (next) selectItem(next)
				await load()
				if (next) {
					open(next)
					if (tab === "New app" && (action.op === "run" || action.op === "build")) setCreating(next)
				}
			}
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
		.sort((a, b) => Number(pending(w.items, b)) - Number(pending(w.items, a)) || b.updated - a.updated)
	const selectedItem = w.items.find((i) => i.id === selected)
	const owner = selectedItem?.kind === "application" && selectedItem.personalFor
	const item = owner ? w.items.find((i) => i.id === owner) : selectedItem
	const query = search.toLowerCase()
	const chatMatches = new Map<string, string>()
	const entries = catalog(w, now)
	const matchingViews = viewMatches(entries, query)
	const remote = remoteRows(w, tab, query, now, matchingViews)
	const visible = items.filter((i) => {
		if (search) {
			if (matchingViews.has(i.id) || itemType(resolveResource(w.items, i) ?? i).toLowerCase().includes(query) || searchable(i, w.items).includes(query)) return true
			const match = matchingChat(i, query)
			if (match) chatMatches.set(i.id, match.id)
			return !!match
		}
		const where = section(i.life, now)
		if (tab === "Conversations") return where === "active" && i.kind === "task"
		return where === tab.toLowerCase()
	})
	const rows = function (list: Item[]) {
		return (
			<div className="rows">
				{list.map((i) => {
					const match = chatMatches.get(i.id)
					const view = matchingViews.get(i.id)
					const status = section(i.life, now)
					const waiting = pending(w.items, i)
					const type = itemType(resolveResource(w.items, i) ?? i)
					const data = i.kind === "application" && w.items.find((d) => d.id === i.data)
					const copy = data && data.kind === "data" && data.replica
					const access = copy && (copy.access === "read" ? "View only" : "Shared")
					const sync = copy && (copy.error ? "Sync paused" : copy.online ? access : "Offline")
					return (
						<div key={i.id} className="library-entry">
							<button className="grow" onClick={() => open(i.id, "Home", match, view?.id)}>
								{i.kind === "task" || i.kind === "data" ?
									<span className={"tile " + i.kind}>{i.kind === "task" ? <MessageSquare /> : <Database />}</span>
									: <AppIcon icon={iconName(i)} />}
								<span className="grow">
									<b>{i.title}</b>
									<small>
										{i.kind === "task" && i.unread && "Unread · "}
										{match ? "Side chat" : view ? "View · " + view.title : type} ·{" "}
										{status !== "active" && status + " · "}
										{sync ? sync + " · " : w.sharedIds?.includes(i.id) && "Shared · "}
										{copy && copy.pending.length > 0 && `${copy.pending.length} pending · `}
										{date(status === "snoozed" ? i.life.snoozeUntil : i.updated)}
									</small>
								</span>
								{i.life.pinned && <Pin />}
								{i.kind === "task" && (i.status === "working" || i.sideChats?.some(runningTurn)) && <i className="spin" title="Working" />}
								{waiting ? (
									<span className="tag">{i.kind === "task" ? "Review" : "Choose"}</span>
								) : (
									i.kind === "task" && <small>{i.sideChats?.some(runningTurn) ? "Side chat working" : i.status}</small>
								)}
								<ChevronRight />
							</button>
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
				if (item?.kind !== "resource") throw Error("This item is unavailable.")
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
	const starter = home?.kind === "application" && isEmptyDashboard(w.items, home) ? home : undefined
	const homeApp = !starter && home && w.items.find(entry => entry.id === w.home?.resourceId)
	const app = homeApp || item
	const openedApp = app && app.kind !== "task" && app.kind !== "data" ? app : undefined
	const missing = w.index?.some(row => row.id === selected)
		? offline ? "Not saved here. Reconnect to open this item." : "Opening…"
		: "This item is unavailable"
	const heading = search ? "Search results" : selected ? missing : tab === "Archive" ? "Archived" : tab
	const caption = search ? "All work" : tab === "New conversation" ? "Conversations" :
		new Date(now).toLocaleDateString([], { weekday: "long", month: "long", day: "numeric" })
	const openHome = function () {
		if (w.home) open(w.home.resourceId, "Home", undefined, w.home.viewId === w.home.resourceId ? "" : w.home.viewId)
	}
	const examples = <><Audience w={w} /><Examples send={send} busy={props.busy} /></>
	const pin = (id: string) => w.index && <SelectivePin copy={copy} id={id} reload={load} />
	const history = historyTabs.some(({ name }) => name === tab)
	const unread = new Set(entries.flatMap(item =>
		item.kind === "task" && item.unread ? [section(item.life, now)] : []))
	const compose = tab === "New conversation" || tab === "New app"
	const workspace = (
		<OfflineContext value={offline}>
			<PendingContext value={!!copy?.pending.length}>
				<div className={"app" + (openedApp ? " in-app" : "")}>
					{!openedApp && <header>
						<button onClick={() => setMenu(true)}>
							<Menu /> D3
						</button>
						<button onClick={() => open("", "New conversation")}>
							<Plus /> New conversation
						</button>
					</header>}
					{!openedApp && <QuickNav open={open} active={item?.kind === "task" || history || tab === "New conversation" ? "Conversations"
						: tab === "Templates" || tab === "New app" ? "Apps" : tab} />}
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
						<button className="primary" onClick={() => open("", "New conversation")}>
							<Plus /> New conversation
						</button>
						<label className="search">
							<Search />
							<input
								placeholder="Search all work"
								value={search}
								onChange={(e) => {
									selectItem("")
									setSelected("")
									sessionStorage.removeItem("item")
									setSearch(e.target.value)
									setTab("Home")
								}}
								onKeyDown={(e) => {
									if (e.key === "Enter") setMenu(false)
								}}
							/>
						</label>
						{search && <button onClick={() => setMenu(false)}>Show {visible.length + remote.length} results</button>}
						<Navigation send={send} busy={props.busy} offline={offline} w={w} item={item} selected={selected} tab={search ? "" : tab} now={now} open={open} />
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
					<main className={openedApp ? "wide open-app" : atHome ? "wide" : compose ? "compose-page" : undefined}>
						{creating && selected === creating && <OpenCreation task={creating} w={w} open={open} />}
						{!openedApp && <BetaNotice />}
						<ManagedSignIn controls={tab === "Settings"} />
						{!w.desktop && !openedApp && <InstallHelp />}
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
										? "The owner deleted this item"
										: n.reason === "expired"
											? "The invitation expired"
											: "The owner revoked access"}
									. D3 removed the shared copy, personal views and pending edits. Conversations, independent
									work and copies outside D3 remain. Data sent to providers cannot be recalled.
								</span>
								<button onClick={() => send({ op: "dismissNotice", id: n.id })}>Dismiss</button>
							</div>
						))}
						{openedApp ? (
							<AppScreen
								key={JSON.stringify([openedApp.id, selected, openedView, home?.id])}
								{...props}
								item={openedApp}
								initialView={home?.id ?? (owner ? selected : openedView)}
								ask={(action, target) => send(action, target, true)}
								search={() => setMenu(true)}
								pin={pin(openedApp.id)}
							/>
						) : item && (item.kind === "task" || item.kind === "data") ? (
							<>
								{pin(item.id)}
								<Work key={selected} item={item} chatRequest={chatRequest} {...props} />
							</>
						) : tab === "Apps" && !selected ? (
							<Apps {...props} now={now} />
						) : tab === "Templates" && !selected ? (
							<TemplateGallery {...props} />
						) : tab === "Settings" ? (
							<Settings {...props}>
								{(previous || copy) && <SelectiveStorage copy={copy ?? previous} reload={load} />}
								{copy && <Recovery live={w} copy={copy} reload={load} />}
							</Settings>
						) : (
							<div className={starter ? "stack page starter" : "stack page"}>
								{starter ? (
									<StarterHome {...props} dashboard={starter} openHome={openHome}>
										{examples}
										<section className="stack">
											<h2>Have your own idea?</h2>
											<Compose {...props} newDraft={newDraft} />
										</section>
									</StarterHome>
								) : atHome ? (
									<div className="card stack">
										<h1>Home is unavailable</h1>
										<p>Open another app and choose Set as Home, or try again when connected.</p>
										<div className="row">
											<button onClick={() => open("", "Apps")}>Browse apps</button>
											<button onClick={() => open("", "Conversations")}>View conversations</button>
											<button onClick={() => void load()}>Try again</button>
										</div>
									</div>
								) : (
									<div>
										<small className="eyebrow">{caption}</small>
										<h1>{heading}</h1>
									</div>
								)}
								{selected && <button onClick={() => open("", "Apps")}>Back to Apps</button>}
								{history && !selected && <div className="row controls conversation-tabs">
									{historyTabs.map(({ name, status, title }) =>
										<button key={name} className={tab === name ? "primary" : ""} onClick={() => open("", name)}>
											{title}
											{unread.has(status) && <i className="new-reply" title="Unread" />}
										</button>)}
								</div>}
								{compose && !selected && <>
									<small>{tab === "New app" ? "Describe what you want. Your new app opens when it’s ready." :
										"Start without an app or previous conversation."}</small>
									<Compose {...props} createApp={tab === "New app"} newDraft={tab === "New app" ? appDraft : newDraft} />
								</>}
								{!compose && !selected && visible.length > 0 && rows(visible)}
								{tab === "New conversation" && examples}
								{!selected && <SelectiveRows rows={remote} matches={matchingViews} open={open} offline={offline} />}
								{!visible.length && !remote.length && !atHome && !selected && !compose && (
									<p className="muted">
										{search
											? "No matches. Search includes snoozed and archived work."
											: tab === "Settled"
												? "No settled conversations yet."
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
	return <ReplyDrafts value={{ drafts, update }}>
		<PickerExamples value={examples}>{workspace}</PickerExamples>
	</ReplyDrafts>
}
const root = document.getElementById("root")
if (!root) throw Error("Workspace unavailable")
const guest = params.get("guest")
const invite = z.uuid().safeParse(params.get("invite"))
const workspace = z.uuid().safeParse(params.get("workspace"))
createRoot(root).render(guest ? <GuestPage id={guest} /> :
	invite.success && workspace.success ? <GuestWorkspace workspace={workspace.data} invite={invite.data} /> :
	params.has("invite") ? <Welcome /> : <App />)
