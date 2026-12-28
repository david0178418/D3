import { expect, test } from "bun:test"
import { createApplication } from "../src/app-domain"
import { saveFiles } from "../src/attachments"
import { Denied } from "../src/bindings"
import { change, maintain } from "../src/domain"
import { MissingHistory } from "../src/owner-host"
import { serveInvitations, visit } from "../src/guest-host"
import { visitResult } from "../src/guest-protocol"
import { stateSchema, type Invitation, type State } from "../src/shared"

const workspace = function () {
	const state: State = { items: [], devices: [], shares: [], presets: [], detailed: false, policy: { archiveDays: 0 } }
	const commit = function <T>(fn: (draft: State) => T) { return fn(state) }
	const issue = function (scope: Invitation["scope"], access: Invitation["access"], target?: string, conversations = false) {
		const grant = serveInvitations(state, { op: "issue", name: "A", scope, access, target, conversations }, commit).issued
		if (!grant) throw Error("Missing invitation")
		return { invite: grant.id, code: grant.code }
	}
	const program = { js: "void 0", html: "<p>Test</p>", css: "" }
	const fields = [{ name: "label", type: "string" as const }]
	const first = createApplication(state, { title: "One", fields, records: [{ label: "Milk" }], program }, Date.now())
	const second = createApplication(state, { title: "Two", fields, records: [], program }, Date.now())
	if (!second.data || !first.data) throw Error("Missing fields")
	const board = createApplication(state, { title: "Both", fields, records: [], program }, Date.now(),
		[{ name: "source1", id: second.data, access: "edit" }], first.id)
	return { state, commit, issue, first, second, board, fields, program }
}

test("a guest invitation cannot include inputs added after access was reviewed", () => {
	const { state, commit, first, board } = workspace()
	const request = { op: "issue", scope: "view", target: first.id, name: "A", access: "view", conversations: false }
	const reviewed = crypto.randomUUID()
	first.bindings = [...board.bindings]
	const current = crypto.randomUUID()
	expect(() => serveInvitations(state, { ...request, revision: reviewed }, commit, current)).toThrow(Denied)
	expect(state.invitations?.length ?? 0).toBe(0)
	const issued = serveInvitations(state, { ...request, revision: current }, commit, current).issued
	if (!issued) throw Error("Missing invitation")
	const access = visit(state, { device: crypto.randomUUID(), invite: issued.id, code: issued.code,
		reads: [{ key: "view:" + first.id }] }, commit)
	expect(access.contents[0]?.inputs).toHaveLength(2)
})

test("file invitations expose only the chosen bytes, while conversation reads return only text", () => {
	const { state, commit, issue } = workspace()
	const file = { name: "Public.txt", url: "data:text/plain;base64,SGVsbG8=" }
	const other = { name: "Private.txt", url: "data:text/plain;base64,U2VjcmV0" }
	const [shared, privateFile] = saveFiles(state, [file, other], Date.now())
	if (!shared || !privateFile) throw Error("Missing file")
	const chat = crypto.randomUUID()
	state.items.push({
		id: chat, kind: "task", title: "Files", life: { pinned: false }, status: "finished", updated: 1, activity: [],
		messages: [{ role: "you", text: "Review", attachments: [shared.data, privateFile.data] }],
	})
	const key = "view:" + shared.app
	const device = crypto.randomUUID()
	const grant = issue("view", "edit", shared.app)
	const copy = visitResult.parse(visit(state, {
		device, ...grant, reads: [{ key }, { key: "view:" + privateFile.app }, { key: "chat:" + chat }],
	}, commit))
	const row = copy.contents[0]?.inputs[0]?.rows[0]
	if (!row) throw Error("Missing file row")
	expect(copy.contents).toHaveLength(1)
	expect(row.file).toEqual(file)
	expect(JSON.stringify(copy)).not.toContain(other.url)
	const edited = visit(state, { device, invite: grant.invite, reads: [{ key }], write: {
		key, source: shared.data, version: 1, operation: crypto.randomUUID(), mutation: {
			name: "self", op: "update", id: row.id, version: row.version, values: { filename: "Edited" },
		},
	} }, commit)
	expect(edited.contents[0]?.inputs[0]?.rows[0]).toMatchObject({ file, values: { filename: "Edited" } })
	const text = visit(state, {
		device: crypto.randomUUID(), ...issue("workspace", "view", undefined, true), reads: [{ key: "chat:" + chat }],
	}, commit)
	expect(text.contents[0]?.messages).toEqual([{ role: "you", text: "Review" }])
	expect(JSON.stringify(text)).not.toContain("data:text/")
})

