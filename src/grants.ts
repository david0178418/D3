import { defaultView, isDefault, referenceTo } from "./resource-views"
import { builtinProgram } from "./builtin-program"
import { collectionOf, layoutDefinition, projectRows } from "./layout-data"
import type { AppInput, Definition, ViewPath } from "./applications"
import { canEdit, currentProgram, Denied, resourceSource, viewSource } from "./bindings"
import type { Application, DataResource, GuestFrame, Item, Permission, Resource, Share } from "./shared"

type Scope = Pick<Share, "mode" | "item" | "permissions" | "views" | "access">

export const currentGrant = function (items: Item[], scope: Scope) {
	if (scope.mode === "resource") {
		const item = items.find((i) => i.id === scope.item)
		return (
			!!scope.access &&
			(item?.kind === "application"
				? !item.received && !item.personalFor && !item.temporary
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
	if (app.received || !isDefault(items, app) || app.temporary)
		throw new Denied("Only the owner’s current default view can be shared.")
	if (new Set(permissions.map((p) => p.id)).size !== permissions.length)
		throw new Denied("Choose one permission per item.")
	const views = [{ id: app.id, version: app.history.length }]
	for (const { id, access } of permissions) {
		const item = items.find((i) => i.id === id)
		const level =
			id === app.data
				? "edit"
				: app.bindings.find((b) => b.id === id && (b.access === "view") === (access === "view"))?.access
		if (
			access === "view" &&
			level === "view" &&
			item?.kind === "application" &&
			!item.received &&
			isDefault(items, item) &&
			!item.temporary
		) {
			views.push({ id, version: item.history.length })
			continue
		}
		if (
			!item ||
			(level !== "read" && level !== "edit") ||
			(item?.kind === "data" ? item.replica : item?.kind !== "resource" || item.temporary) ||
			(access !== "read" && !(access === "edit" && level === "edit" && canEdit(item)))
		)
			throw new Denied("This permission is outside the application's access.")
	}
	return { item: app.id, mode: "application" as const, permissions, views }
}

type Input = {
	name: string
	writable: boolean
	source?: DataResource | Resource
	definition?: Definition
	collection?: string
}

const inputs = function (input: Input, app?: Application): Input[] {
	const { source, name } = input
	if (source?.kind !== "data") return [input]
	const definition = app && layoutDefinition(app, source, name)
	const collections = (definition ?? source).collections ?? []
	return [
		{ ...input, definition },
		...(name === "self" ? collections.map(({ name }) => ({
			...input, name, collection: collectionOf(name), definition,
		})) : []),
	]
}

export const resolvePath = function (items: Item[], path: ViewPath, scope?: Scope, now = Date.now()): Input[] {
	if (scope && (!currentGrant(items, scope) || (scope.mode !== "resource" && scope.item !== path[0]?.id)))
		throw new Denied("This application is outside the invitation.")
	if (scope?.mode === "resource") {
		const frame = directFrame(items, scope)
		if (path.length !== 1 || path[0]?.id !== frame.path[0]?.id || path[0]?.version !== frame.path[0]?.version)
			throw new Denied("This shared view changed. Reopen it.")
		const app = items.find((item) => item.id === path[0]?.id)
		return inputs({ name: "self", writable: frame.editable.length > 0, source: resourceSource(items, scope.item) },
			app?.kind === "application" ? app : undefined)
	}
	if (!scope && path.length === 1 && path[0]?.version === 1) {
		const root = items.find((item) => item.id === path[0]?.id)
		if (root?.kind === "resource" && !root.defaultView)
			return [{ name: "self", writable: canEdit(root), source: root }]
	}
	const ancestors: Application[] = []
	for (const { id, version, copy } of path) {
		const app = items.find((item) => item.id === id)
		if (scope && !scope.views?.some((view) => view.id === id && view.version === version))
			throw new Denied("This view is outside the invitation.")
		if (app?.kind !== "application" || app.defaultView || app.history.length !== version)
			throw new Denied("The application changed or is unavailable. Reopen it.")
		if (copy && (!app.received || app.data !== copy))
			throw new Denied("This shared copy changed. Reopen the item.")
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
	const bindings = app.data ? [{ name: "self", id: app.data, access: "edit" }, ...app.bindings] : app.bindings
	return bindings
		.filter((b) => b.access === "read" || b.access === "edit")
		.flatMap((b) => {
			const item = items.find((i) => i.id === b.id)
			const source =
				item?.kind === "resource" || (item?.kind === "data" && (!item.replica || item.replica.expires > now))
					? item
					: undefined
			const grants = ancestors.map(
				(parent) =>
					parent.bindings.find(
						(grant) => grant.id === b.id && (grant.access === "read" || grant.access === "edit"),
					)?.access,
			)
			if (scope) grants.push(scope.permissions?.find((p) => p.id === b.id)?.access)
			const allowed = grants.every((g) => g === "read" || g === "edit")
			const writable = !!source && b.access === "edit" && grants.every((g) => g === "edit") && canEdit(source)
			return inputs({ name: b.name, writable, source: allowed ? source : undefined }, app)
		})
}

export const readInputs = function (items: Item[], path: ViewPath, scope?: Scope): AppInput[] {
	return resolvePath(items, path, scope).map(({ name, writable, source, definition }) =>
		source
			? { name, writable, rows: projectRows(source, name, definition) }
			: { name, writable: false, rows: [], error: "This item is unavailable or access was removed." },
	)
}

// A name and an opaque selection are enough to find an independently
// opened invitation. Never include the referenced code, records or title.
const embeds = function (items: Item[], app: Application) {
	return app.bindings.flatMap(({ name, id, access }) => {
		if (access !== "view") return []
		const child = items.find((i) => i.id === id)
		const target =
			child?.kind === "application" || child?.kind === "resource"
				? referenceTo(child)
				: { resourceId: id, viewId: id }
		return [{ name, target }]
	})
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
		frames.push({
			path,
			resourceId: item.personalFor ?? item.id,
			title: item.title,
			program: currentProgram(item),
			missing,
			editable,
			embeds: embeds(items, item),
		})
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
		throw new Denied("This item is unavailable.")
	const writable = share.access === "edit" && canEdit(resourceSource(items, root.id))
	const view = defaultView(items, root)
	return {
		title: root.title,
		resourceId: root.id,
		embeds: view.kind === "application" ? embeds(items, view) : undefined,
		path: [{ id: view.id, version: view.kind === "application" ? view.history.length : 1 }],
		program: view.kind === "application" ? currentProgram(view) : builtinProgram(view, writable),
		missing: view.kind === "application" ? [...view.disconnected, ...view.bindings.map((b) => b.name)] : [],
		editable: writable ? inputs({ name: "self", writable, source: resourceSource(items, root.id) },
			view.kind === "application" ? view : undefined).map((b) => b.name) : [],
	}
}

// A full data grant follows all collections. A view grant follows just its
// inputs, including their pinned names. Preview and delivery must agree.
export const guestInputs = function (items: Item[], id: string, version?: number) {
	const selected = version ? resolvePath(items, [{ id, version }]) :
		inputs({ name: "self", source: viewSource(items, id), writable: true })
	if (selected.some((input) => !input.source)) return
	return selected.flatMap(({ name, source, writable, definition }) => {
		// Neither workspace sharing nor a view delegates someone else's grant.
		if (!source || (source.kind === "data" ? source.replica : source.temporary)) return []
		return [{ name, source, definition, writable: writable && canEdit(source) }]
	})
}
