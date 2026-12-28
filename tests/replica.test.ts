import { expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { AppRow, Mutation, Values } from "../src/applications"
import { stage } from "../src/app-evolution"
import { records } from "../src/bindings"
import { change, maintain } from "../src/domain"
import { readInputs } from "../src/grants"
import { serveInvitations, visit } from "../src/guest-host"
import { applyData, capture, reconcile } from "../src/peer-state"
import { resolveEmbedded, viewRevision } from "../src/resource-views"
import { RecordConflict, writeRecord } from "../src/records"
import {
	acknowledge,
	addReplica,
	findReplica,
	nextDelivery,
	refreshReplica,
	removeReplica,
	resolveSync,
} from "../src/replica"
import { serveResource } from "../src/resource-host"
import { exchangeResult, type Delivery } from "../src/resource-protocol"
import type { State } from "../src/shared"
import { storage } from "../src/storage"

const restart = function (state: State) {
	const dir = mkdtempSync(join(tmpdir(), "d3-sync-"))
	try {
		const db = storage(dir)
		try {
			db.save(state)
		} finally {
			db.close()
		}
		const reopened = storage(dir)
		reopened.close()
		return reopened.state
	} finally {
		rmSync(dir, { recursive: true, force: true })
	}
}

const empty = function (): State {
	return { items: [], shares: [], devices: [], presets: [], detailed: false, policy: { archiveDays: 0 } }
}
const task = { label: "Bread", due: "Monday", done: false }
const insert = function (label: string): Mutation {
	return { name: "self", op: "insert", values: { ...task, label } }
}
const edit = function ({ id, version }: AppRow, values: Values): Mutation {
	return { name: "self", op: "update", id, version, values }
}
const remove = function ({ id, version }: AppRow): Mutation {
	return { name: "self", op: "remove", id, version }
}

const workspaces = function () {
	let owner = empty()
	let recipient = empty()
	const id = crypto.randomUUID()
	const data = crypto.randomUUID()
	const base = { title: "Tasks", life: { pinned: false }, updated: 1 }
	owner.items.push(
		{
			...base,
			id,
			data,
			kind: "application",
			bindings: [],
			disconnected: [],
			history: [{ html: "", css: "", js: "d3.read('self')" }],
		},
		{
			...base,
			id: data,
			kind: "data",
			receipts: [],
			history: [{ rows: [{ id: crypto.randomUUID(), version: 1, values: task }] }],
			fields: [
				{ name: "label", type: "string" },
				{ name: "due", type: "string" },
				{ name: "done", type: "boolean" },
			],
		},
	)
	const origin = "https://owner.example"
	const { code } = change(
		owner,
		{
			op: "share",
			mode: "resource",
			id,
			version: 1,
			access: "edit",
			recipient: "Bob",
			selected: [],
			hours: 168,
			revision: "r",
		},
		2,
		true,
		origin,
		"r",
	)
	const share = owner.shares[0]
	if (!share || !code) throw Error("Missing resource invitation")
	const credentials = { id: share.id, code }
	const request = function (write?: Delivery) {
		const { id, code } = recipient.connections?.[0] ?? credentials
		return exchangeResult.parse(serveResource(owner, { id, code, write }, 3, (fn) => fn(owner)))
	}
	const snapshot = function () {
		const result = request()
		if (result.status !== "active") throw Error("Expected an active invitation")
		return result
	}
	const { open } = addReplica(recipient, { ...credentials, origin }, snapshot(), 3)
	const local = function () {
		const connection = recipient.connections?.[0]
		if (!connection) throw Error("Missing replica")
		return findReplica(recipient, connection.data)
	}
	const save = function (state: State, app: string, mutation: Mutation) {
		const write = { operation: crypto.randomUUID(), mutation }
		writeRecord(state.items, { path: [{ id: app, version: 1 }], write }, 4)
	}
	const row = function (label = task.label) {
		const row = records(local().data).find((r) => r.values.label === label)
		if (!row) throw Error("Missing record")
		return row
	}
	const deliver = function (loseReply = false) {
		const write = nextDelivery(local().replica)
		if (!write) throw Error("No edit ready for synchronization")
		const result = request(write)
		if (result.status !== "saved" && result.status !== "conflict") throw Error("Expected a write result")
		if (!loseReply) acknowledge(recipient, local().data.id, write, result)
		return result
	}
	const resolve = function (apply: boolean) {
		const conflict = local().replica.conflict
		if (!conflict) throw Error("Expected a conflict")
		resolveSync(recipient, {
			op: "resolveSync",
			id: open,
			operation: conflict.operation,
			version: conflict.latest?.version,
			apply,
		})
	}
	const refresh = function () {
		refreshReplica(recipient, local().data.id, snapshot(), 5)
	}
	const converged = function () {
		expect(local().replica.pending).toHaveLength(0)
		refresh()
		const content = ({ id, values }: AppRow) => ({ id, values })
		const rows = records(local().data).map(content)
		expect(rows).toEqual(snapshot().rows.map(content))
		return rows.map((r) => r.values)
	}
	return {
		row,
		deliver,
		resolve,
		refresh,
		converged,
		credentials,
		request,
		local,
		states: () => ({ owner, recipient }),
		alice: (mutation: Mutation) => save(owner, id, mutation),
		bob: (mutation: Mutation) => save(recipient, open, mutation),
		restartBoth() {
			owner = restart(owner)
			recipient = restart(recipient)
		},
	}
}

test("lost insert confirmation survives both restarts and remaps dependent updates and deletes", () => {
	const { alice, bob, row, deliver, restartBoth, converged } = workspaces()
	bob(insert("Milk"))
	bob(edit(row("Milk"), { due: "Tuesday" }))
	bob(edit(row("Milk"), { done: true }))
	bob(insert("Temporary"))
	bob(remove(row("Temporary")))
	alice(insert("Eggs"))
	const lost = deliver(true)
	expect(lost.status).toBe("saved")
	restartBoth()
	expect(deliver()).toEqual(lost)
	for (let i = 0; i < 4; i++) expect(deliver().status).toBe("saved")
	expect(converged()).toEqual([
		task,
		{ ...task, label: "Eggs" },
		{ label: "Milk", due: "Tuesday", done: true },
	])
})

test("a retry acknowledged by two desktops unblocks the queue without approving a stale delete", () => {
	const { states, alice, bob, row, deliver, restartBoth, resolve, converged } = workspaces()
	const { owner } = states()
	const desktop = crypto.randomUUID()
	const base = capture(owner, {}, desktop)
	const other = structuredClone(owner)
	const original = row()
	bob(edit(original, { done: true }))
	bob(remove(row()))
	expect(deliver(true)).toMatchObject({ status: "saved", row: { version: 2 } })
	const first = capture(owner, base.ledger, desktop)
	// The same offline operation reaches a second, independently changed owner.
	Object.assign(owner, other)
	alice(edit(original, { label: "Toast" }))
	expect(deliver(true)).toMatchObject({ status: "saved", row: { version: 3 } })
	const second = capture(owner, base.ledger, crypto.randomUUID())
	applyData(owner, reconcile(first, second).data)
	restartBoth()
	expect(deliver()).toMatchObject({ status: "saved", row: { id: original.id, version: 2, changed: false } })
	expect(deliver()).toMatchObject({ status: "conflict", latest: { values: { label: "Toast", done: true } } })
	resolve(false)
	expect(converged()).toEqual([{ ...task, label: "Toast", done: true }])
})

test("a weekly revision maps guest and imported edits, asks where to put new rows and remembers the decision", () => {
	const { states, bob, row, refresh, deliver, local, restartBoth, converged, resolve } = workspaces()
	const { owner } = states()
	const app = owner.items.find((item) => item.kind === "application")
	if (!app?.data || !owner.shares[0]) throw Error("Missing shopping list")
	owner.shares[0].expires = Date.now() + 60_000
	const commit = function <T>(change: (draft: State) => T) { return change(owner) }
	const invite = serveInvitations(owner, {
		op: "issue", scope: "view", target: app.id, name: "Guest", access: "edit", conversations: false,
	}, commit).issued
	if (!invite) throw Error("Missing guest invitation")
	const key = "view:" + app.id
	const guest = { device: crypto.randomUUID(), invite: invite.id, reads: [{ key }] }
	const cached = visit(owner, { ...guest, code: invite.code }, commit).contents[0]?.inputs[0]
	if (!cached) throw Error("Missing offline guest records")
	const original = row()
	const write = {
		key, source: cached.source, definition: cached.definition, version: 1, operation: crypto.randomUUID(),
		mutation: edit(original, { label: "Rye" }),
	}
	bob(insert("Milk"))
	bob(insert("Eggs"))
	bob(edit(row("Eggs"), { done: true }))
	bob(edit(original, { done: true }))
	bob(edit(original, { label: "Toast" }))
	const change = stage(owner.items, {
		id: crypto.randomUUID(), app: app.id, version: 1, bindingCount: 0,
		program: { html: "", css: "", js: "d3.read('weeks')" },
		fields: [
			{ name: "item", type: "string" }, { name: "due", type: "string" },
			{ name: "done", type: "boolean" }, { name: "week", type: "string", references: "weeks" },
		],
		plan: {
			title: app.title, at: 1, stamp: "fixture",
			change: { mode: "revise", mappings: [{ from: "label", to: "item" }, { to: "week", parentIndex: 0 }] },
			collections: [{ name: "weeks", fields: [{ name: "name", type: "string" }],
				records: [{ name: "This week" }, { name: "Next week" }] }],
		},
	}, 4)
	owner.items = change.items
	const guestResult = visit(owner, { ...guest, write }, commit)
	expect(guestResult.contents[0]?.inputs[0]?.rows[0]?.values).toMatchObject({ item: "Rye" })
	expect(visit(owner, { ...guest, write }, commit).receipt).toEqual(guestResult.receipt)
	// An older client could have mistaken its optimistic v2 for the real v2
	// that first appeared after the owner changed the app.
	expect(() => visit(owner, { ...guest, write: {
		...write, operation: crypto.randomUUID(), mutation: edit({ ...original, version: 2 }, { label: "Stale" }),
	} }, commit)).toThrow("no confirmed version")
	const addition = { ...write, operation: crypto.randomUUID(), mutation: insert("Tea") }
	const choice = visit(owner, { ...guest, write: addition }, commit).placement
	expect(choice?.destinations.map((d) => d.label)).toEqual(["1. This week", "2. Next week"])
	const placed = { ...addition, destination: choice?.destinations[0]?.id }
	expect(visit(owner, { ...guest, write: placed }, commit).receipt?.operation).toBe(placed.operation)
	refresh()
	const conflict = deliver()
	if (conflict.status !== "conflict") throw Error("Expected a destination choice")
	const destination = conflict.destinations?.[1]?.id
	if (!destination) throw Error("Missing next week")
	// A second placement and an edit to that pending row must not block an
	// unrelated checkmark, even if both desktops restart before it is sent.
	expect(deliver().status).toBe("conflict")
	restartBoth()
	expect(deliver().status).toBe("saved")
	const updated = states().owner.items.find((item) => item.kind === "data")
	if (!updated) throw Error("Missing owner records after restart")
	expect(records(updated).find((record) => record.id === original.id)?.values.done).toBe(true)
	restartBoth()
	const operation = local().replica.conflict?.operation
	if (!operation) throw Error("Missing pending decision")
	resolveSync(states().recipient, { op: "resolveSync", id: local().app.id, apply: true, operation, destination })
	const saved = deliver(true)
	expect(saved.status).toBe("saved")
	restartBoth()
	expect(deliver()).toEqual(saved)
	expect(deliver()).toMatchObject({ status: "conflict", destinations: conflict.destinations })
	const eggs = local().replica.conflict?.operation
	if (!eggs) throw Error("Missing second decision")
	resolveSync(states().recipient, { op: "resolveSync", id: local().app.id, apply: true, operation: eggs, destination })
	expect(deliver().status).toBe("saved")
	expect(deliver().status).toBe("saved")
	expect(deliver()).toMatchObject({
		status: "conflict", fields: ["label"], latest: { values: { label: "Rye" } },
	})
	resolve(false)
	const final = converged()
	expect(final.filter((r) => r.item === "Milk")).toEqual([{ item: "Milk", week: destination, done: false, due: "Monday" }])
	expect(final.find((r) => r.item === "Rye")?.done).toBe(true)
	expect(final.find((r) => r.item === "Tea")?.week).toBe(placed.destination)
	expect(final.find((r) => r.item === "Eggs")).toMatchObject({ done: true, week: destination })
	expect(readInputs(states().recipient.items, [viewRevision(local().app)]).map((i) => i.rows.length)).toEqual([4, 2])
})

test("a draft spanning an owner refresh merges only when its selected fields are unchanged", () => {
	const { alice, bob, row, deliver, refresh, converged } = workspaces()
	const original = row()
	alice(edit(original, { due: "Tuesday" }))
	refresh()
	expect(() => bob(edit(original, { due: "Friday" }))).toThrow(RecordConflict)
	bob(edit(original, { done: true }))
	expect(deliver().status).toBe("saved")
	expect(converged()).toEqual([{ ...task, due: "Tuesday", done: true }])
})

test("both conflict choices preserve independent fields and recheck the displayed due date", () => {
	for (const apply of [false, true]) {
		const { alice, bob, row, deliver, resolve, converged } = workspaces()
		const original = row()
		bob(edit(original, { due: "Tuesday", done: true }))
		alice(edit(original, { due: "Wednesday", label: "Rolls" }))
		const conflict = deliver()
		expect(conflict).toMatchObject({ status: "conflict", fields: ["due"] })
		if (apply) {
			if (conflict.status !== "conflict" || !conflict.latest) throw Error("Missing competing record")
			alice(edit(conflict.latest, { due: "Thursday" }))
			resolve(true)
			expect(deliver()).toMatchObject({ status: "conflict", latest: { values: { due: "Thursday" } } })
		}
		resolve(apply)
		expect(deliver().status).toBe("saved")
		expect(converged()).toEqual([{ label: "Rolls", due: apply ? "Tuesday" : "Wednesday", done: true }])
	}
})

test("a no-op conflict resolution cannot authorize a queued delete over the owner's new due date", () => {
	const { alice, bob, row, deliver, resolve, converged } = workspaces()
	const original = row()
	bob(edit(original, { done: true }))
	bob(remove(row()))
	alice(edit(original, { done: true, due: "Tuesday" }))
	expect(deliver().status).toBe("conflict")
	resolve(true)
	expect(deliver().status).toBe("saved")
	expect(deliver().status).toBe("conflict")
	resolve(false)
	expect(converged()).toEqual([{ ...task, done: true, due: "Tuesday" }])
})

test("keeping a remotely changed row after local deletion invalidates stale drafts across restart", () => {
	const { alice, bob, row, deliver, resolve, restartBoth, converged } = workspaces()
	const original = row()
	bob(edit(original, { due: "Tuesday" }))
	const stale = edit(row(), { due: "Friday" })
	bob(remove(row()))
	alice(edit(original, { due: "Wednesday" }))
	restartBoth()
	for (let i = 0; i < 2; i++) {
		expect(deliver().status).toBe("conflict")
		resolve(false)
	}
	expect(converged()).toEqual([{ ...task, due: "Wednesday" }])
	expect(() => bob(stale)).toThrow(RecordConflict)
})

test("downgrade blocks offline delivery, keeps a readable copy and protects pending work from retention", () => {
	const { row, bob, refresh, credentials, request, local, states } = workspaces()
	const { owner, recipient } = states()
	bob(edit(row(), { due: "Tuesday" }))
	const write = nextDelivery(local().replica)
	if (!write) throw Error("Missing offline edit")
	change(owner, { op: "downgrade", id: credentials.id }, 6, true, "", "r")
	expect(request(write)).toMatchObject({ status: "active", access: "read", rows: [{ values: task }] })
	refresh()
	expect(nextDelivery(local().replica)).toBeUndefined()
	expect(() => bob(edit(row(), { done: true }))).toThrow("denied")
	recipient.policy = { archiveDays: 0, deleteDays: 1 }
	change(recipient, { op: "life", action: "settle", id: local().app.id }, 7, true, "", "r")
	maintain(recipient, 2 * 86_400_000)
	expect(local().replica.pending).toHaveLength(1)
	expect(row().values).toEqual(task)
})

test("a received embed uses only active grants for the exact origin and view, falling back after expiry", () => {
	const { credentials, states } = workspaces()
	const { owner } = states()
	const state = empty()
	const snapshot = serveResource(owner, credentials, 3, (fn) => fn(owner), true)
	if (snapshot.status !== "active" || !snapshot.resourceId || !snapshot.viewId)
		throw Error("Missing upstream identity")
	const ref = { resourceId: snapshot.resourceId, viewId: snapshot.viewId }
	const origin = "https://owner.example"
	const add = function (access: "read" | "edit", address = origin, viewId = ref.viewId, localId?: string) {
		const id = crypto.randomUUID()
		addReplica(
			state,
			{ id, code: credentials.code, origin: address },
			{ ...snapshot, access, viewId, expires: Date.now() + 60_000 },
			Date.now(),
			localId,
		)
		const data = state.connections?.at(-1)?.data
		if (!data) throw Error("Missing working copy")
		return findReplica(state, data)
	}
	const parent = add("read", origin, crypto.randomUUID()).app
	add("edit", "https://other.example")
	expect(resolveEmbedded(state.items, parent, ref)).toBeUndefined()
	const reader = add("read")
	const editor = add("edit")
	expect(resolveEmbedded(state.items, parent, ref)).toBe(editor.app)
	editor.replica.expires = Date.now() - 1
	expect(resolveEmbedded(state.items, parent, ref)).toBe(reader.app)
	const path = [viewRevision(editor.app)]
	expect(readInputs(state.items, path)[0]).toMatchObject({ writable: false, rows: [] })
	expect(() =>
		writeRecord(
			state.items,
			{
				path,
				write: { operation: crypto.randomUUID(), mutation: insert("No longer allowed") },
			},
			Date.now(),
		),
	).toThrow("denied")
	maintain(state, Date.now())
	expect(state.items.some((i) => i.id === editor.data.id)).toBeFalse()
	expect(resolveEmbedded(state.items, parent, ref)).toBe(reader.app)
	const replacement = add("edit", origin, ref.viewId, editor.app.id)
	expect(resolveEmbedded(state.items, parent, ref)).toBe(replacement.app)
	expect(() => readInputs(state.items, path)).toThrow("copy changed")
	expect(readInputs(state.items, [viewRevision(replacement.app)])[0]?.writable).toBeTrue()
})

test("only a confirmed ending clears a replica and its views, leaving independent work across restart", () => {
	for (const reason of ["expired", "revoked", "deleted"] as const) {
		const { row, bob, credentials, request, local, states, restartBoth } = workspaces()
		const { owner, recipient } = states()
		const { app, data } = local()
		const independent = {
			id: crypto.randomUUID(),
			title: "Notes",
			updated: 1,
			life: { pinned: false },
			kind: "application" as const,
			bindings: [], disconnected: [],
			history: [{ html: "<p>Independent</p>", css: "", js: "void 0" }],
		}
		recipient.items.push(independent, {
			...app,
			id: crypto.randomUUID(),
			received: undefined,
			personalFor: app.id,
		})
		bob(edit(row(), { done: true }))
		const write = nextDelivery(local().replica)
		if (!write) throw Error("Missing offline edit")
		const share = owner.shares[0]
		if (!share) throw Error("Missing owner share")
		if (reason === "expired") maintain(owner, share.expires)
		else if (reason === "deleted")
			change(owner, { op: "life", action: "delete", id: share.item, revision: "r" }, 8, true, "", "r")
		else change(owner, { op: "revoke", id: credentials.id }, 8, true, "", "r")
		restartBoth()
		const current = states()
		expect(() =>
			serveResource(
				current.owner,
				{ id: credentials.id, code: credentials.code === "a".repeat(20) ? "b".repeat(20) : "a".repeat(20) },
				9,
				(fn) => fn(current.owner),
			),
		).toThrow()
		expect(local().replica.pending).toHaveLength(1)
		const reply = request(write)
		if (reply.status !== "ended") throw Error("An ended invitation must reject queued writes")
		expect(reply.reason).toBe(reason)
		removeReplica(current.recipient, data.id, reply.reason)
		restartBoth()
		const final = states()
		expect(final.recipient.connections).toHaveLength(0)
		expect(final.recipient.items.map((item) => item.id)).toEqual([independent.id])
		expect(final.recipient.notices).toMatchObject([{ reason }])
		const original = final.owner.items.find((item) => item.kind === "data")
		if (reason === "deleted") expect(original).toBeUndefined()
		else {
			if (original?.kind !== "data") throw Error("Missing original")
			expect(records(original)[0]?.values.done).toBe(false)
		}
	}
})

test("a reviewed edit keeps its original base when the owner changes and restores a field between refreshes", () => {
	const { row, bob, alice, deliver, refresh } = workspaces()
	const original = row()
	alice(edit(original, { due: "Tuesday" }))
	alice(edit({ ...original, version: 2 }, { due: "Monday" }))
	refresh()
	bob(edit(original, { due: "Friday" }))
	expect(deliver()).toMatchObject({ status: "conflict", fields: ["due"] })
})
