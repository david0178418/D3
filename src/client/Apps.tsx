import { useContext, useState } from "react"
import { ChevronRight, LayoutGrid, MessageSquarePlus, Plus, Search, Star, X } from "lucide-react"
import { section } from "../lifecycle"
import { date, type Panel } from "./api"
import { AppIcon, iconName } from "./AppIcons"
import { OfflineContext } from "./connection"
import { Modal } from "./Compose"
import { catalog, itemType, viewMatches, type Entry } from "./item-labels"
import { ReceiveResource } from "./ResourceSharing"

export type Open = (id: string, page?: string, chat?: string, view?: string) => void
type Props = Panel & { open: Open; busy: boolean }

export const Favorite = function ({ w, send, id, busy, compact }: Panel & { id: string; busy: boolean; compact?: boolean }) {
	const active = !!w.appPreferences?.[id]?.favorite
	const unavailable = useContext(OfflineContext) && !w.items.some(item => item.id === id)
	const action = active ? "Remove from favorites" : "Add to favorites"
	return <button className={"star" + (active ? " starred" : "")} title={unavailable ? "Reconnect to change favorites" : action}
		disabled={busy || unavailable} onClick={() => send({ op: "favorite", id, favorite: !active })}>
		<Star fill={active ? "currentColor" : "none"} />{!compact && action}
	</button>
}

export const Apps = function (props: Props & { now: number }) {
	const { w, open, now } = props
	const offline = useContext(OfflineContext)
	const [creating, setCreating] = useState(false)
	const [search, setSearch] = useState("")
	const query = search.trim().toLowerCase()
	const entries = catalog(w, now)
	const local = new Set(w.items.map(item => item.id))
	const matches = viewMatches(entries, query)
	const apps = entries.filter(item => item.kind === "resource" || item.kind === "live" ||
		(item.kind === "application" && !item.personalFor))
		.sort((a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: "base", numeric: true }) || a.id.localeCompare(b.id))
	const counts = new Map<string, number>()
	for (const { title } of apps) counts.set(title, (counts.get(title) ?? 0) + 1)
	const active = apps.filter(item => section(item.life, now) === "active")
	const starred = (item: Entry) => w.appPreferences?.[item.id]?.starredAt ?? 0
	const favorites = active.filter(item => w.appPreferences?.[item.id]?.favorite).sort((a, b) => starred(b) - starred(a))
	const visited = (item: Entry) => w.appPreferences?.[item.id]?.recent ?? 0
	const recent = active.filter(visited).sort((a, b) => visited(b) - visited(a)).slice(0, 5)
	const filtered = query ? apps.filter(item => matches.has(item.id) ||
		[item.title, itemType(item), iconName(item), iconName(item).replace(/([a-z])([A-Z])/g, "$1 $2")].some(value => value.toLowerCase().includes(query))) : apps
	const name = (item: Entry) => item.title + ((counts.get(item.title) ?? 0) > 1 ? " · " + item.id.slice(0, 6) : "")
	const row = function (item: Entry) {
		const match = matches.get(item.id)
		const cached = local.has(match?.id ?? item.id) && local.has(item.id)
		const snoozed = section(item.life, now) === "snoozed"
		const info = [match ? "View · " + match.title : item.kind === "live" ? "Linked copy" : itemType(item)]
		if (!cached) info.push(offline ? "Reconnect to open" : "On desktop")
		if (snoozed) info.push("Snoozed until " + date(item.life.snoozeUntil))
		if (w.sharedIds?.includes(item.id) || ("received" in item && item.received)) info.push("Shared")
		return <div key={item.id} className="library-entry">
			<button className="grow" onClick={() => open(item.id, "Apps", undefined, match?.id)}>
				<AppIcon icon={iconName(item)} />
				<span className="grow"><b>{name(item)}</b><small>{info.join(" · ")}</small></span>
				<ChevronRight />
			</button>
			{item.kind !== "live" && <Favorite {...props} id={item.id} compact />}
		</div>
	}
	return <div className="stack page apps-page">
		<div className="row between">
			<h1>Apps</h1>
			<button className="primary" onClick={() => setCreating(true)}><Plus /> New app</button>
		</div>
		<label className="search app-search">
			<Search /><input type="search" placeholder="Search apps and views" value={search} onChange={event => setSearch(event.target.value)} />
			{search && <button className="plain" onClick={() => setSearch("")}><X /></button>}
		</label>
		{!query && <>
			<section className="stack">
				<h2>Favorites</h2>
				{favorites.length ? <div className="favorite-apps">
					{favorites.map(item => <button key={item.id} onClick={() => open(item.id, "Apps")}>
						<AppIcon icon={iconName(item)} /><span>{name(item)}</span>
						{!local.has(item.id) && <small>{offline ? "Reconnect to open" : "On desktop"}</small>}
					</button>)}
				</div> : <div className="row empty-favorites"><Star /> Star an app below to keep it here.</div>}
			</section>
			<section className="stack">
				<h2>Recent</h2>
				{recent.length ? <div className="rows">{recent.map(row)}</div> : <small>Apps you open will appear here.</small>}
			</section>
		</>}
		<section className="stack app-index">
			<h2>All apps <small>{filtered.length}</small></h2>
			{filtered.length ? <div className="rows">{filtered.map(row)}</div> : query
				? <p>No matching apps or views.</p>
				: <button onClick={() => setCreating(true)}>Create your first app</button>}
		</section>
		<ReceiveResource {...props} />
		{creating && <Modal title="New app" close={() => setCreating(false)}>
			<div className="rows home-actions">
				<button onClick={() => open("", "New app")}>
					<span className="tile task"><MessageSquarePlus /></span>
					<span className="grow"><b>Describe what you want</b><small>Ask D3 to make an app in a new conversation.</small></span>
					<ChevronRight />
				</button>
				<button onClick={() => open("", "Templates")}>
					<span className="tile"><LayoutGrid /></span>
					<span className="grow"><b>Browse templates</b><small>Try an example privately. No model needed.</small></span>
					<ChevronRight />
				</button>
			</div>
		</Modal>}
	</div>
}
