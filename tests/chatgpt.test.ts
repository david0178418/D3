import { expect, test } from "bun:test"
import { PlanLimit, readReply } from "../src/chatgpt-responses"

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
	await expect(readReply(stream(result), AbortSignal.abort())).rejects.toThrow()
})
