import { expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { beginBuild, createApplication, finishBuild, manageApp } from "../src/app-domain"
import { stage } from "../src/app-evolution"
import { historyView } from "../src/app-history"
import { records, resourceSource } from "../src/bindings"
import { readInputs } from "../src/grants"
import { combineWorkspaces } from "../src/peer-join"
import { restoreOwner } from "../src/recovery"
import { resolveView, storedViews } from "../src/resource-views"
import { saveFiles } from "../src/attachments"
import { maintain } from "../src/domain"
import { applyData, capture, checksum, conflicts, reconcile, type Snapshot } from "../src/peer-state"
import { createPeers, type PeerWorkspace } from "../src/peers"
import { writeSource } from "../src/records"
import { initializeHome } from "../src/starter"
import { stateSchema, type State } from "../src/shared"
import { workspaces, type Store } from "../src/workspaces"

const open = function (store: Store, name: string, desktop: string, initial?: State) {
	let state = initial ?? store.state
	const commit = function <T>(fn: (draft: State) => T) {
		const draft = structuredClone(state)
		const result = fn(draft)
		maintain(draft, Date.now())
		store.save(draft)
		store.committed(() => { state = draft })
		return result
	}
	commit((draft) => initializeHome(draft, Date.now()))
	return { id: store.workspaceId, name, store, get state() { return state }, busy: false, commit, close: store.close }
}

// Real SQLite catalogues, independent stores and JSON round-trips. Test links
// are one-way so an intermediate peer is required to carry work between legs.
const network = function () {
	const root = mkdtempSync(join(tmpdir(), "d3-peers-"))
	const nodes = new Map<string, ReturnType<typeof createPeers>>()
	const close = new Set<() => void>()
	const start = function (name: string) {
		const directory = join(root, name)
		const registry = workspaces(directory, open)
		const { desktopId } = registry
		const links = new Set<string>()
		let interrupt = false
		let replay: (() => void) | undefined
		const engine = createPeers({
			...registry, root: directory, signal: new AbortController().signal,
			peers: async () => [...links].map((id) => ({ id, name: id })),
			async peerRequest(id, path, body) {
				const peer = nodes.get(id)
				if (!peer || !links.has(id) || path !== "/peer/sync") throw Error("Offline")
				const json = JSON.stringify(body)
				if (interrupt && json.includes('"op":"part"') && json.includes('"index":1,'))
					throw Error("Interrupted after first chunk")
				const send = () => peer.receive(desktopId, JSON.parse(json))
				const result = JSON.stringify(send())
				if (json.includes('"op":"exchange"')) replay = send
				if (interrupt && json.includes('"op":"copy"')) return JSON.parse(result.slice(0, -1))
				return JSON.parse(result)
			},
		})
		nodes.set(desktopId, engine)
		const stop = function () {
			nodes.delete(desktopId)
			close.delete(stop)
			engine.stop()
			registry.close()
		}
		close.add(stop)
		return {
			...registry, ...engine, stop, links, replay: () => replay?.(),
			interrupt(value: boolean) { interrupt = value },
			status: () => engine.settings({ op: "status" }),
		}
	}
	return {
		start, close() {
			for (const stop of close) stop()
			rmSync(root, { recursive: true, force: true })
		},
	}
}

const shopping = function (draft: State) {
	return createApplication(draft, {
		title: "Groceries", fields: [
			{ name: "label", type: "string" }, { name: "group", type: "string" }, { name: "done", type: "boolean" },
		],
		records: [{ label: "Milk", group: "Dairy", done: false }],
		program: { html: "", css: "", js: "d3.read('self')" },
	}, 1)
}

const groceries = function (workspace: PeerWorkspace) {
	return workspace.commit((draft) => {
		const list = shopping(draft)
		draft.home = { resourceId: list.id, viewId: list.id }
		draft.detailed = true
		draft.devices.push({
			id: crypto.randomUUID(), hash: "private", name: "Phone",
			state: "active", expires: 0, code: "",
		})
		return list.id
	})
}
const first = function (state: State, id: string) {
	const source = state.items.find((i) => i.id === id)
	const list = source?.kind === "data" ? source : resourceSource(state.items, id)
	const row = records(list)[0]
	if (!row) throw Error("Missing record")
	return { list, row }
}
const edit = function (workspace: PeerWorkspace, id: string, values: Record<string, string | boolean>) {
	workspace.commit((draft) => {
		const { list, row } = first(draft, id)
		writeSource(list, crypto.randomUUID(), {
			op: "update", name: "self", version: row.version, id: row.id, values,
		}, Date.now(), id)
	})
}

test("interrupted joins, offline hops, independent changes, conflicts, stale retries and deletions", async () => {
	const net = network()
	try {
		const a = net.start("a")
		let b = net.start("b")
		const c = net.start("c")
		const origin = a.current()
		expect(a.enrolled(origin.id)).toBe(false)
		expect(origin.store.readPeer()).toBeUndefined()
		const id = groceries(origin)
		const other = origin.commit((draft) => createApplication(draft, {
			title: "Journal", fields: [{ name: "entry", type: "string" }],
			records: [{ entry: "draft" }], program: { html: "", js: "void 0", css: "" },
		}, 2))
		const receipt = { operation: crypto.randomUUID(), digest: "intent", result: '{"saved":true}' }
		origin.store.save(origin.state, receipt)
		const checkpoint = origin.store.checkpoint
		const starter = b.current().id
		b.links.add(a.desktopId)
		b.interrupt(true)
		await b.tick()
		expect(b.index().map((w) => w.id)).toEqual([starter])
		b.interrupt(false)
		await b.tick()
		expect(b.index().map((w) => w.id)).toEqual([origin.id])
		expect(a.enrolled(origin.id)).toBe(true)
		expect(b.enrolled(origin.id)).toBe(true)
		expect(b.current().state.devices).toEqual([])
		expect(b.current().state.detailed).toBe(false)
		expect(b.current().state.home).toEqual(origin.state.home)
		b.current().commit((draft) => { draft.home = { resourceId: other.id, viewId: other.id } })
		a.add(crypto.randomUUID(), "Unselected")
		await b.tick()
		expect(b.list()).toHaveLength(1)
		b.links.clear()
		c.links.add(b.desktopId)
		await c.tick()
		expect(c.current().id).toBe(origin.id)
		expect(c.current().store.receipt(receipt.operation)).toEqual(receipt)
		expect(c.current().store.recognizes(checkpoint)).toBe(true)
		c.links.clear()
		edit(origin, id, { label: "Oat milk" })
		edit(c.current(), id, { done: true })
		b.links.add(a.desktopId)
		await b.tick()
		b.replay()
		b.stop()
		b = net.start("b")
		c.links.add(b.desktopId)
		await c.tick()
		expect(first(c.current().state, id).row.values).toEqual({ label: "Oat milk", group: "Dairy", done: true })
		expect((await c.status()).local[0]?.conflicts).toEqual([])
		c.links.clear()
		b.links.add(a.desktopId)
		await b.tick()
		expect(first(origin.state, id).row).toEqual(first(c.current().state, id).row)
		expect(origin.state.home?.viewId).toBe(id)
		expect(b.current().state.home?.viewId).toBe(other.id)
		edit(origin, id, { label: "Goat milk" })
		edit(b.current(), id, { label: "Soy milk" })
		await b.tick()
		const conflict = (await b.status()).local[0]?.conflicts[0]
		if (!conflict) throw Error("No conflict")
		expect(conflict.choices.join(" ")).toContain("Goat milk")
		const choice = conflict.choices.findIndex((text) => text.includes("Soy milk"))
		expect(choice).toBeGreaterThanOrEqual(0)
		await b.settings({ op: "resolve", id: origin.id, key: conflict.key, revision: conflict.revision, choice })
		await b.tick()
		expect(first(origin.state, id).row.values.label).toBe("Soy milk")
		expect((await a.status()).local[0]?.conflicts).toEqual([])
		origin.commit((draft) => {
			const source = resourceSource(draft.items, id)
			draft.items = draft.items.filter((i) => i.id !== id && i !== source)
		})
		b.replay()
		await b.tick()
		c.links.add(b.desktopId)
		await c.tick()
		expect(c.current().state.items.some((item) => item.id === id)).toBe(false)
	} finally { net.close() }
})

test("two independent copies require review and preserve colliding records, references and grants", async () => {
	const net = network()
	try {
		const a = net.start("a")
		const b = net.start("b")
		const id = groceries(a.current())
		const origin = a.current()
		origin.commit((draft) => {
			draft.invitations = [{
				id: crypto.randomUUID(), scope: "resource", target: id, access: "view",
				name: "Guest", codeHash: "private", conversations: false,
			}]
		})
		b.current().commit((draft) => Object.assign(draft, structuredClone(origin.state)))
		edit(b.current(), id, { label: "Eggs" })
		b.links.add(a.desktopId)
		await b.tick()
		const before = await b.status()
		const independent = before.local[0]
		const target = before.peers[0]?.workspaces[0]
		if (!independent || !target) throw Error("Missing review")
		expect(before.local).toHaveLength(1)
		expect(first(origin.state, id).row.values.label).toBe("Milk")
		await b.settings({
			op: "join", peer: a.desktopId, id: origin.id, revision: target.revision,
			merge: { id: independent.id, revision: independent.revision },
		})
		await b.tick()
		const invitations = origin.state.invitations ?? []
		expect(new Set(invitations.map((grant) => grant.id)).size).toBe(2)
		expect(invitations.map((grant) => first(origin.state, grant.target ?? "").row.values.label).sort())
			.toEqual(["Eggs", "Milk"])
		for (const item of origin.state.items) {
			if (item.kind !== "application" || !item.data) continue
			const data = origin.state.items.find((entry) => entry.id === item.data)
			if (data?.kind !== "data") throw Error("Broken reference")
			expect(records(data)).toHaveLength(1)
		}
		const synced = (await b.status()).local.find((w) => w.id === origin.id)
		if (!synced) throw Error("No copy")
		edit(b.find(origin.id), id, { group: "Cold" })
		await expect(b.settings({ op: "remove", id: origin.id, revision: synced.revision, detach: false }))
			.rejects.toThrow("changed")
		await b.tick()
		const saved = (await b.status()).local.find((w) => w.id === origin.id)
		if (!saved) throw Error("No copy")
		await b.settings({ op: "remove", id: origin.id, revision: saved.revision, detach: true })
		await b.tick()
		expect(b.list().some((w) => w.id === origin.id)).toBe(false)
		const detached = b.list().find((w) => w.id !== independent.id)
		expect(detached?.state.invitations).toEqual([])
		expect(detached?.state.items).toEqual(origin.state.items)
		expect(origin.state.invitations).toHaveLength(2)
	} finally { net.close() }
})

test("merging app record histories preserves independent fields and refuses to remove the last complete copy", async () => {
	const net = network()
	try {
		const a = net.start("a")
		const b = net.start("b")
		const origin = a.current()
		const app = origin.commit((draft) => createApplication(draft, {
			title: "Stock", fields: [{ name: "label", type: "string" }, { name: "done", type: "boolean" }],
			records: [{ label: "Milk", done: false }], program: { html: "", js: "void 0", css: "" },
		}, 1))
		if (!app.data) throw Error("Missing records")
		b.links.add(a.desktopId)
		await b.tick()
		a.links.add(b.desktopId)
		await a.tick()
		edit(origin, app.data, { label: "Tea" })
		edit(b.current(), app.data, { done: true })
		await b.tick()
		expect(first(origin.state, app.data).row.values).toEqual({ label: "Tea", done: true })
		expect((await b.status()).local[0]?.conflicts).toEqual([])
		edit(origin, app.data, { label: "Black" })
		edit(b.current(), app.data, { label: "Green" })
		await b.tick()
		const conflict = (await b.status()).local[0]?.conflicts[0]
		if (!conflict) throw Error("No conflict")
		const firstChoice = first(b.current().state, app.data).row
		edit(b.current(), app.data, { done: false })
		const updated = (await b.status()).local[0]?.conflicts[0]
		if (!updated) throw Error("Lost conflict")
		const choose = { op: "resolve", id: origin.id, key: conflict.key, choice: 1 }
		await expect(b.settings({ ...choose, revision: conflict.revision })).rejects.toThrow("Review it again")
		await b.settings({ ...choose, revision: updated.revision })
		await a.tick()
		const resolved = first(origin.state, app.data).row
		expect(resolved.values.label).not.toBe(firstChoice.values.label)
		expect(resolved.version).toBeGreaterThan(firstChoice.version)
		expect(resolved.values.done).toBe(false)
		await b.tick()
		const saved = (await b.status()).local[0]
		if (!saved) throw Error("Missing copy")
		const remove = { op: "remove", id: origin.id, revision: saved.revision, detach: false }
		await Promise.allSettled([a.settings(remove), b.settings(remove)])
		expect([...a.list(), ...b.list()].some((w) => w.id === origin.id)).toBe(true)
	} finally { net.close() }
})

test.each(["recovery", "join"])("%s preserves owned and connected fields pinned before a rename", (path) => {
	const source: State = { items: [], devices: [], shares: [], presets: [], detailed: false, policy: { archiveDays: 0 } }
	const fields = [{ name: "label", type: "string" as const }]
	const program = { html: "", css: "", js: "void 0" }
	const groceries = createApplication(source, { title: "List", fields, program, records: [{ label: "Milk" }] }, 1)
	const archive = createApplication(source, { title: "Archive", fields, program, records: [{ label: "Eggs" }] }, 1)
	if (!groceries.data || !archive.data) throw Error("Missing data")
	const overview = createApplication(source, {
		title: "Overview", fields, program, records: [{ label: "Today" }],
	}, 1, [
		{ id: groceries.data, name: "source1", access: "read" },
		{ id: archive.data, name: "source2", access: "read" },
	])
	const { job } = beginBuild(source, {
		op: "build", app: overview.id, model: "local", prompt: "Make this compact",
		references: overview.bindings, revision: "reviewed",
	}, 2)
	const task = source.items.find((item) => item.id === job.id)
	if (task?.kind !== "task") throw Error("Missing review")
	finishBuild(source, task, job, { title: overview.title, fields, program, reply: "Compact", records: [] }, 3)
	if (!task.proposal) throw Error("Missing revision")
	manageApp(source, { op: "review", task: task.id, proposal: task.proposal.id, apply: true, revision: "reviewed" }, 4)
	// The first explicit definition keeps the old data ID after evolution.
	// Unlike unversioned inputs, it must stay fixed through a copy.
	source.items = stage(source.items, {
		id: crypto.randomUUID(), app: archive.id, version: 1, bindingCount: 0,
		fields: [{ name: "product", type: "string" }], program,
		plan: { title: archive.title, at: 1, stamp: "reviewed",
			change: { mode: "revise", mappings: [{ from: "label", to: "product" }] } },
	}, 5).items
	const target = structuredClone(source)
	if (path === "join") combineWorkspaces(target, source)
	else restoreOwner(target, {
		...source, workspaceId: crypto.randomUUID(), checkpoint: crypto.randomUUID(), settings: false, revision: "reviewed",
	})
	const copy = target.items.find((item) => item.kind === "application" && item.title === overview.title && item.id !== overview.id)
	if (copy?.kind !== "application") throw Error("Missing copied layout")
	expect(copy.data).not.toBe(overview.data)
	expect(copy.bindings[0]?.id).not.toBe(groceries.data)
	expect(copy.bindings[1]?.id).not.toBe(archive.data)
	expect(historyView(target.items, copy, 1).works).toBeTrue()
	const inputs = readInputs(target.items, [{ id: copy.id, version: 2 }])
	expect(inputs.map((input) => input.rows[0]?.values)).toEqual([{ label: "Today" }, { label: "Milk" }, { label: "Eggs" }])
})

test.each(["recovery", "join"])("%s keeps embedded files inside their copy and missing views unavailable", (path) => {
	const source: State = { items: [], devices: [], shares: [], presets: [], detailed: false, policy: { archiveDays: 0 } }
	const [saved] = saveFiles(source, [{ name: "Map.txt", url: "data:text/plain;base64,TWFw" }], 1)
	if (!saved) throw Error("Missing shared file")
	const target = structuredClone(source)
	const [unavailable] = saveFiles(target, [{ name: "Private.txt", url: "data:text/plain;base64,Tm8=" }], 1)
	if (!unavailable) throw Error("Missing private file")
	createApplication(source, {
		title: "Placements", program: { html: "", css: "", js: "void 0" },
		fields: [{ name: "resourceId", type: "string" }, { name: "viewId", type: "string" }],
		records: [saved.app, unavailable.app].map(id => ({ resourceId: id, viewId: id })),
	}, 2)
	const linked = createApplication(source, {
		title: "Links", program: { html: "", css: "", js: "void 0" },
		fields: [
			{ name: "resourceId", type: "string", references: "nodes" },
			{ name: "viewId", type: "string", references: "nodes" },
		],
		records: [{ resourceId: "@1", viewId: "@1" }],
		collections: [{ name: "nodes", fields: [{ name: "name", type: "string" }], records: [{ name: "A" }] }],
	}, 2)
	const linkedData = resourceSource(source.items, linked.id)
	// Force an identity collision with a record, independently of app IDs.
	const node = records(linkedData).find(row => row.collection === "nodes")
	if (!node) throw Error("Missing related entry")
	target.items.push({ ...linked, id: node.id, data: undefined, title: "Unrelated" })
	source.items.push({
		kind: "task", title: "Files", id: crypto.randomUUID(), status: "finished", activity: [], updated: 2,
		life: { pinned: false }, messages: [{ role: "you", text: "Map", attachments: [saved.data] }],
	})
	if (path === "join") combineWorkspaces(target, source)
	else restoreOwner(target, {
		...source, workspaceId: crypto.randomUUID(), checkpoint: crypto.randomUUID(), settings: false, revision: "reviewed",
	})
	const placements = target.items.find(item => item.kind === "application" && item.title === "Placements")
	const task = target.items.find(item => item.kind === "task")
	const links = target.items.find(item => item.kind === "application" && item.title === "Links")
	if (!links) throw Error("Missing linked app")
	const data = resourceSource(target.items, links.id)
	expect(storedViews(data)).toEqual([])
	expect(records(data)[0]?.values).toEqual({ resourceId: node.id, viewId: node.id })
	expect(stateSchema.safeParse(target).success).toBeTrue()
	if (!placements || task?.kind !== "task") throw Error("Missing copied graph")
	const [copied, missing] = storedViews(resourceSource(target.items, placements.id))
	if (!copied || !missing) throw Error("Missing saved selections")
	const file = resolveView(target.items, copied)
	if (!file?.data) throw Error("Missing copied file")
	expect(file.title).toBe("Map.txt")
	expect(file.id).not.toBe(saved.app)
	expect(file.data).not.toBe(saved.data)
	expect(task.messages[0]?.attachments).toEqual([file.data])
	expect(resolveView(target.items, missing)).toBeUndefined()
})

test("an interrupted attachment transfer never publishes a partial copy and resumes on reconnect", async () => {
	const net = network()
	try {
		const a = net.start("a")
		const b = net.start("b")
		groceries(a.current())
		b.links.add(a.desktopId)
		await b.tick()
		const file = { name: "scan.bin", url: "data:application/octet-stream;base64," + "AAAA".repeat(400_000) }
		const [saved] = b.current().commit((draft) => saveFiles(draft, [file], 1))
		if (!saved) throw Error("Missing attachment")
		b.interrupt(true)
		await b.tick()
		expect(a.current().state.items.some((item) => item.id === saved.app)).toBe(false)
		b.interrupt(false)
		await b.tick()
		a.stop()
		const restored = net.start("a").current()
		const data = resourceSource(restored.state.items, saved.app)
		expect(records(data)[0]?.file).toEqual(file)
	} finally { net.close() }
})

// Use the real local transformation with a fixed model proposal.
const reviseGroceries = function (workspace: PeerWorkspace, id: string, name: string) {
	workspace.commit((draft) => {
		const app = draft.items.find((item) => item.id === id)
		if (app?.kind !== "application") throw Error("Missing app")
		draft.items = stage(draft.items, {
			id: crypto.randomUUID(), app: id, version: app.history.length, bindingCount: app.bindings.length,
			fields: [{ name: "label", type: "string" }, { name: "checked", type: "boolean" },
				{ name, type: "string", optional: true }],
			program: { html: "", css: "", js: "void row.values." + name },
			plan: { title: app.title, at: 1, stamp: "reviewed", change: {
				mode: "revise", mappings: [{ from: "done", to: "checked" }],
			} },
		}, 2).items
	})
}

test("a field revision and an old-layout edit travel through a third desktop as one usable app", async () => {
	const net = network()
	try {
		const a = net.start("a")
		let b = net.start("b")
		const c = net.start("c")
		const origin = a.current()
		const app = origin.commit((draft) => createApplication(draft, {
			title: "Groceries", fields: [{ name: "label", type: "string" }, { name: "done", type: "boolean" }],
			records: [{ label: "Milk", done: false }], program: { html: "", js: "void row.values.done", css: "" },
		}, 1))
		if (!app.data) throw Error("Missing app data")
		b.links.add(a.desktopId)
		await b.tick()
		c.links.add(b.desktopId)
		await c.tick()
		reviseGroceries(origin, app.id, "aisle")
		edit(c.current(), app.data, { done: true })
		await b.tick()
		await c.tick()
		c.replay()
		b.stop()
		b = net.start("b")
		b.links.add(a.desktopId)
		await b.tick()
		for (const host of [a, b, c]) {
			const state = host.current().state
			const { row, list } = first(state, app.data)
			if (list.kind !== "data") throw Error("Lost app data")
			const root = state.items.find((item) => item.id === app.id)
			if (root?.kind !== "application") throw Error("Lost app")
			expect(root.schemas?.at(-1)?.definition).toBe(list.definitions?.at(-1)?.id)
			expect(root.history.at(-1)?.js).toContain("aisle")
			expect(list.fields.map((field) => field.name)).toContain("aisle")
			expect(row.values).toEqual({ label: "Milk", checked: true })
			expect((await host.status()).local[0]?.conflicts).toEqual([])
		}
	} finally { net.close() }
})

test("conflicting app revisions keep code and fields together across recovery, restart and stale retries", async () => {
	const net = network()
	try {
		const a = net.start("a")
		let b = net.start("b")
		const origin = a.current()
		const app = origin.commit((draft) => createApplication(draft, {
			title: "Groceries", fields: [{ name: "label", type: "string" }, { name: "done", type: "boolean" }],
			records: [{ label: "Milk", done: false }], program: { html: "", js: "void row.values.done", css: "" },
		}, 1))
		if (!app.data) throw Error("Missing app data")
		const unrelated = groceries(origin)
		b.links.add(a.desktopId)
		await b.tick()
		reviseGroceries(origin, app.id, "aisle")
		reviseGroceries(b.current(), app.id, "store")
		for (const host of [a, b]) host.current().commit((draft) => {
			const item = draft.items.find((entry) => entry.id === app.id)
			if (item?.kind !== "application") throw Error("Missing revised app")
			draft.shares.push({
				id: crypto.randomUUID(), mode: "application", item: app.id, permissions: [], codeHash: "private",
				version: 2, views: [{ id: app.id, version: 2 }], expires: 1e13, recipient: item.history.at(-1)?.js,
			})
		})
		edit(b.current(), unrelated, { done: true })
		await b.tick()
		expect(first(origin.state, unrelated).row.values.done).toBe(true)
		const active = origin.state.items.find((item) => item.id === app.id)
		if (active?.kind !== "application") throw Error("Missing revised app")
		expect(origin.state.shares.map((share) => share.recipient)).toEqual([active.history.at(-1)?.js])
		const pending = (await b.status()).local[0]?.conflicts
		expect(pending).toHaveLength(1)
		const change = pending?.[0]
		if (!change) throw Error("Missing revision choice")
		const choice = change.choices.findIndex((value) => value.includes("aisle"))
		expect(choice).toBeGreaterThanOrEqual(0)
		const review = { id: origin.id, key: change.key, revision: change.revision }
		await b.settings({ op: "recover", ...review, choice: 1 - choice })
		await b.settings({ op: "resolve", ...review, choice })
		await b.tick()
		b.stop()
		b = net.start("b")
		b.links.add(a.desktopId)
		await b.tick()
		const restored = b.current().state.items.find((item) => item.title === "Groceries (recovered)")
		if (restored?.kind !== "application" || !restored.data) throw Error("Lost independent copy")
		expect(restored.history.at(-1)?.js).toContain("store")
		const root = b.current().state.items.find((item) => item.id === app.id)
		if (root?.kind !== "application") throw Error("Lost app")
		expect(root.history.at(-1)?.js).toContain("aisle")
		edit(b.current(), app.data, { aisle: "Dairy" })
		await b.tick()
		const id = app.data
		origin.commit((draft) => {
			const { list, row } = first(draft, id)
			writeSource(list, crypto.randomUUID(), {
				op: "remove", name: "self", id: row.id, version: row.version,
			}, 20, id)
		})
		b.replay()
		await b.tick()
		const data = b.current().state.items.find((item) => item.id === id)
		if (data?.kind !== "data") throw Error("Missing data")
		expect(records(data)).toEqual([])
		expect(first(b.current().state, restored.data).row.values.label).toBe("Milk")
		expect((await b.status()).local[0]?.conflicts).toEqual([])
	} finally { net.close() }
})

const branchFixture = function () {
	const a = crypto.randomUUID()
	const b = crypto.randomUUID()
	const c = crypto.randomUUID()
	const state: State = { items: [], shares: [], devices: [], detailed: false, presets: [], policy: { archiveDays: 0 } }
	const list = shopping(state)
	const start = capture(state, {}, a)
	const read = function (snapshot: Snapshot) {
		const draft = structuredClone(state)
		applyData(draft, snapshot.data)
		return draft
	}
	const update = function (snapshot: Snapshot, desktop: string, values: Record<string, string | boolean> | "remove") {
		const draft = read(snapshot)
		const { list: source, row } = first(draft, list.id)
		const target = { name: "self", id: row.id, version: row.version }
		writeSource(source, crypto.randomUUID(), values === "remove" ?
			{ ...target, op: "remove" } : { ...target, op: "update", values }, 2, list.id)
		return capture(draft, snapshot.ledger, desktop)
	}
	return { a, b, c, id: list.id, start, read, update }
}

test("a later field restoration or deletion survives relaying an independently merged history", () => {
	const { a, b, c, id, start, read, update } = branchFixture()
	const tea = update(start, a, { label: "Tea" })
	const milk = update(tea, c, { label: "Milk" })
	const checked = update(start, b, { done: true })
	const relay = reconcile(tea, checked)
	const merged = reconcile(relay, milk)
	expect(first(read(merged), id).row.values).toEqual({ label: "Milk", group: "Dairy", done: true })
	expect(conflicts(merged)).toEqual([])
	expect(checksum(reconcile(merged, relay).ledger)).toEqual(checksum(merged.ledger))
	const otherPath = reconcile(milk, checked)
	const converged = reconcile(merged, otherPath)
	expect(checksum(reconcile(otherPath, merged).ledger)).toEqual(checksum(converged.ledger))
	expect(checksum(reconcile(converged, merged).ledger)).toEqual(checksum(converged.ledger))
	expect(conflicts(converged)).toEqual([])

	const more = read(start)
	const source = first(more, id).list
	writeSource(source, crypto.randomUUID(), {
		op: "insert", name: "self", values: { label: "Toast", group: "Bakery", done: false },
	}, 3, id)
	const inserted = capture(more, start.ledger, b)
	const removed = update(tea, c, "remove")
	const result = reconcile(reconcile(tea, inserted), removed)
	expect(records(first(read(result), id).list).map((row) => row.values.label)).toEqual(["Toast"])
	expect(conflicts(result)).toEqual([])
})

test("deletion racing two owner edits keeps both choices across relay orders and duplicate delivery", () => {
	const { a, b, c, start, read, update } = branchFixture()
	const emptied = read(start)
	emptied.items = []
	const deleted = capture(emptied, start.ledger, a)
	const left = update(start, b, { label: "Tea" })
	const right = update(start, c, { label: "Coffee" })
	const firstPath = reconcile(reconcile(deleted, left), right)
	const secondPath = reconcile(reconcile(right, left), deleted)
	const together = reconcile(firstPath, secondPath)
	for (const result of [firstPath, secondPath, together, reconcile(together, left), reconcile(together, right)]) {
		const options = conflicts(result)[0]?.choices ?? []
		expect(options).toHaveLength(3)
		expect(options[0]).toBe("Deleted")
		expect(options.join(" ")).toContain("Tea")
		expect(options.join(" ")).toContain("Coffee")
	}
	expect(checksum(reconcile(together, firstPath).ledger)).toEqual(checksum(together.ledger))
	expect(checksum(reconcile(secondPath, firstPath).ledger)).toEqual(checksum(together.ledger))
	const edits = reconcile(left, right)
	const removed = update(start, a, "remove")
	for (const result of [reconcile(reconcile(removed, left), right), reconcile(edits, removed)]) {
		const options = conflicts(result)[0]?.choices ?? []
		expect(options).toHaveLength(3)
		expect(options.join(" ")).toContain("Tea")
		expect(options.join(" ")).toContain("Coffee")
	}
	const localDelete = capture(emptied, edits.ledger, a)
	expect(conflicts(localDelete)[0]?.choices).toHaveLength(2)
})

test("a revoked invitation or received copy cannot be restored from a peer conflict", () => {
	const { a, b, c, start, read, id } = branchFixture()
	const active = read(start)
	const grant = {
		id: crypto.randomUUID(), name: "Guest", access: "edit", scope: "resource", target: id,
		codeHash: "private", conversations: false,
	} as const
	active.invitations = [grant]
	const copy = crypto.randomUUID()
	active.items.push({
		kind: "data", id: copy, title: "Received", updated: 1, life: { pinned: false },
		fields: [{ name: "label", type: "string" }], history: [{ rows: [] }], receipts: [],
		replica: { access: "edit", clock: 1, expires: 1e13, online: true, versions: [], pending: [] },
	})
	const initial = capture(active, start.ledger, a)
	const modify = function (desktop: string) {
		const next = read(initial)
		next.invitations = [{ ...grant, claimedBy: desktop }]
		const data = next.items.find((item) => item.id === copy)
		if (data?.kind !== "data") throw Error("Missing received grant")
		data.title = desktop
		return capture(next, initial.ledger, desktop)
	}
	const competing = reconcile(modify(b), modify(c))
	expect(conflicts(competing)).toHaveLength(2)
	const revoked = read(start)
	revoked.invitations = [{ ...grant, revoked: true }]
	const ended = capture(revoked, initial.ledger, a)
	for (const next of [reconcile(ended, competing), capture(revoked, competing.ledger, a)]) {
		expect(conflicts(next)).toEqual([])
		expect(read(next).items.some((item) => item.id === copy)).toBe(false)
		expect(read(next).invitations).toEqual(revoked.invitations)
	}
})

test("independently confirmed retries converge without trusting a stale row version or mismatched intent", () => {
	const net = network()
	try {
		const a = net.start("a").current().store
		const b = net.start("b").current().store
		const operation = crypto.randomUUID()
		const id = crypto.randomUUID()
		const receipt = function (version: number, upstream: boolean) {
			return { operation, digest: "same edit", result: JSON.stringify({ row: { id, version, changed: true }, upstream }) }
		}
		const one = { checkpoints: [], receipts: [receipt(2, false)] }
		const two = { checkpoints: [], receipts: [receipt(4, true)] }
		a.mergeHistory(one)
		b.mergeHistory(two)
		a.mergeHistory(two)
		b.mergeHistory(one)
		const agreed = a.receipt(operation)
		expect(agreed).toEqual(b.receipt(operation))
		expect(agreed?.result).toBe(JSON.stringify({ upstream: true }))
		a.mergeHistory(one)
		b.mergeHistory(two)
		expect(a.receipt(operation)).toEqual(agreed)
		expect(b.receipt(operation)).toEqual(agreed)
		const checkpoint = crypto.randomUUID()
		expect(() => a.mergeHistory({
			checkpoints: [checkpoint], receipts: [{ ...receipt(2, false), digest: "different edit" }],
		})).toThrow("Different changes")
		expect(a.recognizes(checkpoint)).toBe(false)
		expect(a.receipt(operation)).toEqual(agreed)
	} finally { net.close() }
})