test("future apps follow workspace grants without publishing private chat, favorites or recency", () => {
	const { state, commit, issue, first, fields, program } = workspace()
	const reader = { device: crypto.randomUUID(), ...issue("workspace", "view") }
	const editor = { device: crypto.randomUUID(), ...issue("workspace", "edit") }
	const scoped = { device: crypto.randomUUID(), ...issue("resource", "edit", first.id) }
	const conversations = { device: crypto.randomUUID(), ...issue("workspace", "view", undefined, true) }
	const now = Date.now()
	const prompt = "Private conversation marker"
	const open = crypto.randomUUID()
	const app = createApplication(state, { title: "Shopping", fields, records: [], program }, now)
	app.task = open
	state.items.push({
		kind: "task", title: "Private", id: open, life: { pinned: false }, updated: now,
		messages: [{ role: "you", text: prompt }, { role: "assistant", text: "Created", resource: app.id }],
		status: "finished", activity: [],
	})
	const id = app.id
	change(state, { op: "favorite", id, favorite: true }, now, true, "", "r")
	change(state, { op: "visit", id }, now, true, "", "r")
	change(state, { op: "identify", id, title: "Groceries", icon: "ShoppingCart" }, now, true, "", "r")
	maintain(state, now)
	const key = "view:" + id
	const reads = [{ key }, { key: "chat:" + open }]
	const view = visit(state, { ...reader, reads }, commit)
	expect(view.contents[0]?.inputs[0]?.writable).toBeFalse()
	expect(view.contents).toHaveLength(1)
	expect(JSON.stringify(view)).not.toContain(prompt)
	expect(JSON.stringify(view)).not.toContain("appPreferences")
	expect(visit(state, { ...scoped, reads }, commit).contents).toHaveLength(0)
	expect(JSON.stringify(visit(state, { ...conversations, reads }, commit).contents)).toContain(prompt)
	const write = {
		key, source: app.data, version: 1, operation: crypto.randomUUID(),
		mutation: { op: "insert", name: "self", values: { label: "Bread" } },
	}
	const edited = visit(state, { ...editor, reads, write }, commit)
	expect(edited.contents[0]?.inputs[0]?.rows.at(-1)?.values).toMatchObject({ label: "Bread" })
	expect(state.appPreferences?.[id]).toMatchObject({ favorite: true, recent: now })
	change(state, { op: "life", id: open, action: "delete", revision: "r" }, now, true, "", "r")
	const restored = stateSchema.parse(structuredClone(state))
	expect(restored.items.find(i => i.id === id)).toMatchObject({ title: "Groceries", icon: "ShoppingCart" })
	expect(restored.appPreferences?.[id]?.favorite).toBeTrue()
	expect(stateSchema.safeParse({ ...state, items: [{ ...app, temporary: true }] }).success).toBeFalse()
})

test("a view inherits the least effective dependency, follows future views and loses revoked inputs", () => {
	const { state, commit, issue, first, second, board, fields, program } = workspace()
	const device = crypto.randomUUID()
	const one = issue("resource", "edit", first.id)
	const start = visit(state, { device, ...one }, commit)
	expect(start.catalog.some((e) => e.id === board.id)).toBe(false)
	const two = issue("resource", "view", second.id)
	const reads = [{ key: "view:" + board.id }]
	const mixed = visit(state, { device, ...two, reads }, commit)
	expect(mixed.contents[0]?.inputs.map((input) => input.writable)).toEqual([false, false])
	const all = issue("workspace", "view")
	const extra = createApplication(state, { title: "New", fields, records: [], program }, Date.now(), [], first.id)
	const combined = visit(state, { device, ...all, reads: [...reads, { key: "view:" + extra.id }] }, commit)
	expect(combined.contents[1]?.inputs[0]?.writable).toBe(true)
	expect(combined.contents[0]?.inputs[0]?.writable).toBe(false)
	for (const id of [all.invite, two.invite]) serveInvitations(state, { op: "revoke", id }, commit)
	const remaining = visit(state, { device, invite: one.invite, reads }, commit)
	expect(remaining.contents).toEqual([])
	expect(remaining.catalog.some((e) => e.id === first.id)).toBe(true)
})

