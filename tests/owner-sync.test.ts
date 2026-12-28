import { Database } from "bun:sqlite"
import { expect, test } from "bun:test"
import { copyFileSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { records, resourceSource } from "../src/bindings"
import { createApplication } from "../src/create-application"
import { saveOwnerChange } from "../src/owner-host"
import { ownerActionSchema } from "../src/owner-protocol"
import type { State } from "../src/shared"
import { storage, type OwnerCommit } from "../src/storage"

const row = function (label: string, group: string) {
	return { label, group, done: false }
}
const milk = row("Milk", "Dairy")
const oat = row("Milk", "Oat")
const butter = row("Butter", "Dairy")
test("legacy SQLite migration, rollback and receipt retention across a lost insert acknowledgement", () => {
	const dir = mkdtempSync(join(tmpdir(), "d3-owner-"))
	const file = join(dir, "workspace.sqlite")
	const backup = join(dir, "original.sqlite")
	const id = crypto.randomUUID()
	const state: State = {
		devices: [],
		shares: [],
		items: [],
		policy: { archiveDays: 0 },
		presets: [],
		detailed: false,
	}
	const app = createApplication(state, {
		title: "Shopping",
		fields: [{ name: "label", type: "string" }, { name: "group", type: "string" }, { name: "done", type: "boolean" }],
		program: { html: "", css: "", js: "d3.read('self')" },
		records: [milk, oat, butter],
	}, 1)
	const old = new Database(file)
	old.run("CREATE TABLE workspace(id INTEGER PRIMARY KEY, content TEXT NOT NULL)")
	old.run("INSERT INTO workspace VALUES(1,?)", [JSON.stringify(state)])
	old.close()
	let host = storage(dir)
	try {
		host.save(host.state)
		const identity = host.workspaceId
		host.close()
		copyFileSync(file, backup)
		host = storage(dir)
		expect(host.workspaceId).toBe(identity)
		const resource = resourceSource(host.state.items, app.id)
		const before = records(resource)
		host.save(host.state)
		const request = {
			workspaceId: identity,
			checkpoint: host.checkpoint,
			deviceId: id,
			operation: crypto.randomUUID(),
			source: resource.id,
			path: [{ id: app.id, version: 1 }],
			fields: resource.fields,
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
		const restored = resourceSource(host.state.items, app.id)
		expect(records(restored)).toHaveLength(4)
		expect(records(restored).slice(0, 3)).toEqual(before)
		expect(restored.receipts).toHaveLength(0)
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
