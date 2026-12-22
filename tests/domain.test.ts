import { Database } from "bun:sqlite"
import { expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { change, Denied, maintain, requireItem, respond, sharedView } from "../src/domain"
import {
	latest,
	type Action,
	type GuestAction,
	type Resource,
	type ShareKind,
	type State,
	type Task,
} from "../src/shared"
import { storage } from "../src/storage"

const now = Date.UTC(2026, 0, 1)
const day = 86_400_000
const revision = "reviewed"
const icon = function (size: number) {
	const bytes = readFileSync(new URL(`../public/icon-${size}.png`, import.meta.url))
	return "data:image/png;base64," + bytes.toString("base64")
}
const images: [string, string] = [icon(192), icon(512)]
const decision = { op: "choose", version: 1, choice: { index: 1, note: "Private response" } } as const

const workspace = function (): State {
	return { items: [], shares: [], devices: [], policy: { archiveDays: 0 }, presets: [], detailed: false }
}

const owner = function (state: State, action: Action) {
	const result = change(state, action, now, true, "https://example.test", revision)
	maintain(state, now)
	return result
}

const sample = function (example: "compare" | "list") {
	const state = workspace()
	owner(state, {
		op: "run",
		request: { via: "sample", example },
		prompt: "Test request",
		images: example === "compare" ? images : undefined,
	})
	const task = state.items.find((i) => i.kind === "task")
	const resource = state.items.find((i) => i.kind === "resource")
	if (!task || !resource) throw Error("Sample did not produce a task and resource")
	return { state, task, resource }
}

const invite = function (state: State, item: Task | Resource, mode: ShareKind) {
	const version = item.kind === "task" ? item.messages.length : item.history.length
	owner(state, { op: "share", id: item.id, version, mode, hours: 1, selected: [0], revision })
	const link = state.shares.at(-1)
	if (!link) throw Error("Missing invitation")
	return link
}

test("only the responding invitation sees its decision note and the task receives it once", () => {
	const { state, task, resource } = sample("compare")
	const first = invite(state, resource, "decision")
	const second = invite(state, resource, "decision")
	respond(state, first, decision, now)
	expect(() => respond(state, first, decision, now)).toThrow(Denied)
	expect(() => respond(state, second, decision, now)).toThrow(Denied)
	expect(task.messages.filter((m) => m.role === "guest")).toHaveLength(1)
	expect(task.messages.at(-1)?.text).toContain(decision.choice.note)
	expect(sharedView(state, first).choice).toEqual(decision.choice)
	expect(sharedView(state, second).choice).toBeUndefined()
	expect(sharedView(state, second).stale).toBe(true)
})

test("a private owner decision never publishes a note to a guest", () => {
	const { state, resource } = sample("compare")
	const link = invite(state, resource, "decision")
	owner(state, { ...decision, id: resource.id })
	expect(sharedView(state, link).choice).toBeUndefined()
	expect(() => respond(state, link, decision, now)).toThrow(Denied)
})

test("a decision invitation cannot vote for a changed pair or retrieve its replacement", () => {
	const { state, resource } = sample("compare")
	const link = invite(state, resource, "decision")
	owner(state, {
		op: "edit",
		id: resource.id,
		version: 1,
		view: { kind: "compare", images: [images[1], images[0]] },
	})
	const guest = sharedView(state, link)
	expect(guest.stale).toBe(true)
	expect(guest.view).toEqual({ kind: "compare", images })
	for (const version of [1, 2])
		expect(() => respond(state, link, { ...decision, version }, now)).toThrow(Denied)
	expect(resource.choice).toBeUndefined()
})

test("deleting the origin closes decision links while retaining the independent resource", () => {
	const { state, task, resource } = sample("compare")
	const link = invite(state, resource, "decision")
	owner(state, { op: "life", action: "delete", id: task.id, revision })
	expect(() => respond(state, link, decision, now)).toThrow(Denied)
	expect(state.shares.some((s) => s.id === link.id)).toBe(false)
	expect(requireItem(state, resource.id)).toEqual(resource)
})

test("guest edits enforce scope, expiry, revocation and optimistic concurrency", () => {
	const { state, resource } = sample("list")
	const before = latest(resource)
	if (before.kind !== "list") throw Error("Expected a checklist")
	const read = invite(state, resource, "read")
	const edit = invite(state, resource, "edit")
	const row = { label: "Rice", group: "Pantry", done: false }
	const add: GuestAction = { op: "edit", version: 1, view: { kind: "list", rows: [...before.rows, row] } }
	expect(() => respond(state, read, add, now)).toThrow(Denied)
	expect(() => respond(state, edit, add, edit.expires)).toThrow(Denied)
	expect(() => respond(state, edit, { ...add, view: { kind: "list", rows: [] } }, now)).toThrow(Denied)
	respond(state, edit, add, now)
	expect(() => respond(state, edit, add, now)).toThrow(Denied)
	expect(sharedView(state, read).view).toEqual(add.view)
	owner(state, { op: "revoke", id: edit.id })
	expect(() =>
		respond(
			state,
			edit,
			{
				...add,
				version: 2,
				view: {
					kind: "list",
					rows: [...before.rows, { ...row, done: true }],
				},
			},
			now,
		),
	).toThrow(Denied)
	expect(latest(resource)).toEqual(add.view)
	owner(state, { op: "undo", id: resource.id, version: 2 })
	expect(sharedView(state, read).view).toEqual(before)
	expect(sharedView(state, read).version).toBe(3)
})

test("reviewed messages and reusable views exclude attachments, later choices and private identifiers", () => {
	const { state, task, resource } = sample("compare")
	const messages = invite(state, task, "conversation")
	const copy = invite(state, resource, "template")
	owner(state, { ...decision, id: resource.id })
	const snapshot = sharedView(state, messages)
	expect(snapshot.snapshot).toEqual([{ role: "you", text: "Test request" }])
	for (const guest of [snapshot, sharedView(state, copy)]) {
		const serialized = JSON.stringify(guest)
		for (const privateData of [task.id, resource.id, ...images, decision.choice.note]) {
			expect(serialized).not.toContain(privateData)
		}
	}
})

test("automatic removal of the last dependency starts a fresh timer in the same cleanup", () => {
	const { state, task, resource } = sample("list")
	owner(state, { op: "policy", policy: { archiveDays: 0, deleteDays: 1 }, existing: false, revision })
	for (const item of [resource, task]) owner(state, { op: "life", action: "settle", id: item.id })
	expect(resource.life.deleteAt).toBeUndefined()
	maintain(state, now + day)
	expect(state.items.map((i) => i.id)).toEqual([resource.id])
	expect(requireItem(state, resource.id).life.deleteAt).toBe(now + 2 * day)
	maintain(state, now + 2 * day)
	expect(state.items).toHaveLength(0)
})

const onDisk = function (run: (dir: string) => void) {
	const dir = mkdtempSync(join(tmpdir(), "d3-domain-"))
	try {
		run(dir)
	} finally {
		rmSync(dir, { recursive: true, force: true })
	}
}

test("saving never sweeps unrelated files or directories with workspace-shaped names", () => {
	onDisk((dir) => {
		const other = join(dir, "workspaces", crypto.randomUUID())
		mkdirSync(other, { recursive: true })
		mkdirSync(join(dir, "files"))
		const files = [join(other, "keep.txt"), join(dir, "files", "a".repeat(64))]
		for (const file of files) writeFileSync(file, "unrelated")
		const store = storage(dir)
		try {
			store.save(sample("compare").state)
			store.save(workspace())
			for (const file of files) expect(readFileSync(file, "utf8")).toBe("unrelated")
		} finally {
			store.close()
		}
	})
})

test("an interrupted save preserves the last committed task and its private pending inputs", () => {
	onDisk((dir) => {
		const store = storage(dir)
		const state = workspace()
		try {
			owner(state, {
				op: "run",
				request: { via: "ollama", model: "local", permission: "once" },
				prompt: "Compare",
				images,
			})
			store.save(state)
		} finally {
			store.close()
		}

		// Abort the actual SQLite write after preparing replacements, before any cleanup.
		const db = new Database(join(dir, "workspace.sqlite"))
		try {
			db.exec(
				"CREATE TRIGGER fail_write BEFORE INSERT ON workspace BEGIN SELECT RAISE(ABORT, 'interrupted'); END",
			)
		} finally {
			db.close()
		}
		const interrupted = storage(dir)
		try {
			expect(() => interrupted.save(workspace())).toThrow("interrupted")
		} finally {
			interrupted.close()
		}

		const reopened = storage(dir)
		try {
			const task = reopened.state.items.find((i) => i.kind === "task")
			expect(task?.messages[0]).toMatchObject({ text: "Compare", images })
		} finally {
			reopened.close()
		}
	})
})
