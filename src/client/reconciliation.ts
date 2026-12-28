import { canEdit, sourceRows } from "../bindings"
import { ChooseDestination, deliverySource, inputFields, ownerSource, replay } from "../delivery"
import { viewRevision } from "../resource-views"
import { resolvePath } from "../grants"
import type { Workspace } from "../shared"
import type { Entry } from "./offline"

// A new application version may still expose the same input. Follow only
// the original chain of IDs and require an explicit review of new versions.
export const reviewTarget = function (w: Workspace, entry: Entry) {
	const r = entry.request
	if (!("mutation" in r)) return
	const source = deliverySource(w.items, r.source)
	if (!source) return
	const fields = source.kind === "data" && source.collections?.find((c) => c.name === r.mutation.name)?.fields
		|| inputFields(source, "self")
	const path = r.path?.map(({ id }) => {
		const app = w.items.find((i) => i.id === id)
		if ((app?.kind === "application" || app?.kind === "resource") && !app.defaultView)
			return viewRevision(app)
		return { id, version: 0 }
	})
	let writable =
		canEdit(source) && !(source.kind === "data" && source.replica && source.replica.expires <= Date.now())
	if (path) {
		try {
			const input = resolvePath(w.items, path).find((i) => i.name === r.mutation.name)
			writable = writable && !!input?.writable && input.source === source
		} catch {
			writable = false
		}
	} else writable = writable && (source.kind === "resource" || source.convertedFrom === r.source) && r.mutation.name === "self"
	const m = r.mutation
	let row
	if (m.op !== "insert") {
		try {
			row = sourceRows(source).find((v) => v.id === m.id)
		} catch {
			// Legacy resources may no longer have an index for this view.
			writable = false
		}
	}
	let destinations
	let retryInsert = false
	if (m.op === "insert" && writable && !entry.historyMissing) {
		try {
			ownerSource(w.items, r, Date.now())
			replay(source, r)
			retryInsert = true
		} catch (error) {
			if (error instanceof ChooseDestination) destinations = error.destinations
		}
	}
	const definition = source.kind === "data" ? source.definitions?.at(-1)?.id : undefined
	const schemaChanged = definition !== r.definition || JSON.stringify(fields) !== JSON.stringify(r.fields)
	const viewChanged = JSON.stringify(path) !== JSON.stringify(r.path)
	return { fields, path, writable, row, schemaChanged, viewChanged, destinations, definition, retryInsert }
}
