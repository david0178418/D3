import type { z } from "zod"
import { Denied, records } from "./bindings"
import { fieldsFor, type Field, type Values } from "./applications"
import { definitionAt } from "./layout-data"
import type { Application, DataResource, Item, State } from "./shared"
import { viewRefSchema } from "./resource-protocol"

export type ViewRef = z.infer<typeof viewRefSchema>

// The picker contract uses two plain string fields. A declared record
// relationship belongs to its collection, even if its name matches a key.
const selectedView = viewRefSchema.strip()
const selectionFields = Object.keys(selectedView.shape)
export const storedView = function (value: Values, fields: Field[] | undefined): ViewRef | undefined {
	if (!fields || !selectionFields.every(key => Object.hasOwn(value, key) &&
		fields.some(f => f.name === key && f.type === "string" && !f.references))) return
	return selectedView.safeParse(value).data
}

export const storedViews = function (data: DataResource): ViewRef[] {
	return records(data).flatMap(({ collection, values }) => storedView(values, fieldsFor(data, collection)) ?? [])
}

export const visitStoredViews = function (data: DataResource, visit: (ref: ViewRef, values: Values) => void) {
	for (const [index, change] of data.history.entries()) {
		const definition = definitionAt(data, index + 1)
		for (const { collection, values } of change.rows) {
			const ref = storedView(values, fieldsFor(definition, collection))
			if (ref) visit(ref, values)
		}
	}
}

type Root = Application & { personalFor?: undefined }
type Choice = { ref: ViewRef; title: string; viewTitle: string }

export const isRoot = function (item?: Item): item is Root {
	return item?.kind === "application" && !item.personalFor
}

export const referenceTo = function (view: Application): ViewRef {
	return {
		resourceId: view.personalFor ?? view.id,
		viewId: view.id,
	}
}

// A saved selection survives re-invitation. An open frame, including its
// subscriptions and writes, must stay bound to the copy it actually opened.
export const viewRevision = function (view: Application) {
	return {
		id: view.id,
		version: view.history.length,
		...(view.received && { copy: view.data }),
	}
}

// Only the original view shares the resource ID. Replacements retain their
// own IDs, and a library preference never redirects a stored selection.
export const resolveView = function (items: Item[], { resourceId, viewId }: ViewRef) {
	const root = items.find((i) => i.id === resourceId)
	if (!isRoot(root)) return
	if (viewId === root.id) return root.defaultView ? undefined : root
	const view = items.find((i) => i.id === viewId)
	if (view?.kind === "application" && view.personalFor === root.id && view.data === root.data) return view
}

export const defaultView = function (items: Item[], root: Application) {
	const view = resolveView(items, { resourceId: root.id, viewId: root.defaultView ?? root.id })
	if (!view) throw new Denied("This view is no longer available.")
	return view
}

export const isDefault = function (items: Item[], view: Application) {
	return (
		!view.defaultView &&
		(!view.personalFor ||
			items.some((i) => isRoot(i) && i.id === view.personalFor && i.defaultView === view.id))
	)
}

// A received program's references are in the sender's namespace. Only
// independently accepted invitations from that origin can satisfy them.
export const resolveEmbedded = function (items: Item[], parent: Application, ref: ViewRef) {
	if (!parent.received) return resolveView(items, ref)
	if (!parent.upstream) return
	// Invitations have independent queues and can end independently. Use an
	// active edit grant in preference to a read-only copy of the same view.
	const now = Date.now()
	let readable: Application | undefined
	for (const item of items) {
		if (
			item.kind !== "application" ||
			!item.received ||
			!item.upstream ||
			item.upstream.origin !== parent.upstream.origin ||
			item.upstream.id !== ref.resourceId ||
			(item.upstream.viewId ?? item.upstream.id) !== ref.viewId
		)
			continue
		const data = items.find((i) => i.id === item.data)
		if (data?.kind !== "data" || !data.replica || data.replica.expires <= now) continue
		if (data.replica.access === "edit") return item
		readable ??= item
	}
	return readable
}

export const viewChoices = function (items: Item[], parent?: Application): Choice[] {
	const choices: Choice[] = []
	for (const root of items) {
		if (!isRoot(root)) continue
		if (parent?.received) {
			if (
				!root.received ||
				!root.upstream ||
				root.upstream.origin !== parent.upstream?.origin
			)
				continue
			const id = root.upstream.id
			choices.push({
				ref: { resourceId: id, viewId: root.upstream.viewId ?? id },
				title: root.title,
				viewTitle: "Default view",
			})
			continue
		}
		const info = { title: root.title }
		if (!root.defaultView) choices.push({ ...info, ref: referenceTo(root), viewTitle: "Default view" })
		for (const view of items) {
			if (view.kind === "application" && view.personalFor === root.id)
				choices.push({ ...info, ref: referenceTo(view), viewTitle: view.title })
		}
	}
	return choices
}

export const setHome = function (state: Pick<State, "items" | "home">, id: string, view: string) {
	const ref = { resourceId: id, viewId: view }
	const root = state.items.find((i) => i.id === id)
	if (!isRoot(root) || !resolveView(state.items, ref))
		throw new Denied("Choose an available app and view.")
	state.home = ref
}

// A view owns its code but never its owner's records. Only deleting the
// app itself cascades to its views and records.
export const deletionSet = function (items: Item[], target: Item) {
	const ids = new Set([target.id])
	if (!isRoot(target)) return ids
	for (const item of items) {
		if (item.kind !== "application") continue
		if (item.personalFor) {
			if (ids.has(item.personalFor)) ids.add(item.id)
		} else if (ids.has(item.id) && item.data) ids.add(item.data)
	}
	return ids
}
