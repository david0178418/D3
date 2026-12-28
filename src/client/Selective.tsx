import { AppIcon, iconName } from "./AppIcons"
import { itemType, viewMatches, type Entry } from "./item-labels"
import { useContext, useMemo, useState } from "react"
import { Check, ChevronRight, CloudDownload, Database, MessageSquare } from "lucide-react"
import { section } from "../lifecycle"
import type { Item, Workspace } from "../shared"
import { date } from "./api"
import { OfflineContext } from "./connection"
import { clearRecent, setOfflinePin, openDependency, type Copy } from "./offline"
import { cacheLayout } from "./SelectiveCache"

type Matches = ReadonlyMap<string, Entry>
export const remoteRows = function (w: Workspace, tab: string, query: string, now: number, matches: Matches) {
	if (!w.index) return []
	const local = new Set(w.items.map((item) => item.id))
	return w.index
		.filter((item) => {
			if (local.has(item.id) || (item.expires !== undefined && item.expires <= now))
				return false
			if (item.hidden) return false
			if (query) return [item.title, itemType(item)].join(" ").toLowerCase().includes(query) ||
				matches.has(item.id)
			const where = section(item.life, now)
			if (tab === "Conversations") return where === "active" && item.kind === "task"
			return where === tab.toLowerCase()
		})
		.sort((a, b) => b.updated - a.updated)
}

export const SelectiveRows = function ({
	rows,
	matches,
	open,
	offline,
}: {
	rows: ReturnType<typeof remoteRows>
	matches: Matches
	open: (id: string, page?: string, chat?: string, view?: string) => void
	offline: boolean
}) {
	if (!rows.length) return null
	return (
		<div className="rows">
			{rows.map((item) => {
				const match = matches.get(item.id)
				return (
					<div key={item.id} className="library-entry">
						<button className="grow" onClick={() => open(item.id, "Home", undefined, match?.id)}>
							{item.kind === "task" || item.kind === "data"
								? <span className={"tile " + item.kind}>{item.kind === "task" ? <MessageSquare /> : <Database />}</span>
								: <AppIcon icon={iconName(item)} />}
							<span className="grow">
								<b>{item.title}</b>
								<small>
									{item.unread && "Unread · "}{match ? "View · " + match.title : itemType(item)} ·{" "}
									{offline ? "Reconnect to open" : "On desktop"} · {date(item.updated)}
								</small>
							</span>
							{item.retention?.running && <i className="spin" title="Working" />}
							<ChevronRight />
						</button>
					</div>
				)
			})}
		</div>
	)
}

type Props = { copy?: Copy; reload: () => Promise<void> }
const useCacheAction = function (reload: Props["reload"]) {
	const [error, setError] = useState("")
	const [busy, setBusy] = useState(false)
	const run = async function (change: Promise<void>) {
		setBusy(true)
		setError("")
		try {
			await change
			await reload()
		} catch (err) {
			setError(
				err instanceof DOMException && err.name === "QuotaExceededError"
					? "Offline storage is full. Free space to keep this item here."
					: "Could not update offline storage. Check your connection and try again.",
			)
		} finally {
			setBusy(false)
		}
	}
	return { run, error, busy }
}

export const SelectivePin = function ({ copy, id, reload }: Props & { id: string }) {
	const { run, error, busy } = useCacheAction(reload)
	if (!copy?.cache || !copy.confirmed.items.some((i) => i.id === id)) return null
	const pinned = copy.cache.pins.includes(id)
	return (
		<div className="row controls">
			<button disabled={busy} onClick={() => run(setOfflinePin(copy, id, !pinned))}>
				{pinned ? <Check /> : <CloudDownload />}
				{pinned ? "Remove offline pin" : "Pin for offline use"}
			</button>
			{copy.confirmed.home?.resourceId === id && <small>Home is always saved here.</small>}
			{error && <small className="danger">{error}</small>}
		</div>
	)
}

