import { latest, type Application, type Item, type Resource, type Workspace } from "../shared"

export type Entry = Item | NonNullable<Workspace["index"]>[number]

export const itemNoun = function (item?: Entry) {
	switch (item?.kind) {
		case "task": return "conversation"
		case "data": return "dataset"
		case "application": return "app"
		case "live":
		case "resource": {
			const kind = "history" in item ? latest(item).kind : "contentKind" in item && item.contentKind
			if (!kind) return "item"
			return kind === "compare" ? "comparison" : kind
		}
		default: return "item"
	}
}

export const itemType = function (item?: Entry) {
	const noun = itemNoun(item)
	return noun === "list" ? "Checklist" : noun === "comparison" ? "Image comparison" : noun.charAt(0).toUpperCase() + noun.slice(1)
}

export const viewName = function (view: Application | Resource) {
	if (view.kind === "application") return view.personalFor ? view.title : "Default view"
	return { list: "List", document: "Document", compare: "Comparison", chart: "Chart" }[latest(view).kind]
}

// The selective index may include apps not downloaded yet. The live item
// takes precedence for a pending offline creation or snooze.
export const catalog = function (w: Workspace, now: number): Entry[] {
	const items = new Map(w.items.map(item => [item.id, item]))
	const entries: Entry[] = []
	for (const row of w.index ?? []) {
		const item = items.get(row.id)
		items.delete(row.id)
		if (!row.expires || row.expires > now) entries.push(item ?? row)
	}
	return [...entries, ...items.values()]
}

export const viewMatches = function (entries: Entry[], query: string) {
	const matches = new Map<string, Entry>()
	if (query) {
		for (const view of entries) {
			if (view.kind !== "application" || !view.personalFor || !view.title.toLowerCase().includes(query)) continue
			if (!matches.has(view.personalFor) || view.title.toLowerCase() === query) matches.set(view.personalFor, view)
		}
	}
	return matches
}
