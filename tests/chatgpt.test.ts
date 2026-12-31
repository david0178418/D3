import { expect, test } from "bun:test"
import { planModels, restorePlan, updatePlan } from "../src/chatgpt-models"
import { PlanLimit, readReply } from "../src/chatgpt-responses"
import { modelSelection, visibleMenu } from "../src/providers"

test("plan defaults respect account visibility and advertised effort, including on older caches", () => {
	const models = planModels([
		{ slug: "gpt-6.2-sol", display_name: "Sol", visibility: "hide" },
		{ slug: "other", display_name: "Other", visibility: "list" },
		{ slug: "limited", display_name: "Limited", visibility: "list",
			supported_reasoning_levels: [{ effort: "low" }, { effort: "medium" }] },
	])
	const initial = updatePlan({ clientId: "personal", models: [] }, models)
	expect(initial.selected).toBe("limited")
	expect(initial.effort).toBe("medium")
	expect(modelSelection(models, "limited", "high")).toBeUndefined()
	expect(modelSelection(models, "gpt-6.2-sol")).toBeUndefined()
	expect(modelSelection(models, "other")?.effort).toBeUndefined()
	const legacy = [{ slug: "gpt-6.3-astra", name: "Astra" }, { slug: "gpt-6.2-sol", name: "Sol" }]
	const plan = restorePlan({ clientId: "work", models: legacy })
	expect(plan.selected).toBe("gpt-6.2-sol")
	expect(plan.effort).toBe("medium")
	expect(visibleMenu(plan, false).models).toEqual(legacy.slice(1))
})

test("a catalog refresh cannot resume a paused plan or replace a reviewed model or effort", () => {
	const models = planModels([
		{ slug: "gpt-6.2-sol", display_name: "Sol", visibility: "list" },
		{ slug: "gpt-6-luna", display_name: "Luna", visibility: "list" },
	])
	const saved = { clientId: "work", models, selected: "gpt-6-luna", effort: "high" } as const
	expect(updatePlan(saved, models)).toMatchObject({ selected: "gpt-6-luna", effort: "high" })
	expect(updatePlan({ ...saved, paused: true }, models).selected).toBeUndefined()
	const removed = updatePlan(saved, models.slice(0, 1))
	expect(removed.selected).toBeUndefined()
	expect(restorePlan(updatePlan(removed, models)).selected).toBeUndefined()
	expect(updatePlan(saved, models.map(model => ({ ...model, efforts: ["low"] }))).selected).toBeUndefined()
})

const stream = function (...events: object[]) {
	const body = events.map((item) => "data: " + JSON.stringify(item) + "\n\n").join("")
	return new Response(body, { headers: { "Content-Type": "text/event-stream" } })
}
const signal = new AbortController().signal
const delta = { type: "response.output_text.delta", delta: '{"reply":"partial"}' }

test("an interrupted ChatGPT stream cannot apply partial JSON or conceal a plan limit", async () => {
	await expect(readReply(stream(delta), signal)).rejects.toThrow("stopped before completing")
	const failed = {
		type: "response.failed",
		response: { error: { code: "subscription_sharing_usage_limit_exceeded" } },
	}
	await expect(readReply(stream(delta, failed), signal)).rejects.toThrow(PlanLimit)
})

test("only the completed assistant answer can supply a ChatGPT result", async () => {
	const message = function (phase: string, text: string) {
		return { type: "message", role: "assistant", phase, content: [{ type: "output_text", text }] }
	}
	const output = [
		message("commentary", "Preparing your application."),
		message("final_answer", '{"reply":"finished"}'),
	]
	const result = { type: "response.completed", response: { status: "completed", output } }
	expect(await readReply(stream(delta, result), signal)).toEqual({ reply: "finished" })
	// The ChatGPT plan endpoint can send SSE without a Content-Type.
	const untyped = new Response(stream(delta, result).body)
	expect(await readReply(untyped, signal)).toEqual({ reply: "finished" })
	await expect(readReply(new Response(stream(delta).body), signal)).rejects.toThrow("stopped before completing")
	const mislabeled = new Response(stream(result).body, { headers: { "Content-Type": "application/json" } })
	await expect(readReply(mislabeled, signal)).rejects.toThrow("Content-Type application/json")
	await expect(readReply(stream(result), AbortSignal.abort())).rejects.toThrow()
})

test("live ChatGPT previews isolate commentary and ordinary replies from actions, reasoning and app source", async () => {
	const added = function (id: string, phase?: string) {
		return { type: "response.output_item.added", item: { type: "message", role: "assistant", id, phase } }
	}
	const text = function (item_id: string, delta: string) {
		return { type: "response.output_text.delta", item_id, delta }
	}
	const seen: { kind: string; text: string }[] = []
	const progress = function (event: { kind: string; text: string }) { seen.push(event) }
	await expect(readReply(stream(
		added("update", "commentary"),
		{ type: "response.reasoning_text.delta", item_id: "update", delta: "private" },
		text("update", "Checking the list."),
		added("action", "final_answer"),
		text("update", "wrong message"),
		text("action", '{"steps":[{"kind":"create"}],"reply":"Created"}'),
		added("answer"),
		text("answer", '{"steps":[],"reply":"First'),
		text("answer", '\\nsecond"}'),
	), signal, { kind: "view", progress })).rejects.toThrow("stopped before completing")
	expect(seen).toEqual([
		{ kind: "commentary", text: "Checking the list." },
		{ kind: "reply", text: "First" },
		{ kind: "reply", text: "First\nsecond" },
	])
	seen.length = 0
	await expect(readReply(stream(
		added("app"),
		text("app", '{"reply":"Finished","rows":[["secret"]],"program":{"js":"private source'),
	), signal, { kind: "program", progress })).rejects.toThrow("stopped before completing")
	expect(seen).toEqual([{ kind: "progress", text: "Writing app behavior · 14 characters" }])
})
