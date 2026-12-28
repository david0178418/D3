import type { AppRow } from "./applications"
import { Denied, legacyValues, sourceRows } from "./bindings"
import { latest, type GuestAction, type Resource, type State } from "./shared"

const conflict = "This has changed. Review the latest version and try again."

// Whole-view clients supply no row IDs. Preserve explicit undo history, simple
// single edits and uniquely matching rows on reorder. Assign fresh IDs where
// a structural edit makes identity ambiguous so stale patches require review.
export const indexView = function (resource: Resource, previous?: AppRow[]) {
	const version = resource.history.length
	const view = latest(resource)
	// The original preview UI saves Undo as an edit of the preceding view.
	// Restore its identities, including deleted rows, with fresh revisions.
	const restored =
		JSON.stringify(view) === JSON.stringify(resource.history.at(-3)) ? resource.rowHistory?.at(-2) : undefined
	const before = (previous ?? []).map((r) => JSON.stringify(r.values))
	const after = legacyValues(view).map((values) => JSON.stringify(values))
	const singleEdit = before.length === after.length && after.filter((v, i) => v !== before[i]).length <= 1
	const rows = after.map((key, index) => {
		const original = restored?.[index]
		const match = before.indexOf(key)
		const unique =
			match >= 0 && match === before.lastIndexOf(key) && after.indexOf(key) === after.lastIndexOf(key)
		const prior = original
			? previous?.find((r) => r.id === original.id)
			: singleEdit
				? previous?.[index]
				: unique
					? previous?.[match]
					: undefined
		const id = original?.id ?? prior?.id ?? crypto.randomUUID()
		const unchanged = prior && key === JSON.stringify(prior.values)
		return { id, version: unchanged ? prior.version : version }
	})
	resource.rowHistory ??= []
	resource.rowHistory.push(rows)
}

// Startup commits migrate pre-indexed workspaces through the same path
// that assigns stable identities to newly created built-in resources.
export const indexMissingViews = function (state: Pick<State, "items">) {
	for (const item of state.items) {
		if (item.kind === "resource" && !item.rowHistory) indexView(item)
	}
}

export const mutate = function (
	state: Pick<State, "items">,
	item: Resource,
	a: GuestAction,
	now: number,
	guest?: string,
) {
	if (item.fixed || item.history.length !== a.version) throw new Denied(conflict)
	const before = latest(item)
	if (a.op === "choose") {
		if (before.kind !== "compare" || item.choice)
			throw new Denied("A decision is already recorded or unavailable.")
		const origin = state.items.find((i) => i.id === item.task)
		if (guest && origin?.kind !== "task") throw new Denied("The original conversation is no longer available.")
		item.decisionShare = guest
		item.choice = a.choice
		item.choiceVersion = a.version
		if (origin?.kind === "task") {
			const note = a.choice.note.trim()
			if (guest) origin.unread = true
			// Only this pending decision may finish its own completed request.
			if (origin.fulfilledThrough === origin.messages.length) origin.fulfilledThrough++
			origin.messages.push({
				role: guest ? "guest" : "you",
				text:
					"Chose " +
					(a.choice.index ? "B" : "A") +
					" · " +
					item.title +
					" v" +
					a.version +
					(note ? " — " + note : ""),
			})
			origin.updated = now
		}
	} else {
		if (a.view.kind !== before.kind) throw new Denied("The interface type has changed.")
		if (guest) {
			if (before.kind !== "list" || a.view.kind !== "list") throw new Denied("Only list items can be changed.")
			const rows = a.view.rows
			const changed = before.rows.filter((row, i) => JSON.stringify(row) !== JSON.stringify(rows[i])).length
			if (rows.length < before.rows.length || changed + rows.length - before.rows.length !== 1)
				throw new Denied("Change one item at a time.")
		}
		if (item.choice) throw new Denied("Start a fresh comparison to keep the recorded decision.")
		const rows = item.rowHistory ? sourceRows(item) : undefined
		item.history.push(a.view)
		if (rows) indexView(item, rows)
	}
	item.updated = now
}
