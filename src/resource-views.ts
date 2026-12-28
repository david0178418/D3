import { Denied, records } from "./bindings"
import type { Application, DataResource, Item, Resource, State } from "./shared"

export type ViewRef = { resourceId: string; viewId: string }

export const storedViews = function (data: DataResource): ViewRef[] {
	const groups = [data, ...data.collections ?? []]
	if (!groups.some((group) => group.fields.some((field) => field.name === "resourceId"))) return []
	return records(data).flatMap(({ values: { resourceId, viewId } }) =>
		typeof resourceId === "string" && typeof viewId === "string" ? [{ resourceId, viewId }] : [])
}

type Root = (Application & { personalFor?: undefined }) | Resource
type Choice = { ref: ViewRef; title: string; viewTitle: string }

export const isRoot = function (item?: Item): item is Root {
	return item?.kind === "resource" || (item?.kind === "application" && !item.personalFor)
}

export const referenceTo = function (view: Application | Resource): ViewRef {
	return {
		resourceId: view.kind === "application" ? (view.personalFor ?? view.id) : view.id,
		viewId: view.id,
	}
}

// A saved selection survives re-invitation. An open frame, including its
// subscriptions and writes, must stay bound to the copy it actually opened.
export const viewRevision = function (view: Application | Resource) {
	return {
		id: view.id,
		version: view.kind === "application" ? view.history.length : 1,
		...(view.kind === "application" && view.received && { copy: view.data }),
	}
}

// Only the original view shares the resource ID. Replacements retain their
// own IDs, and a library preference never redirects a stored selection.
export const resolveView = function (items: Item[], { resourceId, viewId }: ViewRef) {
	const root = items.find((i) => i.id === resourceId)
	if (!isRoot(root)) return
	if (viewId === root.id) return root.defaultView ? undefined : root
	const view = items.find((i) => i.id === viewId)
	const data = root.kind === "application" ? root.data : root.id
	if (view?.kind === "application" && view.personalFor === root.id && view.data === data) return view
}

export const defaultView = function (items: Item[], root: Application | Resource) {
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
				root.kind !== "application" ||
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
