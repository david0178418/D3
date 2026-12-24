import { expect, spyOn, test } from "bun:test"
import * as agent from "../src/agent"
import { sourceRows } from "../src/bindings"
import { applyRecordPrompt, recordPrompt } from "../src/record-prompt"
import { promptResult } from "../src/record-selection"
import { writeSource } from "../src/records"
import { sampleView, type Resource, type State } from "../src/shared"

const workspace = function () {
	const list: Resource = {
		id: crypto.randomUUID(),
		title: "List",
		kind: "resource",
		history: [sampleView("list")],
		fixed: false,
		updated: 1,
		life: { pinned: false },
	}
	const state: State = {
		items: [list],
		shares: [],
		devices: [],
		presets: [],
		detailed: false,
		policy: { archiveDays: 0 },
	}
	const host = {
		revision: "initial",
		providerSession: crypto.randomUUID(),
		current: () => state,
		commit: <T>(change: (draft: State) => T) => change(state),
		signal: new AbortController().signal,
	}
	const request = {
		id: list.id,
		prompt: "Mark dairy items done.",
		model: "local",
		mode: "edit",
		revision: host.revision,
		providerSession: host.providerSession,
	}
	return { host, request, state, list }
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
	const { host, request, state, list } = workspace()
	using model = spyOn(agent, "askModel").mockResolvedValue(answer)
	const { selection } = promptResult.parse(await recordPrompt(request, host))
	if (!selection) throw Error("Missing proposal")
	const [milk] = sourceRows(list)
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
	const other = competing.items[0]
	if (other?.kind !== "resource") throw Error("Missing list")
	writeSource(other, crypto.randomUUID(), { ...target, values: { done: true } }, 4, "manual")
	expect(() => applyRecordPrompt(competing, selection, Date.now())).toThrow("changed")
	expect(() =>
		applyRecordPrompt(state, { ...selection, edits: selection.edits.slice(1) }, Date.now()),
	).toThrow()
	list.fixed = true
	expect(() => applyRecordPrompt(state, selection, Date.now())).toThrow("read-only")
	list.fixed = false

	applyRecordPrompt(state, selection, Date.now())
	const after = structuredClone(state)
	applyRecordPrompt(state, selection, Date.now() + 3_600_000)
	expect(state).toEqual(after)
	expect(sourceRows(list).map(({ values }) => [values.label, values.done])).toEqual([
		["Whole milk", true],
		["Butter", true],
		["Pears", false],
		["Coffee", false],
		["Yogurt", false],
	])
	expect(model).toHaveBeenCalledTimes(1)
})

test("stale approvals never reach inference, queries reject writes, and edits reject invented fields and types", async () => {
	const { host, request, list } = workspace()
	using model = spyOn(agent, "askModel").mockResolvedValue(answer)
	await expect(recordPrompt({ ...request, providerSession: crypto.randomUUID() }, host)).rejects.toThrow(
		"Review",
	)
	list.fixed = true
	await expect(recordPrompt(request, host)).rejects.toThrow("read-only")
	expect(model).not.toHaveBeenCalled()
	await expect(recordPrompt({ ...request, mode: "query" }, host)).rejects.toThrow("read-only")
	expect(list.rowHistory).toBeUndefined()
	list.fixed = false
	for (const change of [
		{ field: "extra", value: true },
		{ field: "done", value: 1 },
	]) {
		model.mockResolvedValue({ ...answer, updates: [{ record: 1, changes: [change] }] })
		await expect(recordPrompt(request, host)).rejects.toThrow("invalid")
	}
	expect(list.history).toHaveLength(1)
})
