import type { AppContext } from "./applications"
import {
	canEdit,
	currentProgram,
	Denied,
	legacyValues,
	records,
	resourceSource,
	sourceFields,
} from "./bindings"
import { latest, type Application, type Item } from "./shared"

// Approval and inference use the same single input. A new layout never inherits
// the default program, its bindings, or the other views on this resource.
export const personalContext = function (items: Item[], id: string, view?: Application) {
	const source = resourceSource(items, id)
	if (view && (view.personalFor !== id || view.data !== source.id || view.bindings.length))
		throw new Denied("Choose a personal view of this resource.")
	const fields = sourceFields(source)
	const self: AppContext = {
		name: "self",
		title: source.title,
		kind: source.kind === "data" ? "data" : latest(source).kind,
		fields,
		records: source.kind === "data" ? records(source).map((row) => row.values) : legacyValues(latest(source)),
		access: canEdit(source) ? "edit" : "read",
	}
	const sources = [self]
	return view ? { sources, previous: { program: currentProgram(view), fields } } : { sources }
}
