import { useEffect, useRef, useState } from "react"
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
	pending,
	resolveResource,
	resultSchema,
	runningTurn,
	workspaceSchema,
	type Action,
	type Item,
	type Workspace,
} from "../shared"
import { records } from "../bindings"
import { section } from "../lifecycle"
import { AuthError, call, date, params } from "./api"
import { Compose, Examples } from "./Compose"
import { RecordPrompt } from "./RecordPrompt"
import { ReceiveResource } from "./ResourceSharing"
import { Work } from "./Work"
import { GuestPage } from "./Sharing"
import { Settings } from "./Settings"

const tabs = [
	{ name: "Today", icon: Home },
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
			const { token, code } = z
				.object({ token: z.string(), code: z.string() })
				.parse(await call("/pair", { invitation, name }))
			localStorage.setItem("desktop", token)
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
				<p>Open D3 on your computer. To pair this browser, go to Settings → Owner devices in D3.</p>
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
	const [tab, setTab] = useState("Today")
	const [selected, setSelected] = useState(sessionStorage.getItem("item") ?? "")
	const [initialChat, setInitialChat] = useState<string>()
	const [search, setSearch] = useState("")
	const [menu, setMenu] = useState(false)
	const [offline, setOffline] = useState(false)
	const [busy, setBusy] = useState(false)
	const [error, setError] = useState("")
	const [now, setNow] = useState(Date.now())
	const revision = useRef("")
	const seq = useRef(0)
	const sending = useRef(false)
	const invitation = params.get("pair") ?? undefined
	const load = async function () {
		const id = ++seq.current
		try {
			const data = await call("/workspace", { revision: revision.current, onlineProviders: true, claudeCode: true, chatgptPlan: true })
			if (id !== seq.current) return
			if (data) {
				const workspace = workspaceSchema.parse(data)
				setW(workspace)
				revision.current = workspace.revision
				setLocked(false)
				sessionStorage.removeItem("number")
			}
			setOffline(false)
			setNow(Date.now())
		} catch (e) {
			if (id !== seq.current) return
			if (e instanceof AuthError) {
				setLocked(true)
				setW(undefined)
				revision.current = ""
			} else setOffline(true)
		}
	}
	useEffect(() => {
		let stopped = false
		let timer: number
		const repeat = async function () {
			await load()
			if (!stopped) timer = window.setTimeout(repeat, 1100)
		}
		void repeat()
		return () => {
			stopped = true
			clearTimeout(timer)
		}
	}, [])
	const open = function (id: string, page = "Today", chat?: string) {
		sessionStorage.setItem("item", id)
		setInitialChat(chat)
		setTab(page)
		setSelected(id)
		setSearch("")
		setMenu(false)
		setError("")
		window.scrollTo(0, 0)
	}
	const send = async function (action: Action) {
		if (sending.current || offline) return
		sending.current = true
		setError("")
		setBusy(true)
		try {
			const result = resultSchema.parse(await call("/action", action))
			await load()
			if (result.open && result.open !== selected) open(result.open)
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
	if (locked) return <Pair invitation={invitation} />
	if (!w)
		return (
			<div className="guest">
				<h2>{offline ? "Desktop unreachable. Reconnecting…" : "Opening your workspace…"}</h2>
			</div>
		)
	const attached = new Set(
		w.items.flatMap((i) => (i.kind === "application" && !i.personalFor ? [i.data] : [])),
	)
	const items = w.items
		.filter((i) => !(i.kind === "application" && i.personalFor) && !(i.kind === "data" && attached.has(i.id)))
		.filter((i) => i.kind !== "resource" || !i.temporary)
		.sort((a, b) => Number(pending(w.items, b)) - Number(pending(w.items, a)) || b.updated - a.updated)
	const item = w.items.find((i) => i.id === selected && !(i.kind === "resource" && i.temporary))
	const active = items.filter((i) => section(i.life, now) === "active")
	const pins = active.filter((i) => i.life.pinned)
	const query = search.toLowerCase()
	const chatMatches = new Map<string, string>()
	const visible = items.filter((i) => {
		if (search) {
			if (searchable(i, w.items).includes(query)) return true
			const match = matchingChat(i, query)
			if (match) chatMatches.set(i.id, match.id)
			return !!match
		}
		const where = section(i.life, now)
		if (tab === "Today") return where === "active" && !i.life.pinned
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
					const description =
						match ? "Side chat" : status === "active" ? (i.kind === "task" ? "Task" : info) : status
					const access = copy && (copy.access === "read" ? "View only" : "Shared")
					const sync = copy && (copy.error ? "Sync paused" : copy.online ? access : "Offline")
					return (
						<div key={i.id} className="library-entry">
							<button className="grow" onClick={() => open(i.id, "Today", match)}>
								<span className={"tile " + i.kind}>
									<Icon />
								</span>
								<span className="grow">
									<b>{i.title}</b>
									<small>
										{sync || description} · {copy && copy.pending.length > 0 && `${copy.pending.length} pending · `}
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
	const props = { w, send, busy: busy || offline, open, reload: load }
	const dashboard = tab === "Today" && !search
	return (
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
							setTab("Today")
						}}
						onKeyDown={(e) => {
							if (e.key === "Enter") setMenu(false)
						}}
					/>
				</label>
				{search && <button onClick={() => setMenu(false)}>Show {visible.length} results</button>}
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
						{offline ? "Disconnected · retrying" : busy ? "Saving…" : "Desktop connected"}
					</div>
				)}
			</aside>
			<main>
				{offline && (
					<div className="warning">Desktop unreachable. Changes are paused until reconnection.</div>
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
							. D3 removed the shared copy, personal views and pending edits. Conversations, independent work
							and copies outside D3 remain. Data sent to providers cannot be recalled.
						</span>
						<button onClick={() => send({ op: "dismissNotice", id: n.id })}>Dismiss</button>
					</div>
				))}
				{item ? (
					<Work key={item.id} item={item} initialChat={initialChat} {...props} />
				) : tab === "Settings" ? (
					<Settings {...props} />
				) : (
					<div className="stack page">
						<div>
							<small className="eyebrow">
								{search
									? "All conversations and resources"
									: new Date(now).toLocaleDateString([], { weekday: "long", month: "long", day: "numeric" })}
							</small>
							<h1>{search ? "Search results" : dashboard ? "Your workspace" : tab}</h1>
						</div>
						{tab === "Resources" && <ReceiveResource {...props} />}
						{(dashboard || tab === "New task") && <Compose {...props} />}
						{dashboard && pins.length > 0 && (
							<section>
								<h2>Pinned</h2>
								{rows(pins)}
							</section>
						)}
						{tab !== "New task" && visible.length > 0 && (
							<section>
								{dashboard && <h2>Current work</h2>}
								{rows(visible)}
							</section>
						)}
						{(dashboard || tab === "New task") && (
							<>
								{!items.length && (
									<p className="welcome">
										Start with an example. Make a choice or edit an item, then pin what you want to keep.
										Settle the conversation when you’re done.
									</p>
								)}
								<Examples send={send} busy={busy || offline} />
							</>
						)}
						{!visible.length && !dashboard && tab !== "New task" && (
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
	)
}
const root = document.getElementById("root")
if (!root) throw Error("Workspace unavailable")
const guest = params.get("guest")
createRoot(root).render(guest ? <GuestPage id={guest} /> : <App />)
