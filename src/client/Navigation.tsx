import { useState } from "react"
import {
	Archive, ChevronDown, ChevronRight, CircleCheck, Clock3, Home, LayoutGrid, Library, MessageSquare, Pin, PinOff, Settings,
} from "lucide-react"
import { section } from "../lifecycle"
import { awaitingReview, runningTurn, type Item } from "../shared"
import { catalog } from "./item-labels"
import { Snooze } from "./Snooze"
import { type Panel, workspaceKey } from "./api"

const primary = [
	{ name: "Home", icon: Home },
	{ name: "Apps", icon: LayoutGrid },
	{ name: "Conversations", icon: MessageSquare },
]
const library = [
	{ name: "Snoozed", icon: Clock3 },
	{ name: "Settled", icon: CircleCheck },
	{ name: "Archive", icon: Archive },
]

type Props = Panel & {
	busy: boolean
	offline: boolean
	selected: string
	item?: Item
	tab: string
	now: number
	open: (id: string, page?: string) => void
}

export const Navigation = function ({ w, send, busy, offline, selected, item, tab, now, open }: Props) {
	const key = workspaceKey("expand-library")
	const [expanded, setExpanded] = useState(() => localStorage.getItem(key) === "yes")
	// Reveal a deep link without changing the user's preference. They can
	// still close the section while viewing it.
	const [closedOn, setClosedOn] = useState("")
	const local = new Map(w.items.map(i => [i.id, i]))
	const entries = catalog(w, now)
	const current = item ?? entries.find((row) => row.id === selected)
	const where = current && section(current.life, now)
	const destination = !current ? (tab === "New app" || tab === "Templates" ? "Apps" :
		tab === "New conversation" ? "Conversations" : tab) : where === "active" ? current.kind === "task" ? "Conversations" : "Apps" : where
	const active = destination?.toLowerCase()
	const inLibrary = library.some(({ name }) => name.toLowerCase() === active)
	const location = selected || tab
	if (closedOn && closedOn !== location) setClosedOn("")
	const show = expanded || (inLibrary && closedOn !== location)
	const toggle = function () {
		setClosedOn(show && inLibrary ? location : "")
		setExpanded(!show)
		localStorage.setItem(key, show ? "no" : "yes")
	}
	const [snoozing, setSnoozing] = useState("")
	const conversations = entries
		.filter(i => i.kind === "task" && section(i.life, now) === "active")
		.sort((a, b) => Number(b.life.pinned) - Number(a.life.pinned) || b.updated - a.updated)
	const change = async function (id: string, action: "pin" | "snooze" | "settle", until?: number) {
		if (!await send({ op: "life", id, action, until })) return
		if (action === "snooze") setSnoozing("")
		if (action === "snooze" && selected === id) open("")
	}
	const unread = entries.filter(i => i.kind === "task" && i.unread).length
	const link = function ({ name, icon: Icon }: typeof primary[number]) {
		return (
			<button key={name} className={active === name.toLowerCase() ? "active" : ""} onClick={() => open("", name)}>
				<Icon />{name === "Archive" ? "Archived" : name}
				{name === "Conversations" && unread > 0 && <span className="unread">{unread} new</span>}
			</button>
		)
	}
	return (
		<>
			<nav>
				{primary.map(link)}
				{conversations.length > 0 && (
					<div className="conversation-list">
						{conversations.map(entry => {
							const { id, title, life } = entry
							const task = local.get(id)
							const working = task?.kind === "task"
								? task.status === "working" || task.sideChats?.some(runningTurn)
								: "retention" in entry && entry.retention?.running
							const disabled = busy || (offline && !task)
							return (
								<div key={id} className={"conversation-row" + (selected === id ? " current" : "")}>
									<button className="conversation-title" title={title} onClick={() => open(id)}>
										{"unread" in entry && entry.unread && <i className="new-reply" title="Unread" />}
										{life.pinned && <Pin fill="currentColor" />}
										<span>{title}</span>
										{working && <i className="spin" title="Working" />}
									</button>
									<div className="conversation-actions">
										<button title={life.pinned ? "Unpin" : "Pin"} disabled={disabled} onClick={() => change(id, "pin")}>
											{life.pinned ? <PinOff /> : <Pin />}
										</button>
										<button title="Snooze" disabled={disabled} onClick={() => setSnoozing(id)}><Clock3 /></button>
										<button title="Settle" disabled={disabled || working || (task?.kind === "task" && awaitingReview(task))}
											onClick={() => change(id, "settle")}>
											<CircleCheck />
										</button>
									</div>
								</div>
							)
						})}
					</div>
				)}
			</nav>
			{conversations.some(i => i.id === snoozing) && (
				<Snooze presets={w.presets} close={() => setSnoozing("")} confirm={until => change(snoozing, "snooze", until)} />
			)}
			<nav className="library">
				<button className={inLibrary && !show ? "active" : ""} onClick={toggle}>
					<Library /><span className="grow">Library</span>{show ? <ChevronDown /> : <ChevronRight />}
				</button>
				{show && library.map(link)}
			</nav>
			<nav className="settings-link">{link({ name: "Settings", icon: Settings })}</nav>
		</>
	)
}

export const QuickNav = function ({ open, active }: { open: Props["open"]; active?: string }) {
	return <nav className="quick-nav">
		{primary.map(({ name, icon: Icon }) => (
			<button key={name} className={active === name ? "active" : ""} onClick={() => open("", name)}>
				<Icon />{name}
			</button>
		))}
	</nav>
}
