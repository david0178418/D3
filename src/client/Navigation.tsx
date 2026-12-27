import { useState } from "react"
import {
	Archive, ChevronDown, ChevronRight, CircleCheck, Clock3, Home, Layers3, Library, MessageSquare, Pin, Settings,
} from "lucide-react"
import { section } from "../lifecycle"
import type { Item, Workspace } from "../shared"
import { workspaceKey } from "./api"

const primary = [
	{ name: "Home", icon: Home },
	{ name: "Conversations", icon: MessageSquare },
]
const library = [
	{ name: "Resources", icon: Layers3 },
	{ name: "Snoozed", icon: Clock3 },
	{ name: "Settled", icon: CircleCheck },
	{ name: "Archive", icon: Archive },
]

type Props = {
	w: Workspace
	selected: string
	item?: Item
	tab: string
	now: number
	open: (id: string, page?: string) => void
}

export const Navigation = function ({ w, selected, item, tab, now, open }: Props) {
	const key = workspaceKey("expand-library")
	const [expanded, setExpanded] = useState(() => localStorage.getItem(key) === "yes")
	// Reveal a deep link without changing the user's preference. They can
	// still close the section while viewing it.
	const [closedOn, setClosedOn] = useState("")
	const entries = w.index ?? w.items
	const current = item ?? entries.find((row) => row.id === selected)
	const where = current && section(current.life, now)
	const destination = !current ? tab : where === "active" ? current.kind === "task" ? "Conversations" : "Resources" : where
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
	const pins = entries.filter((i) => i.kind === "task" && i.life.pinned && section(i.life, now) === "active")
	const settled = active === "settled" || w.policy.archiveDays > 0 || entries.some(i =>
		i.kind === "task" && section(i.life, now) === "settled")
	const link = function ({ name, icon: Icon }: typeof primary[number]) {
		return (
			<button key={name} className={active === name.toLowerCase() ? "active" : ""} onClick={() => open("", name)}>
				<Icon />{name}
			</button>
		)
	}
	return (
		<>
			<nav>{primary.map(link)}</nav>
			<nav className="library">
				<button className={inLibrary && !show ? "active" : ""} onClick={toggle}>
					<Library /><span className="grow">Library</span>{show ? <ChevronDown /> : <ChevronRight />}
				</button>
				{show && library.filter(({ name }) => name !== "Settled" || settled).map(link)}
			</nav>
			{pins.length > 0 && (
				<nav>
					<small className="eyebrow">Pinned</small>
					{pins.map((i) => (
						<button key={i.id} onClick={() => open(i.id)}>
							<Pin /><span>{i.title}</span>
						</button>
					))}
				</nav>
			)}
			<nav className="settings-link">{link({ name: "Settings", icon: Settings })}</nav>
		</>
	)
}
