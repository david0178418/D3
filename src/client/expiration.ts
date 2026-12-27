import { forgetViews } from "../replica"
import type { Workspace } from "../shared"

// Use the same cleanup rules as the recipient desktop. Browser copies
// intentionally have no connection records, so mark the data explicitly.
const withoutReceived = function (w: Workspace, all: boolean): Workspace {
	const removed = new Set<string>()
	for (const item of w.index ?? [])
		if ((all && item.received) || (item.expires !== undefined && item.expires <= Date.now()))
			removed.add(item.id)
	for (const item of w.items) {
		if (item.kind === "data" && item.replica && (all || item.replica.expires <= Date.now()))
			removed.add(item.id)
	}
	for (const item of w.items) {
		if (item.kind === "application" && ((item.data && removed.has(item.data)) || (all && item.received)))
			removed.add(item.id)
	}
	if (!removed.size) return w
	const items = structuredClone(w.items.filter((item) => !removed.has(item.id)))
	const state = { ...w, items, devices: [], shares: [] }
	forgetViews(state, removed)
	const index = w.index
		?.filter((item) => !removed.has(item.id))
		.map((item) => ({ ...item, dependencies: item.dependencies.filter((id) => !removed.has(id)) }))
	return { ...w, items: state.items, index }
}

export const pruneExpired = function (w: Workspace) {
	return withoutReceived(w, false)
}

export const privateCopy = function (workspace: Workspace): Workspace {
	const w = pruneExpired(workspace)
	return {
		...w,
		desktop: false,
		devices: [],
		shares: [],
		loginLinks: undefined,
		deviceCode: undefined,
		providerSession: "00000000-0000-0000-0000-000000000000",
		chatgpt: { registrations: [], models: [] },
		providerModels: undefined,
		claudeBilling: undefined,
		claudeProfile: undefined,
		items: w.items.map((item) => {
			switch (item.kind) {
				case "task":
					return { ...item, grant: undefined, grantIncludesHistory: undefined }
				case "resource":
					return { ...item, receipts: undefined, decisionShare: undefined }
				case "data":
					return { ...item, receipts: [] }
				default:
					return item
			}
		}),
	}
}

export const portable = function (w: Workspace): Workspace {
	return withoutReceived({ ...privateCopy(w), notices: undefined }, true)
}