test("a single claimed view survives a desktop handoff and cannot be replayed or used outside its interface", () => {
	const { state, commit, first, board, issue } = workspace()
	const issued = issue("view", "edit", board.id)
	const device = crypto.randomUUID()
	const key = "view:" + board.id
	const reads = [{ key }, { key: "records:" + first.id }]
	const result = visitResult.parse(visit(state, { ...issued, device, reads }, commit))
	expect(result.catalog.map((entry) => entry.key)).toEqual([key])
	expect(result.contents.map((entry) => entry.key)).toEqual([key])
	expect(() => visit(state, { ...issued, device: crypto.randomUUID() }, commit)).toThrow(Denied)
	const peer = stateSchema.parse(structuredClone(state))
	const apply = function <T>(fn: (draft: State) => T) { return fn(peer) }
	const visitPeer = function (body: object) {
		return visit(peer, { device, invite: issued.invite, reads, ...body }, apply)
	}
	const write = {
		key, version: 1, operation: crypto.randomUUID(), source: first.data,
		mutation: { name: "self", op: "insert", values: { label: "Butter" } },
	}
	expect(visitPeer({ write }).contents[0]?.inputs[0]?.rows).toHaveLength(2)
	expect(visitPeer({ write }).contents[0]?.inputs[0]?.rows).toHaveLength(2)
	expect(() => visitPeer({ write: { ...write, key: "records:" + first.id } })).toThrow(Denied)
	expect(() => visitPeer({ edit: { operation: crypto.randomUUID(), action: { op: "rename", id: first.id, title: "No" } } })).toThrow(Denied)
	serveInvitations(peer, { op: "downgrade", id: issued.invite }, apply)
	expect(() => visitPeer({ write })).toThrow(Denied)
	expect(visitPeer({}).contents[0]?.inputs[0]?.writable).toBe(false)
	serveInvitations(peer, { op: "revoke", id: issued.invite }, apply)
	expect(visitPeer({}).catalog).toHaveLength(0)
})

test("automatic account association consumes anonymous proof and keeps conversations and owner actions opt-in", () => {
	const { state, commit, issue, fields, program } = workspace()
	state.items.push({ id: crypto.randomUUID(), kind: "task", title: "Private", updated: 1, status: "finished",
		life: { pinned: false }, messages: [{ role: "you", text: "Note" }], activity: ["private"], grant: "private" })
	const first = issue("workspace", "edit")
	const device = crypto.randomUUID()
	const initial = visit(state, { ...first, device }, commit)
	expect(initial.catalog.some((e) => e.kind === "chat")).toBe(false)
	const second = issue("workspace", "view", undefined, true)
	visit(state, { ...second, device }, commit)
	const account = crypto.randomUUID()
	const associated = visit(state, { device, invite: first.invite }, commit, account)
	expect(associated.associated).toBe(true)
	expect(associated.access).toHaveLength(2)
	expect(visit(state, { device, invite: first.invite }, commit).access).toHaveLength(0)
	const chat = associated.catalog.find((e) => e.kind === "chat")
	if (!chat) throw Error("Missing conversation")
	const remote = { device: crypto.randomUUID(), invite: second.invite, reads: [{ key: chat.key }] }
	const onOtherDevice = visit(state, remote, commit, account)
	expect(onOtherDevice.contents[0]?.messages).toEqual([{ role: "you", text: "Note" }])
	expect(JSON.stringify(onOtherDevice)).not.toContain("private")
	expect(visit(state, remote, commit, crypto.randomUUID()).access).toHaveLength(0)
	const create = { operation: crypto.randomUUID(), action: {
		op: "create", definition: { title: "New", program, fields, records: [{ label: "Shared" }] },
	} }
	visit(state, { ...remote, edit: create }, commit, account)
	visit(state, { ...remote, edit: create }, commit, account)
	expect(state.items.filter((item) => item.title === "New")).toHaveLength(1)
	expect(() => visit(state, { ...remote, edit: { operation: crypto.randomUUID(), action: { op: "delete", id: chat.id } } }, commit, account)).toThrow()
	expect(() => visit(state, { ...remote, edit: { operation: crypto.randomUUID(), action: { op: "run", prompt: "Do work" } } }, commit, account)).toThrow()
})

