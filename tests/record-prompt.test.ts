import { expect, spyOn, test } from "bun:test"
import * as agent from "../src/agent"
import { createApplication } from "../src/app-domain"
import { records, resourceSource } from "../src/bindings"
import { applyRecordPrompt, recordPrompt } from "../src/record-prompt"
import { promptResult } from "../src/record-selection"
import { writeSource } from "../src/records"
import type { State } from "../src/shared"

const workspace = function () {
	const state: State = {
		items: [],
		shares: [],
		devices: [],
		presets: [],
		detailed: false,
		policy: { archiveDays: 0 },
	}
	const app = createApplication(state, {
		title: "Groceries", program: { html: "", css: "", js: "d3.read('self')" },
		fields: [{ name: "label", type: "string" }, { name: "group", type: "string" }, { name: "done", type: "boolean" }],
		records: [
			{ label: "Milk", group: "Dairy", done: false },
			{ label: "Butter", group: "Dairy", done: false },
			{ label: "Pears", group: "Produce", done: false },
			{ label: "Coffee", group: "", done: false },
		],
	}, 1)
	const list = resourceSource(state.items, app.id)
	const readOnly = function (enabled: boolean) {
		app.received = enabled ? true : undefined
		list.replica = enabled ? {
			access: "read", online: true, expires: Date.now() + 60_000, pending: [], versions: [], clock: 1,
		} : undefined
	}
	const host = {
		revision: "initial",
		providerSession: crypto.randomUUID(),
		current: () => state,
		signal: new AbortController().signal,
	}
	const request = {
		id: app.id,
		prompt: "Mark dairy items done.",
		model: "local",
		mode: "edit",
		revision: host.revision,
		providerSession: host.providerSession,
	}
	return { host, request, state, list, readOnly }
}
const answer = {
	reply: "Two dairy items.",
	updates: [
		{
			record: 1,
			changes: [
				{ field: "done", value: true },
				{ field: "label", value: "Milk" },
			],
		},
		{ record: 2, changes: [{ field: "done", value: true }] },
	],
	inserts: [],
	removals: [],
}

test("late matches stay untouched across approved bulk edits, independent edits and lost confirmations", async () => {
	const { host, request, state, list, readOnly } = workspace()
	using model = spyOn(agent, "askModel").mockResolvedValue(answer)
	const { selection } = promptResult.parse(await recordPrompt(request, host))
	if (!selection) throw Error("Missing proposal")
	const [milk] = records(list)
	if (!milk) throw Error("Missing item")
	writeSource(
		list,
		crypto.randomUUID(),
		{
			op: "insert",
			name: "self",
			values: { label: "Yogurt", group: "Dairy", done: false },
		},
		2,
		"manual",
	)
	const target = { op: "update", id: milk.id, version: milk.version, name: "self" } as const
	writeSource(list, crypto.randomUUID(), { ...target, values: { label: "Whole milk" } }, 3, "manual")

	const competing = structuredClone(state)
	const other = resourceSource(competing.items, request.id)
	writeSource(other, crypto.randomUUID(), { ...target, values: { done: true } }, 4, "manual")
	expect(() => applyRecordPrompt(competing, selection, Date.now())).toThrow("changed")
	expect(() =>
		applyRecordPrompt(state, { ...selection, edits: selection.edits.slice(1) }, Date.now()),
	).toThrow()
	readOnly(true)
	expect(() => applyRecordPrompt(state, selection, Date.now())).toThrow("read-only")
	readOnly(false)

	applyRecordPrompt(state, selection, Date.now())
	const after = structuredClone(state)
	applyRecordPrompt(state, selection, Date.now() + 3_600_000)
	expect(state).toEqual(after)
	expect(records(list).map(({ values }) => [values.label, values.done])).toEqual([
		["Whole milk", true],
		["Butter", true],
		["Pears", false],
		["Coffee", false],
		["Yogurt", false],
	])
	expect(model).toHaveBeenCalledTimes(1)
})

test("stale approvals never reach inference, queries reject writes, and edits reject invented fields and types", async () => {
	const { host, request, list, readOnly } = workspace()
	using model = spyOn(agent, "askModel").mockResolvedValue(answer)
	await expect(recordPrompt({ ...request, providerSession: crypto.randomUUID() }, host)).rejects.toThrow(
		"Review",
	)
	readOnly(true)
	await expect(recordPrompt(request, host)).rejects.toThrow("read-only")
	expect(model).not.toHaveBeenCalled()
	await expect(recordPrompt({ ...request, mode: "query" }, host)).rejects.toThrow("read-only")
	expect(list.receipts).toHaveLength(0)
	readOnly(false)
	for (const change of [
		{ field: "extra", value: true },
		{ field: "done", value: 1 },
	]) {
		model.mockResolvedValue({ ...answer, updates: [{ record: 1, changes: [change] }] })
		await expect(recordPrompt(request, host)).rejects.toThrow("invalid")
	}
	expect(list.history).toHaveLength(1)
})
