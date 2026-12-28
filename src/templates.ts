import { z } from "zod"
import {
	appFieldsSchema, collectionSchema, fieldsFor, programSchema, rowSchema, validRows, withDefaults,
	type AppRow, type Mutation,
} from "./applications"
import { Denied } from "./denied"
import type { State } from "./shared"
import { starterTemplates } from "./template-starters"

const id = z.uuid()
const version = z.int().positive()
const label = z.string().trim().min(1).max(200)
const rows = z.array(rowSchema).max(500)
const collection = collectionSchema.omit({ id: true }).strict()
export const templateDesignSchema = z.strictObject({
	title: label,
	icon: z.string().trim().min(1).max(32),
	description: z.string().trim().min(1).max(500),
	prompts: z.array(label).max(8),
	program: programSchema,
	views: z.array(z.strictObject({ title: label, program: programSchema })).max(24),
	fields: appFieldsSchema,
	collections: z.array(collection).max(12).optional(),
	setup: rows.optional(),
})
export type TemplateDesign = z.infer<typeof templateDesignSchema>

// Collection identities are local to the new app. Only their names and
// relationships belong in the design. Validate all three partitions so no
// private entry or reusable setting depends on a fictional record.
export const templateStructure = function (design: TemplateDesign) {
	return { fields: design.fields, collections: design.collections?.map((group) => ({ ...group, id: group.name })) }
}
const valid = function ({ design, examples, entries = [] }: {
	design: TemplateDesign; examples: AppRow[]; entries?: AppRow[]
}) {
	const schema = templateStructure(design)
	const setup = design.setup ?? []
	const all = [...setup, ...examples, ...entries]
	if (!design.fields.length && (all.length || design.collections?.length)) return false
	if ([design.fields, ...design.collections?.map((c) => c.fields) ?? []].flat().some((field) => field.id)) return false
	return new Set(all.map((row) => row.id)).size === all.length &&
		validRows(schema, setup) && validRows(schema, [...setup, ...examples]) && validRows(schema, [...setup, ...entries])
}
// Bundled starters have a fixed release version. Workspace templates also
// identify the exact saved contents across concurrent desktop branches.
const stamp = z.string().length(64).optional()
export const savedTemplateSchema = z.strictObject({
	id, version, stamp, design: templateDesignSchema, examples: rows,
}).refine(valid, "Check example entries, setup and their relationships.")
export type SavedTemplate = z.infer<typeof savedTemplateSchema>

export const templateDraftSchema = z.strictObject({
	trial: id, version, design: templateDesignSchema, examples: rows, entries: rows,
	edit: id.optional(),
	origin: z.strictObject({ task: id, step: id }).optional(),
	source: z.strictObject({ id, version, stamp }).optional(),
	original: z.strictObject({ id, updated: z.number() }).optional(),
	author: z.boolean().optional(),
	warnings: z.array(z.string().max(500)).max(32).optional(),
	exampleChanges: z.array(id).max(500).optional(),
	published: id.optional(),
}).refine(valid, "Check the entries and their relationships. Personal entries cannot point to example data.")
export type TemplateDraft = z.infer<typeof templateDraftSchema>

// Program revisions remount the sandbox. Manual changes have their own
// optimistic concurrency token so typing an entry keeps the app open.
export const sameDraft = function (current: TemplateDraft | undefined, next: TemplateDraft) {
	return current?.trial === next.trial && !current.published && current.version === next.version &&
		current.edit === next.edit && current.author === next.author &&
		current.source?.id === next.source?.id && current.source?.version === next.source?.version &&
		current.source?.stamp === next.source?.stamp &&
		current.original?.id === next.original?.id && current.original?.updated === next.original?.updated &&
		current.origin?.task === next.origin?.task && current.origin?.step === next.origin?.step
}

export const trialFor = function (template: SavedTemplate, author = false): TemplateDraft {
	const { design, examples, id, version, stamp } = structuredClone(template)
	return { trial: crypto.randomUUID(), version: 1, design, examples, entries: [], source: { id, version, stamp }, author }
}

export const currentTemplate = function (state: Pick<State, "templates">, { source, author }: TemplateDraft) {
	if (!source) return true
	const saved = state.templates?.find(t => t.id === source.id) ??
		(!author ? starterTemplates.find(t => t.id === source.id) : undefined)
	return saved?.version === source.version && saved.stamp === source.stamp
}

export const validateTemplateDraft = function (state: Pick<State, "items" | "templates">, draft: TemplateDraft) {
	if (!templateDraftSchema.safeParse(draft).success || draft.published)
		throw new Denied("This draft is invalid or has already been used.")
	const { source, original, author, origin } = draft
	if (origin && !original) throw new Denied("Choose the original app for this request.")
	if (source) {
		if (!currentTemplate(state, draft))
			throw new Denied("This template changed or was removed. Return to templates and reopen it.")
	} else if (!original) throw new Denied("Choose an available template or app.")
	if (original) {
		const app = state.items.find((item) => item.id === original.id)
		if (!author || source || (app?.kind !== "application" && app?.kind !== "resource") ||
			(app.kind === "application" && (app.received || app.personalFor)) || app.updated !== original.updated)
			throw new Denied("The original app changed or is unavailable. Reopen it to create a template.")
	}
}

// Trial writes have no route to Runtime, live D3 data or the offline queue.
// The same schema, capacity and reference checks apply as for persisted rows.
export const editTrial = function (draft: TemplateDraft, group: "examples" | "entries" | "setup", edit: Mutation) {
	const fields = fieldsFor(templateStructure(draft.design), edit.name)
	if (!fields) throw new Denied("This input is unavailable.")
	const before = (group === "setup" ? draft.design.setup : draft[group]) ?? []
	let next: AppRow[]
	if (edit.op === "insert") {
		next = [...before, {
			id: crypto.randomUUID(), version: 1, ...(edit.name === "self" ? {} : { collection: edit.name }),
			values: withDefaults(fields, edit.values),
		}]
	} else {
		const changed = before.find((r) => r.id === edit.id && (r.collection ?? "self") === edit.name)
		if (!changed || changed.version !== edit.version)
			throw new Denied("This entry changed or belongs to reusable setup. Review it first.")
		next = edit.op === "remove" ? before.filter((r) => r !== changed) : before.map((r) => r !== changed ? r :
			{ ...r, version: r.version + 1, values: { ...r.values, ...edit.values } })
	}
	const output = group === "setup" ? { ...draft, design: { ...draft.design, setup: next } } : { ...draft, [group]: next }
	if (!draft.author && group === "examples") {
		const changed = new Set(draft.exampleChanges)
		const added = next.at(-1)
		if (edit.op === "insert" && added) changed.add(added.id)
		if (edit.op === "update" && Object.values(edit.values).some((v) => typeof v !== "boolean")) changed.add(edit.id)
		if (edit.op === "remove") changed.delete(edit.id)
		output.exampleChanges = [...changed]
	}
	if (!valid(output)) throw new Denied("Check the fields and linked entries. Each app can hold up to 500 entries.")
	return output
}
