import { Database } from "bun:sqlite"
import { expect, test } from "bun:test"
import { copyFileSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { sourceFields, sourceRows } from "../src/bindings"
import { saveOwnerChange } from "../src/owner-host"
import { ownerActionSchema } from "../src/owner-protocol"
import { RecordConflict, writeSource } from "../src/records"
import type { Resource, State } from "../src/shared"
import { storage, type OwnerCommit } from "../src/storage"
import { indexMissingViews, mutate } from "../src/view-edits"

const row = function (label: string, group: string) {
	return { label, group, done: false }
}
const milk = row("Milk", "Dairy")
const oat = row("Milk", "Oat")
const butter = row("Butter", "Dairy")
const oldList = function (): Resource {
	return {
		id: crypto.randomUUID(),
		kind: "resource",
		fixed: false,
		title: "Shopping",
		updated: 1,
		life: { pinned: false },
		history: [{ kind: "list", rows: [milk, oat, butter] }],
	}
}

test("whole-view reorder retains unique rows and stale patches cannot target ambiguous duplicates", () => {
	const list = oldList()
	const state = { items: [list] }
	indexMissingViews(state)
	const [first, second, third] = sourceRows(list)
	if (!first || !second || !third) throw Error("Missing indexed rows")
	mutate(state, list, { op: "edit", version: 1, view: { kind: "list", rows: [oat, butter, milk] } }, 2)
	expect(sourceRows(list).map((r) => r.id)).toEqual([second.id, third.id, first.id])
	const patch = {
		op: "update",
		name: "self",
		id: first.id,
		version: first.version,
		values: { done: true },
	} as const
	writeSource(list, crypto.randomUUID(), patch, 3, list.id)
	expect(sourceRows(list).map((r) => r.values.done)).toEqual([false, false, true])
	mutate(state, list, { op: "edit", version: 3, view: { kind: "list", rows: [oat, butter, oat] } }, 4)
	mutate(state, list, { op: "edit", version: 4, view: { kind: "list", rows: [oat, oat] } }, 5)
	expect(() => writeSource(list, crypto.randomUUID(), { ...patch, id: second.id }, 6, list.id)).toThrow(
		RecordConflict,
	)
})

test("legacy SQLite migration, rollback and receipt retention across a lost insert acknowledgement", () => {
	const dir = mkdtempSync(join(tmpdir(), "d3-owner-"))
	const file = join(dir, "workspace.sqlite")
	const backup = join(dir, "original.sqlite")
	const list = oldList()
	const id = crypto.randomUUID()
	const state: State = {
		devices: [],
		shares: [],
		items: [list],
		policy: { archiveDays: 0 },
		presets: [],
		detailed: false,
	}
	const old = new Database(file)
	old.run("CREATE TABLE workspace(id INTEGER PRIMARY KEY, content TEXT NOT NULL)")
	old.run("INSERT INTO workspace VALUES(1,?)", [JSON.stringify(state)])
	old.close()
	let host = storage(dir)
	try {
		indexMissingViews(host.state)
		host.save(host.state)
		const identity = host.workspaceId
		host.close()
		copyFileSync(file, backup)
		host = storage(dir)
		expect(host.workspaceId).toBe(identity)
		const resource = host.state.items[0]
		if (resource?.kind !== "resource") throw Error("Missing shopping list")
		const before = sourceRows(resource)
		host.save(host.state)
		const request = {
			workspaceId: identity,
			checkpoint: host.checkpoint,
			deviceId: id,
			operation: crypto.randomUUID(),
			source: list.id,
			fields: sourceFields(resource),
			mutation: { op: "insert", name: "self", values: oat },
		}
		const commit = function <T>(
			update: (draft: State) => T,
			owner?: Pick<OwnerCommit, "operation" | "digest">,
		) {
			const value = update(host.state)
			host.save(host.state, owner && { ...owner, result: JSON.stringify(value) })
			return value
		}
		const send = function (data: unknown) {
			return saveOwnerChange("/owner-write", data, host, id, host.state, 3, commit)
		}
		const receipt = send(request)
		const first = before[0]
		if (!first) throw Error("Missing first row")
		for (let i = 0; i < 64; i++) {
			send({
				...request,
				operation: crypto.randomUUID(),
				mutation: {
					op: "update",
					name: "self",
					id: first.id,
					version: first.version,
					values: { done: false },
				},
			})
		}
		host.close()
		host = storage(dir)
		expect(send(request)).toEqual(receipt)
		expect(() => send({ ...request, mutation: { ...request.mutation, values: butter } })).toThrow(
			"different change",
		)
		const restored = host.state.items[0]
		if (restored?.kind !== "resource") throw Error("Missing restored list")
		expect(sourceRows(restored)).toHaveLength(4)
		expect(sourceRows(restored).slice(0, 3)).toEqual(before)
		expect(restored.receipts?.length ?? 0).toBe(0)
		host.close()
		copyFileSync(backup, file)
		host = storage(dir)
		expect(() => send(request)).toThrow("workspace history")
	} finally {
		host.close()
		rmSync(dir, { recursive: true })
	}
})

test("recovery cannot replay deletion, retention changes or side chat removal", () => {
	const id = crypto.randomUUID()
	const envelope = { workspaceId: id, deviceId: id, operation: id, checkpoint: id, base: "review" }
	for (const action of [
		{ op: "life", action: "delete", id, revision: "old" },
		{ op: "deleteSide", task: id, chat: id, version: 1 },
		{ op: "policy", policy: { archiveDays: 0, deleteDays: 1 }, existing: true, revision: "old" },
	])
		expect(ownerActionSchema.safeParse({ ...envelope, action }).success).toBe(false)
})
