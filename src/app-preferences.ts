import { Denied } from "./bindings"
import { isRoot } from "./resource-views"
import type { Action, State } from "./shared"

type Owner = Pick<State, "appPreferences" | "items">
type Organize = Extract<Action, { op: "favorite" | "identify" | "visit" }>

// Record intentional owner activity separately from shared content changes.
// A guest edit, remote sync or embedded frame read cannot reorder Recent.
export const usedApp = function (state: Owner, view: string | undefined, now: number) {
	const item = state.items.find((i) => i.id === view)
	const id = item?.kind === "application" ? item.personalFor ?? item.id :
		item?.kind === "resource" ? item.id : undefined
	if (!id) return
	const preferences = state.appPreferences ??= {}
	const current = preferences[id] ??= {}
	current.recent = Math.max(current.recent ?? 0, now)
}

export const organizeApp = function (state: Owner, action: Organize, now: number) {
	const app = state.items.find((i) => i.id === action.id)
	if (!isRoot(app)) throw new Denied("Choose an available app.")
	if (action.op === "visit") return usedApp(state, app.id, now)
	if (action.op === "favorite") {
		const preferences = state.appPreferences ??= {}
		preferences[app.id] = { ...preferences[app.id], favorite: action.favorite, starredAt: now }
		return
	}
	if (app.kind === "application" && app.received)
		throw new Denied("Only the owner can rename this app or change its icon.")
	app.title = action.title
	app.icon = action.icon
	app.updated = now
	if (app.kind === "application" && app.data) {
		const data = state.items.find((i) => i.id === app.data)
		if (data?.kind === "data" && !data.replica) data.title = action.title + " · data"
	}
}
