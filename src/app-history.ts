import { Denied } from "./bindings"
import { acceptsForm, compatible, definitionAt, layoutStamp } from "./layout-data"
import { independentData, pin } from "./app-evolution"
import type { Application, Item } from "./shared"

// A program version can be replayed only against identities it understands.
// A new required relationship would leave its old insert form unable to save.
export const historyView = function (items: Item[], app: Application, version: number) {
	const program = app.history[version - 1]
	if (!program || app.received || app.defaultView) throw new Denied("This version is unavailable.")
	const view = structuredClone(app)
	view.history = view.history.slice(0, version)
	view.schemas = view.schemas?.filter((stamp) => stamp.version <= version)
	let works = true
	for (const name of ["self", ...app.bindings.map((b) => b.name)]) {
		const stamp = layoutStamp(app, name, version)
		if (!stamp) continue
		const id = name === "self" ? app.data : app.bindings.find((b) => b.name === name)?.id
		const data = items.find((item) => item.id === id)
		if (data?.kind !== "data") continue
		const original = data.definitions?.find((d) => d.id === stamp.definition) ??
			(stamp.definition === data.id ? definitionAt(data, 1) : undefined)
		if (!original || !compatible(data, original, name) ||
			((name === "self" || app.bindings.some((b) => b.name === name && b.access === "edit")) &&
				!acceptsForm(data, original, name))) works = false
	}
	const data = items.find((item) => item.id === app.data)
	const stamp = layoutStamp(app, "self", version)
	const snapshot = !app.personalFor && data?.kind === "data" && !data.replica && stamp &&
		stamp.at <= data.history.length && definitionAt(data, stamp.at).id === stamp.definition
		? { data, at: stamp.at } : undefined
	return { program, view, works, snapshot }
}

export const restoreLayout = function (items: Item[], app: Application, version: number, now: number) {
	const { program, works } = historyView(items, app, version)
	if (!works) throw new Denied("The earlier layout no longer fits these records. Recover a separate copy instead.")
	const previous = app.history.length
	for (const name of ["self", ...app.bindings.map((b) => b.name)]) {
		const stamp = layoutStamp(app, name, version)
		if (!stamp) continue
		const source = name === "self" ? app.data : app.bindings.find((b) => b.name === name)?.id
		const data = items.find((i) => i.id === source)
		if (data?.kind !== "data") continue
		pin(app, name, previous + 1, stamp.definition, data.history.length)
	}
	app.history.push(program)
	app.updated = now
}

export const recoverSnapshot = function (items: Item[], app: Application, version: number, now: number) {
	const { snapshot, program } = historyView(items, app, version)
	if (!snapshot) throw new Denied("This version has no complete record snapshot.")
	const title = app.title.slice(0, 170) + " · recovered v" + version
	const data = independentData(snapshot.data, title, now, snapshot.at)
	const recovered: Application = {
		id: crypto.randomUUID(), kind: "application", title, data: data.id, history: [program], updated: now,
		life: { pinned: false }, bindings: [], disconnected: [...app.disconnected, ...app.bindings.map((b) => b.name)],
	}
	return { data, app: recovered }
}
