import type { Workspace } from "./shared"

export type Index = NonNullable<Workspace["index"]>

// Both the host and the browser follow the same directed graph. A reference
// may be shared, circular or no longer authorized.
export const closure = function (index: Index, roots: Iterable<string>, opened: Iterable<string> = []) {
	const graph = new Map(index.map((item) => [item.id, item.dependencies]))
	const ids = new Set(opened)
	const visit = function () {
		for (const id of ids) for (const child of graph.get(id) ?? []) ids.add(child)
	}
	// Opening a resource exposes its view picker, including offline. Home
	// renders the chosen view directly, so do not prefetch sibling programs.
	visit()
	const choices = index.filter((item) => item.personalFor && ids.has(item.personalFor))
	for (const view of choices) ids.add(view.id)
	for (const id of roots) if (id) ids.add(id)
	visit()
	return ids
}

export const homeIds = function (w: Workspace) {
	return w.home ? [w.home.resourceId, w.home.viewId] : []
}