test("a stale replica cannot confirm revocation and expiring edits retain independent read access", () => {
	const { state, issue, commit, first } = workspace()
	const device = crypto.randomUUID()
	const read = issue("resource", "view", first.id)
	visit(state, { ...read, device }, commit)
	const until = Date.now() + 60_000
	const write = serveInvitations(state, {
		op: "issue", scope: "view", target: first.id, access: "edit", expires: until,
		conversations: false, name: "Editor",
	}, commit).issued
	if (!write) throw Error("Missing temporary grant")
	const behind = structuredClone(state)
	const claimed = visit(state, { device, invite: write.id, code: write.code }, commit)
	const view = claimed.catalog.find((entry) => entry.kind === "view")
	expect(view?.editUntil).toBe(until)
	expect(view?.readUntil).toBeGreaterThan(until)
	const verify = { device, invite: read.invite, knownAccess: claimed.access }
	expect(() => visit(behind, verify, (fn) => fn(behind))).toThrow(Denied)
	const expiring = state.invitations?.find((entry) => entry.id === write.id)
	if (!expiring) throw Error("Missing temporary grant")
	expiring.expires = Date.now() - 1
	const after = visit(state, verify, commit)
	expect(after.access).toEqual([read.invite])
	expect(after.catalog.find((entry) => entry.kind === "view")?.editUntil).toBe(0)
})

test("a peer that knows the claim but predates a shared item cannot erase it or reject its offline edit", () => {
	const { state, issue, commit, fields, program } = workspace()
	const identity = { device: crypto.randomUUID(), ...issue("workspace", "edit") }
	visit(state, identity, commit)
	const lagging = structuredClone(state)
	const laggingCommit = function <T>(fn: (draft: State) => T) { return fn(lagging) }
	const app = createApplication(state, { title: "New groceries", fields, records: [], program }, Date.now())
	const key = "view:" + app.id
	const current = { checkpoint: crypto.randomUUID(), recognizes: (id: string) => id === current.checkpoint }
	const stale = { checkpoint: crypto.randomUUID(), recognizes: () => false }
	const cached = visit(state, { ...identity, reads: [{ key }] }, commit, undefined, current)
	expect(cached.contents[0]?.key).toBe(key)
	const request = {
		device: identity.device, invite: identity.invite,
		checkpoint: cached.checkpoint, knownAccess: cached.access, reads: [{ key }],
	}
	const write = {
		key, version: 1, source: app.data, operation: crypto.randomUUID(),
		mutation: { op: "insert", name: "self", values: { label: "Pears" } },
	}
	expect(() => visit(lagging, request, laggingCommit, undefined, stale)).toThrow(MissingHistory)
	expect(() => visit(lagging, { ...request, write }, laggingCommit, undefined, stale)).toThrow(MissingHistory)
	const saved = visit(state, { ...request, write }, commit, undefined, current)
	expect(saved.contents[0]?.inputs[0]?.rows[0]?.values).toEqual({ label: "Pears" })
	// Seeing the previous checkpoint proves the disappearance is a deletion.
	state.items = state.items.filter((item) => item.id !== app.id && item.id !== app.data)
	expect(visit(state, request, commit, undefined, current).catalog.some((entry) => entry.key === key)).toBe(false)
	// Explicitly revoked access is authoritative even before the data catches up.
	serveInvitations(lagging, { op: "revoke", id: identity.invite }, laggingCommit)
	expect(visit(lagging, request, laggingCommit, undefined, stale).access).toEqual([])
})
