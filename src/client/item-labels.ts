import { latest, type Item, type Workspace } from "../shared"

type Entry = Item | NonNullable<Workspace["index"]>[number]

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
