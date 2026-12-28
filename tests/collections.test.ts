import { expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { beginBuild, createApplication, finishBuild } from "../src/app-domain"
import type { Field, Mutation } from "../src/applications"
import { change, maintain } from "../src/domain"
import { readInputs, writeRecord } from "../src/records"
import { restoreOwner, restoreSchema } from "../src/recovery"
import { isRoot, viewRevision } from "../src/resource-views"
import type { Application, State } from "../src/shared"
import { storage } from "../src/storage"

const empty = function (): State {
	return { items: [], shares: [], devices: [], presets: [], detailed: false, policy: { archiveDays: 0 } }
}
const reopen = function (state: State) {
	const dir = mkdtempSync(join(tmpdir(), "d3-collections-"))
	try {
		const store = storage(dir)
		try {
			store.save(state)
		} finally {
			store.close()
		}
		const opened = storage(dir)
		opened.close()
		return opened.state
	} finally {
		rmSync(dir, { recursive: true, force: true })
	}
}
const application = function (state: State, id?: string) {
	const app = state.items.find((item) => item.id === id)
	if (app?.kind !== "application") throw Error("Missing app")
	return app
}
const rows = function (state: State, app: Application, name: string) {
	const input = readInputs(state.items, [viewRevision(app)]).find((input) => input.name === name)
	if (!input || input.error) throw Error("Unavailable collection " + name)
	return input.rows
}
const write = function (state: State, app: Application, mutation: Mutation) {
	writeRecord(state.items, { path: [viewRevision(app)], write: { mutation, operation: crypto.randomUUID() } }, 5)
}

test("a second layout sees moved items, distinct identities and trip totals after reopening", () => {
	const state = empty()
	const log = createApplication(state, {
		title: "Reading log", program: { html: "", css: "", js: "d3.read('self')" },
		fields: [{ name: "pages", type: "number" }], records: [{ pages: 10 }],
	}, 1)
	const { job } = beginBuild(state, {
		op: "build", prompt: "Make a shopping app with separate lists for each trip.",
		model: "local", revision: "r", references: [],
	}, 1)
	const task = state.items.find((item) => item.id === job.id)
	if (task?.kind !== "task") throw Error("Missing conversation")
	const fields: Field[] = [
		{ name: "item", type: "string" }, { name: "price", type: "number" },
		{ name: "trip", type: "string", references: "trips" },
	]
	const program = { html: "", css: "", js: "d3.read('self'); d3.read('trips')" }
	finishBuild(state, task, job, {
		title: "Groceries", reply: "Add your first trip.", program, fields, records: [],
		collections: [{ name: "trips", fields: [{ name: "title", type: "string" }], records: [] }],
	}, 2)
	maintain(state, 2)
	const app = application(state, task.messages.at(-1)?.resource)
	const layout = createApplication(state, { title: "Trip totals", program, fields, records: [] }, 4, [], app.id)
	for (const title of ["Market", "Corner shop"])
		write(state, app, { op: "insert", name: "trips", values: { title } })
	const [market, shop] = rows(state, app, "trips")
	if (!market || !shop) throw Error("Missing trips")
	for (const values of [
		{ item: "Milk", price: 4, trip: market.id }, { item: "Milk", price: 3, trip: shop.id },
		{ item: "Bread", price: 2, trip: market.id },
	]) write(state, app, { op: "insert", name: "self", values })
	const [first, second] = rows(state, app, "self")
	if (!first || !second) throw Error("Missing items")
	write(state, app, { op: "update", name: "self", id: first.id, version: first.version, values: { trip: shop.id } })

	change(state, { op: "life", id: task.id, action: "delete", revision: "r" }, 5, true, "", "r")
	const saved = reopen(state)
	expect(saved.items.filter(isRoot).map((item) => item.id)).toEqual([log.id, app.id])
	const totals = application(saved, layout.id)
	const items = rows(saved, totals, "self")
	expect(items.filter((row) => row.values.item === "Milk").map((row) => row.id)).toEqual([first.id, second.id])
	expect(rows(saved, totals, "trips").map((trip) => {
		const entries = items.filter((row) => row.values.trip === trip.id)
		const cost = entries.reduce((n, row) => n + Number(row.values.price), 0)
		return [trip.values.title, entries.map((row) => row.values.item), cost]
	})).toEqual([["Market", ["Bread"], 2], ["Corner shop", ["Milk", "Milk"], 7]])
	write(saved, totals, { op: "update", name: "trips", id: shop.id, version: shop.version, values: { title: "Bakery" } })
	expect(rows(saved, app, "trips").find((row) => row.id === shop.id)?.values.title).toBe("Bakery")
	write(saved, log, { op: "insert", name: "self", values: { pages: 20 } })
	expect(rows(saved, log, "self").map((row) => row.values.pages)).toEqual([10, 20])
})

test("exercises require a real workout and cannot be orphaned, including through an external app", () => {
	const state = empty()
	const program = { html: "", css: "", js: "d3.read('self')" }
	const app = createApplication(state, {
		title: "Workouts", program, fields: [{ name: "day", type: "string" }], records: [{ day: "Monday" }],
		collections: [{ name: "exercises", fields: [
			{ name: "workout", type: "string", references: "self" }, { name: "movement", type: "string" },
		], records: [] }],
	}, 1)
	const [workout] = rows(state, app, "self")
	if (!workout || !app.data) throw Error("Missing workout")
	const exercise = function (id: string) {
		write(state, app, { op: "insert", name: "exercises", values: { workout: id, movement: "Squats" } })
	}
	exercise(workout.id)
	const [squats] = rows(state, app, "exercises")
	if (!squats) throw Error("Missing exercise")
	const external = createApplication(state, {
		title: "Calendar", program, fields: [{ name: "date", type: "string" }], records: [],
	}, 2, [{ name: "source1", id: app.data, access: "edit" }])
	expect(() => exercise(crypto.randomUUID())).toThrow("Invalid record")
	expect(() => exercise(squats.id)).toThrow("Invalid record")
	const remove = { op: "remove", id: workout.id, version: workout.version } as const
	expect(() => write(state, external, { ...remove, name: "source1" })).toThrow("Invalid record")
	expect(() => write(state, external, { ...remove, name: "exercises" })).toThrow("access denied")
	expect(rows(state, app, "self")).toEqual([workout])
	expect(rows(state, app, "exercises")).toEqual([squats])
	write(state, app, { op: "remove", name: "exercises", id: squats.id, version: squats.version })
	write(state, app, { ...remove, name: "self" })
	expect(rows(state, app, "self")).toEqual([])
})

test("independent copies and restored layouts keep links inside their own app", () => {
	const state = empty()
	const program = { html: "", css: "", js: "d3.read('self'); d3.read('projects')" }
	const fields: Field[] = [{ name: "project", type: "string", references: "projects" }]
	const app = createApplication(state, {
		title: "Tasks", program, fields, records: [],
		collections: [{ name: "projects", fields: [{ name: "name", type: "string" }], records: [{ name: "Garden" }] }],
	}, 1)
	const layout = createApplication(state, { title: "Board", program, fields, records: [] }, 2, [], app.id)
	const [project] = rows(state, app, "projects")
	if (!project) throw Error("Missing project")
	write(state, app, { op: "insert", name: "self", values: { project: project.id } })
	const backup = restoreSchema.parse({
		workspaceId: crypto.randomUUID(), checkpoint: crypto.randomUUID(), revision: "r", settings: false,
		items: state.items, detailed: state.detailed, presets: state.presets, policy: state.policy,
	})
	const copy = application(state, change(state, {
		op: "copy", id: app.id, version: 1, title: "Weekend", live: false,
	}, 6, true, "", "r").open)
	expect(rows(state, copy, "projects")[0]?.id).not.toBe(project.id)
	expect(rows(state, copy, "self")[0]?.id).not.toBe(rows(state, app, "self")[0]?.id)
	restoreOwner(state, backup)
	const restored = state.items.find((item) => item.kind === "application" && item.personalFor && item.id !== layout.id)
	if (restored?.kind !== "application") throw Error("Missing recovered layout")
	const owner = application(state, restored.personalFor)
	expect(new Set([app.data, copy.data, owner.data]).size).toBe(3)
	for (const view of [copy, restored]) {
		const [parent] = rows(state, view, "projects")
		if (!parent) throw Error("Missing copied project")
		expect(rows(state, view, "self").map((row) => row.values.project)).toEqual([parent.id])
		write(state, view, { op: "update", name: "projects", id: parent.id, version: parent.version, values: { name: view.title } })
	}
	expect(rows(state, owner, "projects")[0]?.values.name).toBe("Board")
	expect(rows(state, copy, "projects")[0]?.values.name).toBe("Weekend")
	expect(rows(state, layout, "projects")[0]?.values.name).toBe("Garden")
})
