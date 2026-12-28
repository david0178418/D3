import { Database } from "bun:sqlite"
import { expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { change, Denied, finish, maintain, requireItem, respond, sharedView } from "../src/domain"
import {
	actionSchema,
	latest,
	type Action,
	type GuestAction,
	type Resource,
	type ShareKind,
	type State,
	type Task,
} from "../src/shared"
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

const askSide = function (
	state: State,
	task: Task,
	prompt: string,
	target: Extract<Action, { op: "askSide" }>["target"] = { context: sideContext(state.items, task) },
) {
	const { job } = owner(state, { op: "askSide", task: task.id, model: "local", prompt, target })
	if (!job || !("parent" in job)) throw Error("Expected a side chat")
	return job
}

test("an app suggestion keeps the approved prompt across guest replies without creating a resource", () => {
	const { state, task, resource } = sample("compare")
	const link = invite(state, resource, "decision")
	const prompt = "Build a voting dashboard"
	const { job } = owner(state, {
		op: "run",
		task: task.id,
		prompt,
		request: { via: "ollama", model: "local", permission: "remember", historyThrough: task.messages.length },
	})
	if (!job || "parent" in job || "references" in job) throw Error("Missing conversation request")
	respond(state, link, decision, now)
	finish(state, task, {
		title: "Dashboard",
		reply: "I can build a dashboard.",
		appSuggestion: { requestIndex: job.requestIndex },
	}, now)
	const suggestion = task.messages.at(-1)?.appSuggestion
	if (!suggestion) throw Error("Missing app suggestion")
	expect(task.messages[suggestion.requestIndex]?.text).toBe(prompt)
	expect(task.status).toBe("finished")
	expect(state.items).toHaveLength(2)
	expect(task.buildingWith).toBeUndefined()
})

test("follow-ups use only the reviewed conversation text and reject a guest reply added during review", () => {
	const { state, task, resource } = sample("compare")
	finishSide(state, askSide(state, task, "Private question"), { reply: "Private answer" })
	owner(state, { op: "run", prompt: "Unrelated task", request: { via: "sample", example: "list" } })
	const followUp = function (historyThrough: number) {
		return owner(state, {
			op: "run",
			task: task.id,
			prompt: "Which one did they pick?",
			request: { via: "ollama", model: "local", permission: "once", historyThrough },
		})
	}
	const reviewed = task.messages.length
	respond(state, invite(state, resource, "decision"), decision, now)
	expect(() => followUp(reviewed)).toThrow(Denied)
	expect(task.messages).toHaveLength(reviewed + 1)
	const [, reply, guest] = task.messages
	if (!reply || !guest) throw Error("Missing comparison or guest response")
	const { job } = followUp(task.messages.length)
	if (!job || "parent" in job || "references" in job) throw Error("Missing main request")
	expect(job.history?.messages).toEqual([
		{ role: "you", text: "Test request" },
		{ role: "assistant", text: reply.text },
		{ role: "guest", text: guest.text },
	])
	expect(job.prompt).toBe("Which one did they pick?")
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
	const { state, task } = sample("list")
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
	const { state, task, resource } = sample("list")
	const original = structuredClone(task.messages)
	const first = askSide(state, task, "A private question")
	finishSide(state, first, { reply: "A private answer" })
	expect(task.messages).toEqual(original)
	expect(state.items).toHaveLength(2)
	expect(first.input.resource?.text).toContain("Coffee")
	owner(state, { op: "edit", id: resource.id, version: 1, view: { kind: "list", rows: [] } })
	owner(state, {
		op: "run",
		task: task.id,
		prompt: "A later request",
		source: resource.id,
		version: 2,
		request: { via: "reuse" },
	})
	const second = askSide(state, task, "Different question")
	expect(second.input.resource?.text).toBe("")
	expect(second.input.parent.messages.some((m) => m.text === "A later request")).toBe(true)
	expect(second.input.history.messages).toEqual([])
	const followUp = askSide(state, task, "Explain", { chat: first.id, version: 1 })
	expect(followUp.input.resource).toEqual(first.input.resource)
	expect(followUp.input.parent).toEqual(first.input.parent)
	expect(followUp.input.history.messages.map((m) => m.text)).toEqual([
		"A private question",
		"A private answer",
	])
	const link = invite(state, task, "conversation")
	expect(JSON.stringify(sharedView(state, link))).not.toContain("private")
	expect(JSON.stringify(second.input)).not.toContain("private")
})

test("stopping a side chat cannot stop its parent or let a late reply overwrite a new turn", () => {
	const { state, task } = sample("compare")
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
	const { state, task, resource } = sample("list")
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
	expect(state.items.map(item => item.id)).toEqual([resource.id])
})

test("an older completion waiting on a side chat cannot settle a later request", () => {
	const { state, task } = sample("list")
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

test("a decision can finish a pending answer but a reply based on the earlier conversation cannot settle it", () => {
	for (const beforeReply of [true, false]) {
		const { state, task, resource } = sample("compare")
		state.policy = {}
		owner(state, {
			op: "run", task: task.id, prompt: "Describe these choices.",
			request: { via: "ollama", model: "local", permission: "once", historyThrough: task.messages.length },
		})
		const choose = function () { owner(state, { ...decision, id: resource.id }) }
		if (beforeReply) choose()
		finish(state, task, { title: "Colors", reply: "Green and orange.", answer: true, fulfilled: true }, now)
		maintain(state, now)
		expect(section(task.life, now)).toBe("active")
		if (!beforeReply) {
			choose()
			expect(section(task.life, now)).toBe("settled")
		}
	}
})

test("an app survives automatic deletion of its conversation and old retention deadlines", () => {
	const { state, task, resource } = sample("list")
	owner(state, { op: "policy", policy: { archiveDays: 0, deleteDays: 1 }, existing: false, revision })
	resource.life = { pinned: false, settledAt: now, archiveAt: now, deleteAt: now + day, deleteDays: 1 }
	owner(state, { op: "life", action: "settle", id: task.id })
	expect(resource.life.settledAt).toBeUndefined()
	expect(resource.life.deleteAt).toBeUndefined()
	maintain(state, now + day)
	expect(state.items.map((i) => i.id)).toEqual([resource.id])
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

test("a failed receipt write rolls back the workspace and leaves the last sync checkpoint usable", () => {
	onDisk((dir) => {
		const store = storage(dir)
		const first = sample("list")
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
