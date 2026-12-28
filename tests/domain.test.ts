import { Database } from "bun:sqlite"
import { expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { change, Denied, finish, maintain, requireItem, sharedView } from "../src/domain"
import {
	actionSchema,
	dataSchema,
	type Action,
	type State,
	type Task,
} from "../src/shared"
import { records } from "../src/bindings"
import { modelFiles, parseRecovery, stringifyRecovery } from "../src/files"
import { writeSource } from "../src/records"
import { storage } from "../src/storage"
import { section } from "../src/lifecycle"
import { finishSide, sideContext } from "../src/side-chat"

const now = Date.UTC(2026, 0, 1)
const day = 86_400_000
const revision = "reviewed"
const icon = function (size: number) {
	const bytes = readFileSync(new URL(`../public/icon-${size}.png`, import.meta.url))
	return "data:image/png;base64," + bytes.toString("base64")
}
const images = [icon(192), icon(512)]
const attachments = images.map((url, i) => ({ name: "Input " + i, url }))
const request = { via: "ollama", model: "local", permission: "once" } as const

const workspace = function (): State {
	return { items: [], shares: [], devices: [], policy: { archiveDays: 0 }, presets: [], detailed: false }
}

const owner = function (state: State, action: Action) {
	const result = change(state, action, now, true, "https://example.test", revision)
	maintain(state, now)
	return result
}

const conversation = function () {
	const state = workspace()
	const { job } = owner(state, { op: "run", request, prompt: "Test request", attachments, revision })
	const task = state.items.find(i => i.kind === "task")
	const resource = state.items.find(i => i.kind === "application")
	if (!task || !resource || !job || !("requestIndex" in job)) throw Error("Missing request")
	finish(state, task, { answer: true, title: "Result", reply: "Reply" }, now)
	maintain(state, now)
	return { state, task, resource, job }
}

const invite = function (state: State, task: Task) {
	owner(state, { op: "share", id: task.id, version: task.messages.length, mode: "conversation",
		hours: 1, selected: [0], revision })
	const link = state.shares.at(-1)
	if (!link) throw Error("Missing invitation")
	return link
}

test("conversation links omit attachment contents, IDs and later answers", () => {
	const { state, task, resource } = conversation()
	const snapshot = sharedView(state, invite(state, task))
	expect(snapshot.snapshot).toEqual([{ role: "you", text: "Test request" }])
	for (const secret of [task.id, resource.id, ...images, ...task.messages[0]?.attachments ?? []])
		expect(JSON.stringify(snapshot)).not.toContain(secret)
})

test("sending a saved attachment requires fresh approval and forwards only that file", () => {
	const { state, task, job } = conversation()
	expect(modelFiles(job.attachments ?? []).images).toEqual(images)
	const data = state.items.find(i => i.id === task.messages[0]?.attachments?.[1])
	if (data?.kind !== "data") throw Error("Missing saved file")
	const row = records(data)[0]
	if (!row) throw Error("Missing file row")
	const selected = { data: data.id, row: row.id, version: row.version }
	const action = {
		op: "run", prompt: "Read only this file", task: task.id, revision, attachments: [selected],
		request: { ...request, historyThrough: task.messages.length },
	} as const
	const retry = { ...action, attachments: [selected] }
	expect(() => owner(state, { ...retry, request: { ...request, permission: "remember" } })).toThrow(Denied)
	expect(() => owner(state, { ...retry, attachments: [{ ...selected, version: 2 }] })).toThrow(Denied)
	const next = owner(state, retry).job
	if (!next || !("requestIndex" in next)) throw Error("Missing request")
	expect(modelFiles(next.attachments ?? []).images).toEqual(images.slice(1))
	expect(JSON.stringify(next)).not.toContain(icon(192))
	expect(state.items.filter(i => i.kind === "data")).toHaveLength(2)
})

test("oversize escaped text is rejected before creating a conversation or saving files", () => {
	const state = workspace()
	const file = { name: "indent.txt", url: "data:text/plain;base64," + btoa("\t".repeat(16_000)) }
	expect(() => owner(state, { op: "run", prompt: "Review", request, attachments: [file], revision }))
		.toThrow("exceed 32 KB")
	expect(state.items).toEqual([])
})

test("a large immutable attachment remains editable and recoverable across metadata changes", () => {
	const state = workspace()
	const file = { name: "archive.bin", url: "data:application/octet-stream;base64," + "AAAA".repeat(2_100_000) }
	owner(state, { op: "saveFiles", files: [file], revision })
	const source = state.items.find(item => item.kind === "data")
	const row = source && records(source)[0]
	if (!row || !source) throw Error("Missing saved file")
	// Sixteen inline copies would exceed the desktop's entire recovery request limit.
	for (let version = 1; version <= 15; version++) writeSource(source, crypto.randomUUID(), {
		op: "update", name: "self", id: row.id, version, values: { filename: "Catalogue " + version },
	}, now, "owner")
	const payload = stringifyRecovery(source)
	expect(payload.length).toBeLessThan(10_000_000)
	const copy = dataSchema.parse(parseRecovery(payload))
	expect(records(copy)[0]?.values.filename).toBe("Catalogue 15")
	expect(copy.history.every(change => change.rows[0]?.file?.url === file.url)).toBeTrue()
})

const askSide = function (
	state: State,
	task: Task,
	prompt: string,
	target: Extract<Action, { op: "askSide" }>["target"] = { context: sideContext(task) },
) {
	const { job } = owner(state, { op: "askSide", task: task.id, model: "local", prompt, target })
	if (!job || !("parent" in job)) throw Error("Expected a side chat")
	return job
}

test("follow-ups send only reviewed text and reject changes during review", () => {
	const { state, task } = conversation()
	finishSide(state, askSide(state, task, "Private question"), { reply: "Private answer" })
	const followUp = function (historyThrough: number) {
		return owner(state, {
			op: "run", task: task.id, prompt: "Continue",
			request: { ...request, historyThrough },
		})
	}
	const reviewed = task.messages.length
	task.messages.push({ role: "assistant", text: "A later message" })
	expect(() => followUp(reviewed)).toThrow(Denied)
	const { job } = followUp(task.messages.length)
	if (!job || !("requestIndex" in job)) throw Error("Missing main request")
	expect(job.attachments).toBeUndefined()
	expect(job.history?.messages).toEqual([
		{ role: "you", text: "Test request" },
		{ role: "assistant", text: "Reply" },
		{ role: "assistant", text: "A later message" },
	])
})

test("online requests cannot reuse remembered local approval or masquerade as Ollama", () => {
	const send = function (via: string, permission: string) {
		return actionSchema.safeParse({
			op: "run",
			prompt: "Summarize this",
			request: { via, model: "Codex", permission, providerSession: crypto.randomUUID() },
		}).success
	}
	expect(send("cloud", "once")).toBe(true)
	expect(send("cloud", "remember")).toBe(false)
	expect(send("cloud", "granted")).toBe(false)
	expect(send("ollama", "once")).toBe(false)
	expect(send("ollama", "granted")).toBe(false)
})

test("an old model approval cannot send history until the owner explicitly remembers the new scope", () => {
	const { state, task } = conversation()
	const ask = function (
		permission: "once" | "remember" | "granted",
		historyThrough?: number,
		model = "local",
	) {
		return owner(state, {
			op: "run",
			task: task.id,
			prompt: "Continue",
			request: { via: "ollama", model, permission, historyThrough },
		}).job
	}
	const stop = function () {
		owner(state, { op: "stop", id: task.id })
	}
	const old = ask("remember")
	if (!old || "parent" in old) throw Error("Missing legacy request")
	expect(old.history).toBeUndefined()
	stop()
	expect(() => ask("granted", task.messages.length)).toThrow(Denied)
	ask("once", task.messages.length)
	stop()
	expect(() => ask("granted", task.messages.length)).toThrow(Denied)
	ask("remember", task.messages.length)
	stop()
	expect(() => ask("granted", task.messages.length, "other")).toThrow(Denied)
	const next = ask("granted", task.messages.length)
	if (!next || "parent" in next) throw Error("Missing follow-up")
	expect(next.history?.messages).toHaveLength(5)
	stop()
	owner(state, { op: "forget", id: task.id })
	expect(() => ask("granted", task.messages.length)).toThrow(Denied)
})

test("side chats keep the reviewed parent version and private history separate across changes", () => {
	const { state, task, resource } = conversation()
	const original = structuredClone(task.messages)
	const first = askSide(state, task, "A private question")
	finishSide(state, first, { reply: "A private answer" })
	expect(task.messages).toEqual(original)
	for (const id of [resource.id, ...images]) expect(JSON.stringify(first.input)).not.toContain(id)
	owner(state, { op: "run", task: task.id, prompt: "A later request", request })
	const second = askSide(state, task, "Different question")
	expect(second.input.parent.messages.some((m) => m.text === "A later request")).toBe(true)
	expect(second.input.history.messages).toEqual([])
	const followUp = askSide(state, task, "Explain", { chat: first.id, version: 1 })
	expect(followUp.input.parent).toEqual(first.input.parent)
	expect(followUp.input.history.messages.map((m) => m.text)).toEqual([
		"A private question",
		"A private answer",
	])
	const link = invite(state, task)
	expect(JSON.stringify(sharedView(state, link))).not.toContain("private")
	expect(JSON.stringify(second.input)).not.toContain("private")
})

test("stopping a side chat cannot stop its parent or let a late reply overwrite a new turn", () => {
	const { state, task } = conversation()
	owner(state, {
		op: "run",
		task: task.id,
		prompt: "Main request",
		request: { via: "ollama", model: "local", permission: "once" },
	})
	const first = askSide(state, task, "Question")
	const target = { chat: first.id, version: 1 }
	for (const hidden of [task.id, ...images]) expect(JSON.stringify(first.input)).not.toContain(hidden)
	expect(() => askSide(state, task, "Busy", target)).toThrow(Denied)
	owner(state, { op: "stopSide", task: task.id, ...target })
	expect(task.status).toBe("working")
	const next = askSide(state, task, "Retry", target)
	expect(next.input.history.messages).toEqual([])
	owner(state, { op: "stop", id: task.id })
	finishSide(state, first, { reply: "Late reply" })
	expect(() => owner(state, { op: "stopSide", task: task.id, ...target })).toThrow(Denied)
	expect(() => owner(state, { op: "life", action: "settle", id: task.id })).toThrow(Denied)
	expect(() => owner(state, { op: "life", action: "delete", id: task.id, revision })).toThrow(Denied)
	finishSide(state, next, { reply: "Current reply" })
	expect(task.status).toBe("interrupted")
	expect(task.sideChats?.[0]?.turns.at(-1)?.result).toEqual({ reply: "Current reply" })
	owner(state, { op: "life", action: "settle", id: task.id })
	expect(() => askSide(state, task, "Archived")).toThrow(Denied)
	owner(state, { op: "life", action: "delete", id: task.id, revision })
	expect(JSON.stringify(state)).not.toContain("Current reply")
})

test("a fulfilled answer stays readable until a reply reopens it, with no timer until explicit archive", () => {
	const { state, task, resource } = conversation()
	state.policy = { deleteDays: 7 }
	const reply = function () {
		owner(state, {
			op: "run", task: task.id, prompt: "What's left?",
			request: { via: "ollama", model: "local", permission: "once", historyThrough: task.messages.length },
		})
	}
	reply()
	finish(state, task, { title: "Groceries", reply: "Four items", answer: true, fulfilled: true }, now)
	maintain(state, now)
	expect(task.unread).toBeTrue()
	owner(state, { op: "read", id: task.id, updated: now - 1 })
	expect(task.unread).toBeTrue()
	owner(state, { op: "read", id: task.id, updated: now })
	expect(task.unread).toBeUndefined()
	expect(section(task.life, now + 365 * day)).toBe("settled")
	expect(task.life.deleteAt).toBeUndefined()
	reply()
	expect(section(task.life, now)).toBe("active")
	finish(state, task, { title: "Groceries", reply: "Which trip?", clarify: true, fulfilled: true }, now)
	maintain(state, now)
	expect(section(task.life, now)).toBe("active")
	owner(state, { op: "life", action: "settle", id: task.id })
	owner(state, { op: "life", action: "archive", id: task.id })
	expect(section(task.life, now)).toBe("archive")
	maintain(state, now + 7 * day)
	expect(state.items).not.toContain(task)
	expect(state.items).toContain(resource)
})

test("an older completion waiting on a side chat cannot settle a later request", () => {
	const { state, task } = conversation()
	state.policy = {}
	const ask = function () {
		owner(state, {
			op: "run", task: task.id, prompt: "How many?",
			request: { via: "ollama", model: "local", permission: "once" },
		})
	}
	ask()
	const side = askSide(state, task, "Check this total")
	finish(state, task, { title: "Count", reply: "Four", answer: true, fulfilled: true }, now)
	maintain(state, now)
	expect(section(task.life, now)).toBe("active")
	ask()
	finishSide(state, side, { reply: "Four" })
	finish(state, task, { title: "Count", reply: "Which one?", clarify: true }, now)
	maintain(state, now)
	expect(section(task.life, now)).toBe("active")
})

test("an app survives automatic deletion of its conversation and old retention deadlines", () => {
	const { state, task, resource } = conversation()
	owner(state, { op: "policy", policy: { archiveDays: 0, deleteDays: 1 }, existing: false, revision })
	resource.life = { pinned: false, settledAt: now, archiveAt: now, deleteAt: now + day, deleteDays: 1 }
	owner(state, { op: "life", action: "settle", id: task.id })
	expect(resource.life.settledAt).toBeUndefined()
	expect(resource.life.deleteAt).toBeUndefined()
	maintain(state, now + day)
	expect(state.items).not.toContain(task)
	expect(state.items).toContain(resource)
	maintain(state, now + 10 * day, state.policy)
	expect(requireItem(state, resource.id).life.deleteAt).toBeUndefined()
})

const onDisk = function (run: (dir: string) => void) {
	const dir = mkdtempSync(join(tmpdir(), "d3-domain-"))
	try {
		run(dir)
	} finally {
		rmSync(dir, { recursive: true, force: true })
	}
}

test("opening an unsupported workspace fails without overwriting its snapshot or retaining the database lock", () => {
	onDisk(dir => {
		storage(dir).close()
		const path = join(dir, "workspace.sqlite")
		for (const content of [
			JSON.stringify({ ...workspace(), dataVersion: 999 }),
			JSON.stringify({ ...workspace(), items: [{ kind: "resource", history: [{ kind: "document", text: "Private" }] }] }),
		]) {
			const db = new Database(path)
			db.run("INSERT OR REPLACE INTO workspace VALUES(1, ?)", [content])
			db.close()
			expect(() => storage(dir)).toThrow("Incompatible")
			const check = new Database(path)
			try {
				expect(check.query("SELECT content FROM workspace WHERE id=1").get()).toEqual({ content })
			} finally {
				check.close()
			}
		}
	})
})

test("saving never sweeps unrelated files or directories with workspace-shaped names", () => {
	onDisk((dir) => {
		const other = join(dir, "workspaces", crypto.randomUUID())
		mkdirSync(other, { recursive: true })
		mkdirSync(join(dir, "files"))
		const files = [join(other, "keep.txt"), join(dir, "files", "a".repeat(64))]
		for (const file of files) writeFileSync(file, "unrelated")
		const store = storage(dir)
		try {
			store.save(conversation().state)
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
				prompt: "Describe",
				attachments, revision,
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
			expect(task?.messages[0]?.text).toBe("Describe")
			const files = task?.messages[0]?.attachments?.map(id => {
				const data = reopened.state.items.find(item => item.id === id)
				return data?.kind === "data" && records(data)[0]?.file
			})
			expect(files).toEqual(attachments)
		} finally {
			reopened.close()
		}
	})
})

test("a failed receipt write rolls back the workspace and leaves the last sync checkpoint usable", () => {
	onDisk((dir) => {
		const store = storage(dir)
		const first = conversation()
		const receipt = { operation: crypto.randomUUID(), digest: "original", result: "{}" }
		const identity = store.workspaceId
		try {
			store.save(first.state, receipt)
		} finally {
			store.close()
		}
		// Simulate a second commit racing a retry of the same operation. The
		// unique receipt insert fails after staging the new workspace content.
		const retry = storage(dir)
		try {
			expect(retry.receipt(receipt.operation)).toEqual(receipt)
			expect(() => retry.save(workspace(), { ...receipt, digest: "different" })).toThrow()
		} finally {
			retry.close()
		}
		const reopened = storage(dir)
		try {
			expect(reopened.workspaceId).toBe(identity)
			expect(reopened.recognizes(store.checkpoint)).toBe(true)
			expect(reopened.receipt(receipt.operation)).toEqual(receipt)
			expect(reopened.state.items.map((item) => item.id)).toEqual(first.state.items.map((item) => item.id))
		} finally {
			reopened.close()
		}
	})
})
