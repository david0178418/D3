import {
	AppWindow, Backpack, BookOpen, CalendarDays, ChartColumn, CircleDollarSign, CookingPot,
	Dumbbell, FileText, Heart, House, Images, LayoutDashboard, ListChecks, MapPin, Music,
	ShoppingCart, Users, Wallet, Wrench,
} from "lucide-react"
import { latest, type Workspace } from "../shared"
import type { Entry } from "./item-labels"

const icons = new Map(Object.entries({
	AppWindow, ShoppingCart, ListChecks, Backpack, CalendarDays, BookOpen, ChartColumn,
	Wallet, House, Images, MapPin, Dumbbell, FileText, Users, CookingPot, Heart, Music,
	LayoutDashboard, Wrench, CircleDollarSign,
}))
const names = [...icons.keys()]

export const iconName = function (item: Entry) {
	if (item.icon) return item.icon
	const kind = "contentKind" in item ? item.contentKind : item.kind === "resource" && "history" in item ? latest(item).kind : undefined
	return kind ? { compare: "Images", list: "ListChecks", chart: "ChartColumn", document: "FileText" }[kind] : "AppWindow"
}

export const AppIcon = function ({ icon }: { icon?: string }) {
	const index = names.indexOf(icon ?? "")
	const Icon = icons.get(icon ?? "") ?? AppWindow
	return <span className={"tile app-icon tone-" + Math.max(index, 0) % 5}><Icon /></span>
}

export const ChooseIcon = function ({ icon, choose }: { icon?: string; choose: (value: string) => void }) {
	return <div className="icon-picker">
		{names.map(name => (
			<button key={name} type="button" title={name.replace(/([a-z])([A-Z])/g, "$1 $2")}
				className={name === icon ? "chosen" : ""} onClick={() => choose(name)}>
				<AppIcon icon={name} />
			</button>
		))}
	</div>
}

export const Audience = function ({ w }: { w: Workspace }) {
	if (!w.audience?.length) return w.workspaceGuests
		? <small>Workspace guests can see new apps and their records.</small> : null
	return <small className="app-audience">
		<Users /> Workspace apps and records are shared with {w.audience.map(guest =>
			guest.name + (guest.access === "edit" ? " (edit)" : " (read only)")).join(", ")}.
		{" "}{w.audience.some(guest => guest.conversations)
			? "Conversations are shared with " + w.audience.filter(guest => guest.conversations).map(guest => guest.name).join(", ") + "."
			: "These guests don’t get conversation access."}
	</small>
}
