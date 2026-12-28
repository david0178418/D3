import type { Reference } from "./applications"
import { activeInvitations, guestCatalog } from "./guest-access"
import { checksum } from "./peer-state"
import { resolveEmbedded, storedViews } from "./resource-views"
import type { Application, Resource, State, Task } from "./shared"
import { records, sourceFields } from "./bindings"

// Field names alone cannot distinguish a removed input from its replacement.
export const inputStamp = function (state: State, references: Reference[], self?: string) {
	return checksum([self, ...references.filter((b) => b.access !== "model").map((b) => b.id)].map((id) => {
		const source = state.items.find((i) => i.id === id)
		if (source?.kind === "data") return [id, source.definitions?.at(-1)?.id, source.fields, source.collections]
		if (source?.kind === "resource") return [id, sourceFields(source)]
		return [id, source?.kind === "application" && source.history.length]
	}))
}

export const recordStamp = function (state: State, target: Application | Resource) {
	const data = target.kind === "resource" ? target : state.items.find((item) => item.id === target.data)
	if (data?.kind === "resource") return checksum([data.id, data.history, data.rowHistory])
	if (data?.kind === "data") return checksum([data.id, data.fields, data.collections, data.definitions,
		data.history.length, records(data)])
	return ""
}

// Evaluate actual grants, including a view reachable through a combination
// of invitations. Never put claim codes or private account IDs in the preview.
export const impact = function (
	state: State, app: Application | Resource, proposal: NonNullable<Task["proposal"]>, now: number,
	draft: { items: State["items"]; app: Application },
) {
	const copy = proposal.plan?.change.mode === "copy"
	const root = app.kind === "application" ? app.personalFor ?? app.id : app.id
	const source = app.kind === "application" ? app.data : app.id
	const messages: string[] = []
	const guests = activeInvitations(state, now)
	const groups = new Map<string, typeof guests>()
	for (const grant of guests) {
		const key = grant.account ?? grant.claimedBy ?? grant.id
		groups.set(key, [...groups.get(key) ?? [], grant])
	}
	for (const grants of groups.values()) {
		const workspace = grants.find((g) => g.scope === "workspace")
		const before = guestCatalog(state.items, grants).catalog
		const after = guestCatalog(draft.items, grants).catalog
		const names = grants.map((g) => g.name).join(", ")
		const layout = after.find((e) => e.kind === "view" && e.id === draft.app.id)
		const full = after.find((e) => e.kind === "records" && e.resource === (copy ? draft.app.id : root))
		if (copy && workspace) messages.push(workspace.name + " has workspace access and will see the new app and its imported records.")
		else if (full || layout) {
			messages.push(names + (full
				? " can see all records, including new and hidden fields."
				: " can use this layout and see its inputs, including new and hidden fields, without separate access to the records.") +
				(layout?.editUntil || full?.editUntil ? " Edit access is included." : " View only."))
		}
		for (const entry of after) {
			if (entry.kind !== "view" || before.some((e) => e.key === entry.key) || (copy && workspace && entry.id === draft.app.id)) continue
			messages.push(names + " will gain access to " + entry.title + " through its connected records.")
		}
		for (const entry of before) {
			if (entry.kind === "view" && !after.some((e) => e.key === entry.key))
				messages.push(names + " will lose access to " + entry.title + " because its inputs changed.")
		}
	}
	const shares = state.shares.filter((s) => s.expires > now && (s.item === root || s.views?.some((v) => v.id === app.id)))
	if (!copy) for (const share of shares) {
		if (share.mode === "application" && share.views?.some((v) => v.id === app.id))
			messages.push("The reusable link for " + (share.recipient ?? "this version") + " will stop working.")
		if (share.mode === "resource")
			messages.push((share.recipient ?? "Direct link recipients") + " can see the default layout and all records, including new fields.")
		if (app.kind === "resource" && share.mode !== "resource" && share.mode !== "application")
			messages.push("The old checklist link will stop working. Share the new app to replace it.")
	}
	const byId = new Map(state.items.map((item) => [item.id, item]))
	const consumers = copy ? [] : state.items.flatMap((item) => {
		if (item.kind !== "application" || item.id === app.id) return []
		const data = item.data && byId.get(item.data)
		const placements = data && data.kind === "data" ? storedViews(data).filter((ref) =>
			ref.resourceId === root && (root === app.id || ref.viewId === app.id) &&
			resolveEmbedded(state.items, item, ref)) : []
		const embeds = item.bindings.some((b) => b.id === app.id && b.access === "view")
		const bound = item.bindings.some((b) => b.id === source)
		if (placements.length || embeds) messages.push(item.title + " will keep its selected layout.")
		if (item.personalFor === root || bound || embeds || placements.length)
			return [[item.id, item.history.length, item.bindings, item.data, placements]]
		return []
	})
	const grantInfo = guests.map(({ id, scope, target, name, access, expires, claimedBy, account }) =>
		[id, scope, target, name, access, expires, claimedBy, account])
	const stamp = checksum([app.kind, app.id, app.defaultView, app.temporary, source,
		app.kind === "application" && [app.personalFor, app.bindings, app.disconnected],
		grantInfo, shares, consumers, messages, inputStamp(state, [...app.kind === "application" ? app.bindings : [], ...proposal.additions ?? []], source)])
	return { stamp, messages }
}