const bytes = function (value: unknown) {
	return new Blob([JSON.stringify(value)]).size
}
const size = function (n: number) {
	if (n < 1024) return n + " B"
	if (n < 1024 ** 2) return (n / 1024).toFixed(1) + " KB"
	return (n / 1024 ** 2).toFixed(1) + " MB"
}
const breakdown = function (copy?: Copy) {
	if (!copy?.cache || !copy.confirmed.index) return
	const { keep } = cacheLayout(copy)
	const { items, ...workspace } = copy.confirmed
	let protectedBytes = 0
	let recentBytes = 0
	for (const item of items) {
		if (keep.has(item.id)) protectedBytes += bytes(item)
		else recentBytes += bytes(item)
	}
	const ids = new Set(items.map((i) => i.id))
	const incomplete = copy.confirmed.index.some((i) => keep.has(i.id) && !ids.has(i.id))
	return {
		protectedBytes,
		recentBytes,
		incomplete,
		metadata: bytes([workspace, copy.cache]),
		pending: copy.pending.length ? bytes(copy.pending) : 0,
	}
}
export const SelectiveStorage = function ({ copy, reload }: Props) {
	const { run, error, busy } = useCacheAction(reload)
	const usage = useMemo(() => breakdown(copy), [copy])
	if (!copy?.cache || !usage) return null
	return (
		<section className="card stack">
			<h2>Storage on this device</h2>
			<small>Estimated size of saved workspace data, including attachments and versions</small>
			<div className="row between">
				<span>Home, pins and required items</span>
				<b>{size(usage.protectedBytes)}</b>
			</div>
			<div className="row between">
				<span>Pending edits</span>
				<b>{size(usage.pending)}</b>
			</div>
			<div className="row between">
				<span>Index and settings</span>
				<b>{size(usage.metadata)}</b>
			</div>
			<div className="row between">
				<span>Recently opened</span>
				<b>{size(usage.recentBytes)}</b>
			</div>
			<p>
				Home and offline pins include their inputs and views. Older unpinned items may be cleared when space
				runs low.
			</p>
			{copy.cache.pins.map((id) => (
				<div key={id} className="row between">
					<span>{copy.confirmed.items.find((item) => item.id === id)?.title}</span>
					<button disabled={busy} onClick={() => run(setOfflinePin(copy, id, false))}>
						Remove offline pin
					</button>
				</div>
			))}
			<button disabled={busy || !usage.recentBytes} onClick={() => run(clearRecent(copy))}>
				Clear recently opened items
			</button>
			{usage.incomplete && (
				<p className="danger">Offline copy incomplete. Free space and reconnect to finish saving.</p>
			)}
			{error && <p className="danger">{error}</p>}
		</section>
	)
}

// Loading candidates is separate from choosing a binding or approving
// provider access. Never pass the owner's catalog into generated code.
export const useRemoteChoices = function (
	items: Item[],
	index: Workspace["index"],
	search: string,
	reload?: () => Promise<void>,
	exclude: string[] = [],
) {
	const [loading, setLoading] = useState("")
	const offline = useContext(OfflineContext)
	if (!index || !reload) return []
	const local = new Set(items.map((item) => item.id))
	const more = new Set(index.flatMap((i) => (i.personalFor && !local.has(i.id) ? [i.personalFor] : [])))
	const query = search.trim().toLowerCase()
	const now = Date.now()
	const views = viewMatches(index.filter(entry => !entry.expires || entry.expires > now), query)
	return index
		.filter(
			(entry) =>
				!entry.personalFor &&
				(entry.kind === "application" || entry.kind === "resource") &&
				(!local.has(entry.id) || more.has(entry.id)) &&
				!exclude.includes(entry.id) &&
				(!entry.expires || entry.expires > now) &&
				(views.has(entry.id) || [entry.title, itemType(entry)].join(" ").toLowerCase().includes(query)),
		)
		.map(({ id, title }) => (
			<button
				key={"load-" + id}
				className="row"
				disabled={offline || !!loading}
				onClick={async () => {
					setLoading(id)
					try {
						await openDependency(id, reload)
					} finally {
						setLoading("")
					}
				}}
			>
				<span className="grow">
					<b>
						{title}
					</b>{" "}
					<small>
						{offline
							? "Reconnect to open"
							: loading === id
								? "Loading…"
								: local.has(id)
									? "Load other views"
									: "Load item"}
					</small>
				</span>
				<CloudDownload />
			</button>
		))
}
