import { type Item, type State } from "./shared"
import { project, applyData } from "./peer-state"
import { remapImplicitDefinitions } from "./recovery"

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
			if (item.source) item.source = id(item.source)
			for (const message of item.messages) {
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

export const combineWorkspaces = function (target: State, source: State) {
	const imported: State = { items: [], policy: source.policy, shares: [], devices: [], presets: [], detailed: false }
	applyData(imported, project(source))
	const id = replacements(target.items.map((i) => i.id), imported.items.map((i) => i.id))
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
	target.shares.push(...imported.shares)
	target.invitations = [...target.invitations ?? [], ...imported.invitations ?? []]
	target.endedShares = [...target.endedShares ?? [], ...imported.endedShares ?? []]
	target.connections = [...target.connections ?? [], ...imported.connections ?? []]
}
