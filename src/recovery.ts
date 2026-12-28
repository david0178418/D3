import { isRoot, resolveView, visitStoredViews } from "./resource-views"
import { z } from "zod"
import { Denied } from "./bindings"
import { stateSchema, type DataResource, type State } from "./shared"
import { starterTemplates } from "./template-starters"

// Only data explicitly selected here crosses the recovery boundary. In
// particular, a file cannot install devices, live shares or provider grants.
export const restoreSchema = z.strictObject({
	workspaceId: z.uuid(),
	checkpoint: z.uuid(),
	revision: z.string(),
	settings: z.boolean(),
	items: stateSchema.shape.items,
	templates: stateSchema.shape.templates,
	detailed: z.boolean(),
	presets: stateSchema.shape.presets,
	policy: stateSchema.shape.policy,
})
export type Restore = z.infer<typeof restoreSchema>

// Before the first field change a layout identifies the implicit definition
// by its data ID. Once definitions exist their IDs are permanent, even when
// the oldest happens to equal the original data ID. Resolve aliases before
// rewriting any item or binding, regardless of the order in the backup.
export const remapImplicitDefinitions = function (items: State["items"], remap: (id: string) => string) {
	const implicit = new Set(items.flatMap((item) => item.kind === "data" && !item.definitions ? [item.id] : []))
	for (const item of items) {
		if (item.kind !== "application") continue
		for (const stamp of item.schemas ?? []) {
			const source = stamp.name === "self" ? item.data : item.bindings.find((b) => b.name === stamp.name)?.id
			if (source === stamp.definition && implicit.has(source)) stamp.definition = remap(source)
		}
	}
}

// Use the same saved picker references during recovery and workspace joins.
export const remapStoredViews = function (item: DataResource, remap: (id: string) => string) {
	visitStoredViews(item, (ref, values) => {
		values.resourceId = remap(ref.resourceId)
		values.viewId = remap(ref.viewId)
	})
}

export const restoreOwner = function (state: State, request: Restore) {
	const items = structuredClone(request.items)
	const templates = structuredClone(request.templates ?? [])
	const identities = [...items, ...templates]
	const ids = new Map(identities.map((item) => [item.id, crypto.randomUUID()]))
	if (ids.size !== identities.length) throw new Denied("Repeated item identity in recovery file.")
	// Unavailable embeds stay unavailable. Give external references fresh
	// inert IDs so they cannot accidentally resolve into the current workspace.
	const missing = new Map<string, string>()
	const remap = function (id: string) {
		const next = ids.get(id) ?? missing.get(id) ?? crypto.randomUUID()
		if (!ids.has(id)) missing.set(id, next)
		return next
	}
	const required = function (id: string) {
		const mapped = ids.get(id)
		if (!mapped) throw new Denied("Missing dependency in recovery file.")
		return mapped
	}
	const optional = function (id?: string) {
		return id ? ids.get(id) : undefined
	}
	// Never follow a reference from the file into current work, including a
	// reference to a previously deleted item. Preserve internal graph edges.
	remapImplicitDefinitions(items, required)
	for (const item of items) {
		item.id = required(item.id)
		delete item.life.deleteAt
		delete item.life.deleteDays
		switch (item.kind) {
			case "task": {
				const trial = crypto.randomUUID()
				for (const draft of [item.templateDraft, item.previousDraft]) {
					if (!draft) continue
					// Recovered steps are no longer actionable.
					delete draft.origin
					if (draft.original) draft.original.id = remap(draft.original.id)
					if (draft.source && !starterTemplates.some((t) => t.id === draft.source?.id)) draft.source.id = remap(draft.source.id)
					if (draft.published) draft.published = remap(draft.published)
					draft.trial = trial
				}
				delete item.grant
				delete item.grantIncludesHistory
				delete item.buildingWith
				if (item.source) item.source = remap(item.source)
				item.apps = item.apps?.map(remap)
				delete item.fulfilledThrough
				for (const step of item.steps ?? []) {
					if (step.target) step.target = remap(step.target)
					delete step.edits
					if (step.status === "pending" || step.status === "review") {
						step.status = "failed"
						step.error = "Recovered from backup. Ask again to review the current app and its access."
					}
				}
				for (const message of item.messages) {
					if (message.contexts) message.contexts = message.contexts.map(remap)
					if (message.attachments) message.attachments = message.attachments.map(remap)
					if (message.resource) message.resource = remap(message.resource)
					if (message.recover) message.recover = remap(message.recover)
					if (message.appSuggestion?.revise) message.appSuggestion.revise = remap(message.appSuggestion.revise)
				}
				// An approval made against a different audience cannot follow a backup.
				if (item.proposal?.accessStamp || item.proposal?.plan) delete item.proposal
				if (item.status === "working") item.status = "interrupted"
				if (item.proposal) {
					const app = optional(item.proposal.app)
					if (app) {
						for (const ref of item.proposal.additions ?? []) ref.id = remap(ref.id)
						item.proposal = { ...item.proposal, app, id: crypto.randomUUID() }
					} else delete item.proposal
				}
				for (const chat of item.sideChats ?? []) {
					chat.id = crypto.randomUUID()
					for (const turn of chat.turns) turn.result ??= { error: "Interrupted before backup." }
				}
				break
			}
			case "application":
				if (item.received) throw new Denied("Received applications cannot be restored.")
				delete item.upstream
				item.task = optional(item.task)
				if (item.data) item.data = required(item.data)
				if (item.personalFor) item.personalFor = required(item.personalFor)
				if (item.defaultView) item.defaultView = required(item.defaultView)
				item.preferredView = optional(item.preferredView)
				for (const binding of item.bindings) binding.id = remap(binding.id)
				break
			case "data":
				if (item.replica) throw new Denied("Received records cannot be restored.")
				item.receipts = []
				remapStoredViews(item, remap)
		}
	}
	for (const item of items) {
		if (
			item.kind === "application" &&
			item.personalFor &&
			!resolveView(items, { resourceId: item.personalFor, viewId: item.id })
		)
			throw new Denied("A recovered view does not match its app.")
		if (
			isRoot(item) &&
			item.defaultView &&
			!resolveView(items, { resourceId: item.id, viewId: item.defaultView })
		)
			throw new Denied("Missing default view in recovery file.")
	}
	if (!stateSchema.shape.items.safeParse(items).success)
		throw new Denied("The recovered items do not match their saved definitions. The workspace is unchanged.")
	if (request.settings) {
		state.detailed = request.detailed
		state.presets = request.presets
		state.policy = request.policy
	}
	state.items.push(...items)
	for (const template of templates) {
		state.templates ??= []
		state.templates.push({ ...template, id: required(template.id) })
	}
	return { count: identities.length }
}
