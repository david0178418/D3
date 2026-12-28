import { isRoot, referenceTo } from "./resource-views"
import type { State } from "./shared"

// Old workspaces allowed deleting an application and keeping its standalone
// dataset. Give those records a first view without copying or rekeying them.
const recoverDatasets = function (state: State) {
	const owned = new Set(
		state.items.flatMap((item) =>
			item.kind === "application" && !item.personalFor && item.data ? [item.data] : [],
		),
	)
	for (const item of state.items) {
		if (item.kind !== "data" || item.replica || owned.has(item.id)) continue
		state.items.push({
			id: crypto.randomUUID(),
			title: item.title,
			updated: item.updated,
			life: { pinned: false, snoozeUntil: item.life.snoozeUntil },
			kind: "application",
			data: item.id,
			bindings: [],
			disconnected: [],
			history: [
				{
					html: "<table></table>",
					css: "table{border-collapse:collapse}td{padding:8px;border-bottom:1px solid #d6e5dc}",
					js: `const fields = ${JSON.stringify(item.fields.map((field) => field.name))}
					const table = document.querySelector("table")
					d3.subscribe("self", rows => {
						table.replaceChildren()
						const header = table.insertRow()
						for (const field of fields) header.insertCell().textContent = field
						for (const {values} of rows) {
							const row = table.insertRow()
							for (const field of fields) row.insertCell().textContent = values[field]
						}
					})`,
				},
			],
		})
	}
}

// Preserve pins on saved apps as favorites. When a workspace has no Home,
// use the first pinned view. An empty workspace starts in the catalog.
export const initializeHome = function (state: State, now: number) {
	recoverDatasets(state)
	for (const item of state.items) {
		if (!item.life.pinned || item.kind === "task") continue
		const target = item.kind === "data"
			? state.items.find((i) => i.kind === "application" && !i.personalFor && i.data === item.id)
			: item
		if (target?.kind !== "application") continue
		const ref = referenceTo(target)
		if (isRoot(target)) ref.viewId = target.preferredView ?? target.defaultView ?? target.id
		state.home ??= ref
		const preferences = state.appPreferences ??= {}
		const preference = preferences[ref.resourceId] ??= {}
		preference.favorite ??= true
		preference.starredAt ??= now
		item.life.pinned = false
	}
}

export const canImport = function (state: State) {
	return !state.items.length && !state.templates?.length && !state.shares.length
}
