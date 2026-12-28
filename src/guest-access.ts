import type { GuestAccess, GuestEntry } from "./guest-protocol"
import { isRoot, referenceTo, resolveView } from "./resource-views"
import type { Invitation, Item, State } from "./shared"
import { digest } from "./storage"
import type { SavedTemplate } from "./templates"

// Evaluate independent grants before meeting the permissions of a view's
// dependencies. Keep separate read/edit deadlines so expiry offline can
// downgrade a recipient without taking away their other grants.
const none = { readUntil: 0, editUntil: 0 }
const union = function (a: GuestAccess, b: GuestAccess) {
	return { readUntil: Math.max(a.readUntil, b.readUntil), editUntil: Math.max(a.editUntil, b.editUntil) }
}
const intersect = function (a: GuestAccess, b: GuestAccess) {
	return { readUntil: Math.min(a.readUntil, b.readUntil), editUntil: Math.min(a.editUntil, b.editUntil) }
}

export const sharable = function (item?: Item) {
	return isRoot(item) && !(item.kind === "application" && item.received)
}

export const activeInvitations = function (state: State, now: number) {
	return (state.invitations ?? []).filter((grant) => !grant.revoked && (!grant.expires || grant.expires > now))
}

export const guestCatalog = function (items: Item[], grants: Invitation[], templates: SavedTemplate[] = []) {
	let workspace = none
	let chats = none
	const resources = new Map<string, GuestAccess>()
	const views = new Map<string, GuestAccess>()
	const designs = new Map<string, GuestAccess>()
	for (const grant of grants) {
		const readUntil = grant.expires ?? Number.MAX_SAFE_INTEGER
		const access = { readUntil, editUntil: grant.access === "edit" ? readUntil : 0 }
		if (grant.scope === "workspace") {
			workspace = union(workspace, access)
			if (grant.conversations) chats = union(chats, { readUntil, editUntil: 0 })
		} else if (grant.target) {
			const map = grant.scope === "resource" ? resources : grant.scope === "template" ? designs : views
			map.set(grant.target, union(map.get(grant.target) ?? none, access))
		}
	}

	const catalog: GuestEntry[] = []
	if (!grants.length) return { workspace, catalog }
	const byId = new Map(items.map((item) => [item.id, item]))
	const sources = new Map<string, GuestAccess>()
	for (const root of items) {
		if (root.kind === "task" && !root.templateDraft && chats.readUntil) {
			catalog.push({
				...chats, kind: "chat", key: "chat:" + root.id, id: root.id, resource: root.id,
				version: Math.max(1, root.messages.length), title: root.title,
			})
		}
		if (!isRoot(root) || !sharable(root)) continue
		const permission = union(workspace, resources.get(root.id) ?? none)
		const source = root.kind === "resource" ? root : root.data && byId.get(root.data)
		if (!source || (source.kind !== "resource" && (source.kind !== "data" || source.replica))) continue
		sources.set(source.id, permission)
		if (permission.readUntil) catalog.push({
			...permission, kind: "records", key: "records:" + root.id, id: root.id, resource: root.id,
			version: 1, title: root.title,
		})
	}

	// An interface grant never supplies an independent dataset capability,
	// including to another interface that happens to read the same source.
	const permissionFor = function (id: string, path: string[]): GuestAccess {
		if (path.includes(id) || path.length >= 6) return none
		const view = byId.get(id)
		if ((view?.kind !== "application" && view?.kind !== "resource") || view.defaultView) return none
		const ref = referenceTo(view)
		if (!sharable(byId.get(ref.resourceId)) || !resolveView(items, ref)) return none
		let inherited = union(workspace, resources.get(ref.resourceId) ?? none)
		if (view.kind === "application") {
			const deps: GuestAccess[] = []
			if (view.data) deps.push(sources.get(view.data) ?? none)
			for (const binding of view.bindings) {
				if (binding.access === "model") continue
				deps.push(binding.access === "view"
					? permissionFor(binding.id, [...path, id])
					: sources.get(binding.id) ?? none)
			}
			if (deps.length) inherited = deps.reduce(intersect)
			if (view.disconnected.length) inherited = none
		}
		return path.length ? inherited : union(inherited, views.get(id) ?? none)
	}
	for (const view of items) {
		if (view.kind !== "resource" && view.kind !== "application") continue
		const access = permissionFor(view.id, [])
		if (!access.readUntil) continue
		const resource = referenceTo(view).resourceId
		const aliases = view.kind === "application" ? view.bindings.flatMap(({ access, name, id }) => {
			const child = byId.get(id)
			if (access !== "view" || (child?.kind !== "resource" && child?.kind !== "application")) return []
			return [{ name, target: referenceTo(child) }]
		}) : []
		catalog.push({
			...access, key: "view:" + view.id, id: view.id, kind: "view", title: view.title,
			resource, version: view.kind === "application" ? view.history.length : 1, aliases,
			generated: view.kind === "application",
			// Disconnecting an input does not necessarily change the code version.
			// Invalidate unopened cached projections even when they are not fetched.
			bindings: view.kind === "application" ? digest(JSON.stringify([
				view.data, view.bindings.map((b) => [b, sources.has(b.id)]), view.disconnected,
			])) : undefined,
		})
	}
	for (const { id, design, version, stamp } of templates) {
		const access = union(workspace, designs.get(id) ?? none)
		if (access.readUntil) catalog.push({
			...access, key: "template:" + id, kind: "template", id, resource: id, version, bindings: stamp, title: design.title,
		})
	}
	return { workspace, catalog }
}
