import { viewRefSchema } from "./resource-protocol"
import { isRoot, resolveView } from "./resource-views"
import { z } from "zod"
import { Denied, legacyValues } from "./bindings"
import { stateSchema, type State } from "./shared"

// Only data explicitly selected here crosses the recovery boundary. In
// particular, a file cannot install devices, live shares or provider grants.
export const restoreSchema = z.strictObject({
	workspaceId: z.uuid(),
	checkpoint: z.uuid(),
	revision: z.string(),
	settings: z.boolean(),
	items: stateSchema.shape.items,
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

export const restoreOwner = function (state: State, request: Restore) {
	const items = structuredClone(request.items)
	const ids = new Map(items.map((item) => [item.id, crypto.randomUUID()]))
	if (ids.size !== items.length) throw new Denied("Repeated item identity in recovery file.")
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
			case "task":
				delete item.grant
				delete item.grantIncludesHistory
				delete item.buildingWith
				item.source = optional(item.source)
				for (const message of item.messages) {
					message.resource = optional(message.resource)
					message.recover = optional(message.recover)
					if (message.appSuggestion) message.appSuggestion.revise = optional(message.appSuggestion.revise)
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
			case "live":
				item.source = required(item.source)
				break
			case "resource":
				delete item.decisionShare
				delete item.receipts
				item.task = item.temporary && item.task ? required(item.task) : optional(item.task)
				if (item.temporary && !item.task) throw new Denied("Missing conversation for a temporary reply.")
				if (item.defaultView) item.defaultView = required(item.defaultView)
				item.preferredView = optional(item.preferredView)
				if (item.rowHistory?.length === 0 || item.history.some((v) => v.kind !== item.history[0]?.kind))
					throw new Denied("Invalid item history.")
				for (const [offset, rows] of (item.rowHistory ?? []).toReversed().entries()) {
					const view = item.history.at(-offset - 1)
					if (
						!view ||
						rows.some((row) => row.version > item.history.length - offset) ||
						legacyValues(view).length !== rows.length ||
						new Set(rows.map((r) => r.id)).size !== rows.length
					)
						throw new Denied("Invalid row history in recovery file.")
				}
				break
			case "application":
				if (item.received) throw new Denied("Received applications cannot be restored.")
				delete item.upstream
				item.task = item.temporary && item.task ? required(item.task) : optional(item.task)
				if (item.temporary && !item.task) throw new Denied("Missing conversation for a temporary reply.")
				if (item.data) item.data = required(item.data)
				if (item.personalFor) item.personalFor = required(item.personalFor)
				if (item.defaultView) item.defaultView = required(item.defaultView)
				item.preferredView = optional(item.preferredView)
				for (const binding of item.bindings) binding.id = remap(binding.id)
				break
			case "data":
				if (item.replica) throw new Denied("Received records cannot be restored.")
				item.receipts = []
				item.convertedFrom = optional(item.convertedFrom)
				for (const { rows } of item.history)
					for (const { values } of rows) {
						const ref = viewRefSchema.safeParse({ resourceId: values.resourceId, viewId: values.viewId })
						if (ref.success) {
							values.resourceId = remap(ref.data.resourceId)
							values.viewId = remap(ref.data.viewId)
						}
					}
		}
	}
	for (const item of items) {
		if (
			item.kind === "application" &&
			item.personalFor &&
			!resolveView(items, { resourceId: item.personalFor, viewId: item.id })
		)
			throw new Denied("A recovered layout does not match its item.")
		if (
			isRoot(item) &&
			item.defaultView &&
			!resolveView(items, { resourceId: item.id, viewId: item.defaultView })
		)
			throw new Denied("Missing default view in recovery file.")
	}
	if (request.settings) {
		state.detailed = request.detailed
		state.presets = request.presets
		state.policy = request.policy
	}
	state.items.push(...items)
	return { count: items.length }
}
