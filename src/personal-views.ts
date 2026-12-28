import type { Reference } from "./applications"
import {
	canEdit,
	currentProgram,
	ownContext, publicFields,
	Denied,
	modelContext,
	sourceFields,
	viewSource,
} from "./bindings"
import type { Application, Item } from "./shared"

// A new view gets the owner's own data and only the extra inputs selected
// for this view. The default program and its bindings stay private.
export const personalContext = function (
	items: Item[],
	id: string,
	view?: Application,
	references: Reference[] = [],
) {
	const source = viewSource(items, id)
	if (view && (view.personalFor !== id || view.data !== source?.id))
		throw new Denied("Choose one of your layouts for this item.")
	if (source && references.some((r) => r.id === source.id && r.access !== "view"))
		throw new Denied("The owner’s records are already available in this view.")
	const { sources } = modelContext(items, references)
	if (source) sources.unshift(...ownContext(source, canEdit(source) ? "edit" : "read"))
	if (!view) return { sources }
	return {
		sources,
		previous: { program: currentProgram(view), fields: source ? publicFields(sourceFields(source)) : [] },
	}
}
