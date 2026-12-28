import { canEdit, records } from "../bindings"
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
	const fields = source.collections?.find((c) => c.name === r.mutation.name)?.fields
		|| inputFields(source, "self")
	const path = r.path.map(({ id }) => {
		const app = w.items.find((i) => i.id === id)
		if (app?.kind === "application" && !app.defaultView)
			return viewRevision(app)
		return { id, version: 0 }
	})
	let writable = false
	try {
		const input = resolvePath(w.items, path).find((i) => i.name === r.mutation.name)
		writable = !!input?.writable && input.source === source && canEdit(source) &&
			(!source.replica || source.replica.expires > Date.now())
	} catch {
		// Revocation and a missing input both keep the change available for review.
	}
	const m = r.mutation
	const row = m.op === "insert" ? undefined : records(source).find((v) => v.id === m.id)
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
	const definition = source.definitions?.at(-1)?.id
	const schemaChanged = definition !== r.definition || JSON.stringify(fields) !== JSON.stringify(r.fields)
	const viewChanged = JSON.stringify(path) !== JSON.stringify(r.path)
	return { fields, path, writable, row, schemaChanged, viewChanged, destinations, definition, retryInsert }
}
