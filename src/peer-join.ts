import { type Item, type State } from "./shared"
import { project, applyData } from "./peer-state"
import { remapImplicitDefinitions } from "./recovery"
import { starterTemplates } from "./template-starters"

const isStarter = (id: string) => starterTemplates.some((starter) => starter.id === id)

// Independent workspaces can have colliding item IDs (e.g. after detaching).
// Allocate all replacement IDs before rewriting links, including references to
// items later in the collection. Never substitute inside user text or programs.
const replacements = function (taken: string[], incoming: string[]) {
	const used = new Set(taken)
	const occupied = new Set([...taken, ...incoming])
	const ids = new Map<string, string>()
	for (const old of incoming) {
		if (!used.has(old) || ids.has(old)) continue
		let next = crypto.randomUUID()
		while (occupied.has(next)) next = crypto.randomUUID()
		ids.set(old, next)
		occupied.add(next)
	}
	return function (id: string) {
		return ids.get(id) ?? id
	}
}

const remapItem = function (item: Item, id: (key: string) => string, grant: (key: string) => string) {
	item.id = id(item.id)
	switch (item.kind) {
		case "task":
			for (const draft of [item.templateDraft, item.previousDraft]) {
				if (!draft) continue
				if (draft.origin) draft.origin.task = id(draft.origin.task)
				if (draft.original) draft.original.id = id(draft.original.id)
				if (draft.source && !isStarter(draft.source.id)) draft.source.id = id(draft.source.id)
				if (draft.published) draft.published = id(draft.published)
				draft.trial = id(draft.trial)
			}
			if (item.source) item.source = id(item.source)
			item.apps = item.apps?.map(id)
			if (item.buildingWith) item.buildingWith = item.buildingWith.map(id)
			for (const step of item.steps ?? []) if (step.target) step.target = id(step.target)
			for (const message of item.messages) {
				if (message.contexts) message.contexts = message.contexts.map(id)
				if (message.resource) message.resource = id(message.resource)
				if (message.recover) message.recover = id(message.recover)
				if (message.appSuggestion?.revise) message.appSuggestion.revise = id(message.appSuggestion.revise)
			}
			if (item.proposal) {
				item.proposal.app = id(item.proposal.app)
				for (const ref of item.proposal.additions ?? []) ref.id = id(ref.id)
			}
			break
		case "resource":
			if (item.task) item.task = id(item.task)
			if (item.defaultView) item.defaultView = id(item.defaultView)
			if (item.preferredView) item.preferredView = id(item.preferredView)
			if (item.decisionShare) item.decisionShare = grant(item.decisionShare)
			break
		case "application":
			if (item.task) item.task = id(item.task)
			if (item.defaultView) item.defaultView = id(item.defaultView)
			if (item.preferredView) item.preferredView = id(item.preferredView)
			if (item.personalFor) item.personalFor = id(item.personalFor)
			if (item.data) item.data = id(item.data)
			for (const ref of item.bindings) ref.id = id(ref.id)
			break
		case "live":
			item.source = id(item.source)
			break
		case "data":
			if (item.replica) break
			if (item.convertedFrom) item.convertedFrom = id(item.convertedFrom)
			for (const revision of item.history) {
				for (const { values } of revision.rows) {
					if (typeof values.resourceId === "string" && typeof values.viewId === "string") {
						values.resourceId = id(values.resourceId)
						values.viewId = id(values.viewId)
					}
				}
			}
	}
}

const grantIds = function (state: State) {
	return [...state.shares, ...state.invitations ?? [], ...state.endedShares ?? []].map((grant) => grant.id)
}

// Detached workspaces may have lost different apps. An unavailable result
// on either side must not start referring to a same-ID app from the other.
const identities = function (state: State) {
	const ids = [...state.items, ...state.templates ?? []].map((item) => item.id)
	for (const item of state.items) {
		if (item.kind !== "task") continue
		for (const draft of [item.templateDraft, item.previousDraft]) {
			if (!draft) continue
			ids.push(draft.trial)
			if (draft.origin) ids.push(draft.origin.task)
			if (draft.original) ids.push(draft.original.id)
			if (draft.source && !isStarter(draft.source.id)) ids.push(draft.source.id)
			if (draft.published) ids.push(draft.published)
		}
		if (item.source) ids.push(item.source)
		if (item.apps) ids.push(...item.apps)
		for (const step of item.steps ?? []) if (step.target) ids.push(step.target)
		for (const message of item.messages) {
			if (message.contexts) ids.push(...message.contexts)
			if (message.resource) ids.push(message.resource)
			if (message.recover) ids.push(message.recover)
			if (message.appSuggestion?.revise) ids.push(message.appSuggestion.revise)
		}
	}
	return ids
}

export const combineWorkspaces = function (target: State, source: State) {
	const imported: State = { items: [], policy: source.policy, shares: [], devices: [], presets: [], detailed: false }
	applyData(imported, project(source))
	const id = replacements(identities(target), identities(imported))
	const grant = replacements(grantIds(target), grantIds(imported))
	remapImplicitDefinitions(imported.items, id)
	for (const item of imported.items) remapItem(item, id, grant)
	for (const share of imported.shares) {
		share.id = grant(share.id)
		share.item = id(share.item)
		for (const permission of share.permissions ?? []) permission.id = id(permission.id)
		for (const view of share.views ?? []) view.id = id(view.id)
	}
	for (const invitation of imported.invitations ?? []) {
		invitation.id = grant(invitation.id)
		if (invitation.target) invitation.target = id(invitation.target)
	}
	for (const connection of imported.connections ?? []) connection.data = id(connection.data)
	for (const ended of imported.endedShares ?? []) ended.id = grant(ended.id)
	target.legacyViewIds ??= {}
	for (const [key, value] of Object.entries(imported.legacyViewIds ?? {}))
		target.legacyViewIds[key] ??= id(value)
	target.items.push(...imported.items)
	for (const template of imported.templates ?? []) {
		target.templates ??= []
		target.templates.push({ ...template, id: id(template.id) })
	}
	for (const [app, preferences] of Object.entries(imported.appPreferences ?? {})) {
		target.appPreferences ??= {}
		target.appPreferences[id(app)] = preferences
	}
	target.shares.push(...imported.shares)
	target.invitations = [...target.invitations ?? [], ...imported.invitations ?? []]
	target.endedShares = [...target.endedShares ?? [], ...imported.endedShares ?? []]
	target.connections = [...target.connections ?? [], ...imported.connections ?? []]
}
