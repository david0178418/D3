import { builtinProgram } from "./builtin-program"
import type { AppInput, ViewPath } from "./applications"
import { canEdit, currentProgram, Denied, sourceRows, resourceSource } from "./bindings"
import type { Application, GuestFrame, Item, Permission, Share } from "./shared"

type Scope = Pick<Share, "mode" | "item" | "permissions" | "views" | "access">

export const currentGrant = function (items: Item[], scope: Scope) {
	if (scope.mode === "resource") {
		const item = items.find((i) => i.id === scope.item)
		return (
			!!scope.access &&
			(item?.kind === "application"
				? !item.received && !item.personalFor
				: item?.kind === "resource" && !item.temporary)
		)
	}
	return (
		scope.mode === "application" &&
		!!scope.permissions &&
		!!scope.views?.length &&
		scope.views.every(({ id, version }) => {
			const item = items.find((i) => i.id === id)
			return item?.kind === "application" && item.history.length === version
		})
	)
}

// The owner selects a subset of the root application's capabilities. A nested
// application cannot introduce a resource that the root did not already have.
export const reviewGrant = function (items: Item[], app: Application, permissions: Permission[]) {
	if (app.received || app.personalFor) throw new Denied("Only the original application can be shared.")
	if (new Set(permissions.map((p) => p.id)).size !== permissions.length)
		throw new Denied("Choose one permission per resource.")
	const views = [{ id: app.id, version: app.history.length }]
	for (const { id, access } of permissions) {
		const item = items.find((i) => i.id === id)
		const level = id === app.data ? "edit" : app.bindings.find((b) => b.id === id)?.access
		if (access === "view" && level === "view" && item?.kind === "application") {
			views.push({ id, version: item.history.length })
			continue
		}
		if (
			(level !== "read" && level !== "edit") ||
			(item?.kind !== "data" && (item?.kind !== "resource" || item.temporary)) ||
			(access !== "read" && !(access === "edit" && level === "edit" && canEdit(item)))
		)
			throw new Denied("This permission is outside the application's access.")
	}
	return { item: app.id, mode: "application" as const, permissions, views }
}

export const resolvePath = function (items: Item[], path: ViewPath, scope?: Scope) {
	if (scope && (!currentGrant(items, scope) || scope.item !== path[0]?.id))
		throw new Denied("This application is outside the invitation.")
	if (scope?.mode === "resource") {
		const frame = directFrame(items, scope)
		if (path.length !== 1 || path[0]?.version !== frame.path[0]?.version)
			throw new Denied("This shared view changed. Reopen it.")
		return [{ name: "self", writable: frame.editable.length > 0, source: resourceSource(items, scope.item) }]
	}
	const ancestors: Application[] = []
	for (const { id, version } of path) {
		const app = items.find((item) => item.id === id)
		if (scope && !scope.views?.some((view) => view.id === id && view.version === version))
			throw new Denied("This view is outside the invitation.")
		if (app?.kind !== "application" || app.history.length !== version)
			throw new Denied("The application changed or is unavailable. Reopen it.")
		if (
			ancestors.some(
				(parent) => parent.id === id || !parent.bindings.some((b) => b.id === id && b.access === "view"),
			)
		)
			throw new Denied("This nested view is unavailable or circular.")
		ancestors.push(app)
	}
	const app = ancestors.pop()
	if (!app) throw new Denied("Open an application first.")
	const bindings = [{ name: "self", id: app.data, access: "edit" }, ...app.bindings]
	return bindings
		.filter((b) => b.access === "read" || b.access === "edit")
		.map((b) => {
			const item = items.find((i) => i.id === b.id)
			const source =
				item?.kind === "data" || (item?.kind === "resource" && !item.temporary) ? item : undefined
			const grants = ancestors.map((parent) => parent.bindings.find((grant) => grant.id === b.id)?.access)
			if (scope) grants.push(scope.permissions?.find((p) => p.id === b.id)?.access)
			const allowed = grants.every((g) => g === "read" || g === "edit")
			const writable = !!source && b.access === "edit" && grants.every((g) => g === "edit") && canEdit(source)
			return { name: b.name, writable, source: allowed ? source : undefined }
		})
}

export const readInputs = function (items: Item[], path: ViewPath, scope?: Scope): AppInput[] {
	return resolvePath(items, path, scope).map(({ name, writable, source }) =>
		source
			? { name, writable, rows: sourceRows(source) }
			: { name, writable: false, rows: [], error: "Resource unavailable or access removed." },
	)
}

// Only frame code and aliases cross the invitation boundary. Resolve records
// separately on every read, write and subscription refresh.
export const guestFrames = function (items: Item[], app: Application, scope: Scope) {
	const frames: GuestFrame[] = []
	const visit = function (item: Application, parents: Application[]) {
		const apps = [...parents, item]
		const path = apps.map((a) => ({ id: a.id, version: a.history.length }))
		const sources = resolvePath(items, path, scope)
		const missing = [...item.disconnected, ...sources.filter((s) => !s.source).map((s) => s.name)]
		const editable = sources.filter((s) => s.writable).map((s) => s.name)
		frames.push({ path, title: item.title, program: currentProgram(item), missing, editable })
		for (const { name, id, access } of item.bindings) {
			if (access !== "view") continue
			const child = items.find((i) => i.id === id)
			if (
				child?.kind !== "application" ||
				path.length >= 6 ||
				!scope.permissions?.some((p) => p.id === id && p.access === "view") ||
				apps.some((a) => a.id === id || !a.bindings.some((b) => b.id === id && b.access === "view"))
			)
				missing.push(name)
			else visit(child, apps)
		}
	}
	visit(app, [])
	return frames
}

export const previewFrames = function (items: Item[], app: Application, permissions: Permission[]) {
	const scope = reviewGrant(items, app, permissions)
	return guestFrames(items, app, scope).map((frame) => ({
		...frame,
		inputs: readInputs(items, frame.path, scope),
	}))
}

// A direct share follows the owner's current default. It never follows
// dependencies, embedded views, workspace preferences or private revisions.
export const directFrame = function (items: Item[], share: Scope): GuestFrame {
	const root = items.find((i) => i.id === share.item)
	if (
		share.mode !== "resource" ||
		!currentGrant(items, share) ||
		(root?.kind !== "application" && root?.kind !== "resource")
	)
		throw new Denied("Resource unavailable.")
	const writable = share.access === "edit" && canEdit(resourceSource(items, root.id))
	return {
		title: root.title,
		path: [{ id: root.id, version: root.kind === "application" ? root.history.length : 1 }],
		program: root.kind === "application" ? currentProgram(root) : builtinProgram(root, writable),
		missing: root.kind === "application" ? [...root.disconnected, ...root.bindings.map((b) => b.name)] : [],
		editable: writable ? ["self"] : [],
	}
}
