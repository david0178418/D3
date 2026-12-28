import { createDashboard } from "./dashboard"
import { isRoot, referenceTo, type ViewRef } from "./resource-views"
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

// Startup and recovery can both introduce legacy pins. Import them once,
// keeping an existing Home selection even when the view has been deleted.
export const initializeHome = function (state: State, now: number) {
	recoverDatasets(state)
	const initial: ViewRef[] = []
	for (const item of state.items) {
		if (!item.life.pinned || item.kind === "task") continue
		const target =
			item.kind === "live"
				? state.items.find((i) => i.id === item.source)
				: item.kind === "data"
					? state.items.find((i) => i.kind === "application" && !i.personalFor && i.data === item.id)
					: item
		if (target?.kind !== "application" && target?.kind !== "resource") continue
		const ref = referenceTo(target)
		if (isRoot(target)) ref.viewId = target.preferredView ?? target.defaultView ?? target.id
		initial.push(ref)
		item.life.pinned = false
	}
	// Keep large existing collections within the ordinary per-dataset limit.
	for (let offset = 0; !state.home || offset < initial.length; offset += 500) {
		const resource = createDashboard(state, now, initial.slice(offset, offset + 500))
		state.home ??= referenceTo(resource)
	}
}

// A newly installed desktop remains eligible for recovery from a different
// workspace. Never count an edited starter as an empty workspace.
const starter = createDashboard({ items: [] }, 0)
export const canImport = function (state: State) {
	if (state.templates?.length) return false
	if (!state.items.length) return true
	if (state.items.length !== 2 || state.shares.length) return false
	const root = state.items.find((i) => i.id === state.home?.resourceId)
	if (
		root?.kind !== "application" ||
		root.received ||
		root.history.length !== 1 ||
		root.title !== starter.title ||
		root.history[0]?.js !== starter.history[0]?.js
	)
		return false
	const data = state.items.find((i) => i.id === root.data)
	return data?.kind === "data" && data.history.length === 1 && data.history[0]?.rows.length === 0
}
