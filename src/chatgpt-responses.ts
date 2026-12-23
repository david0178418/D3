import { createParser } from "eventsource-parser"
import { z } from "zod"

// Only curated errors may reach task history. Provider bodies can contain
// parts of the owner's request, credentials or untrusted model output.
export class ChatGPTError extends Error {}

export class PlanLimit extends ChatGPTError {}

const failure = function (status: number, code?: string, id?: string | null) {
	const reference = id && /^[a-zA-Z0-9_-]{1,128}$/.test(id) ? " Request ID " + id : ""
	if (code === "subscription_sharing_usage_limit_exceeded")
		return new PlanLimit("ChatGPT requests paused. Check app and plan limits in ChatGPT Settings → Usage, then select a model again on the desktop.")
	if (status === 429) return new ChatGPTError("ChatGPT is rate limiting requests. Try again later.")
	if (code === "subscription_sharing_invalid_user" || status === 401)
		return new ChatGPTError("ChatGPT could not verify this session. Check the account and plan permission on the desktop." + reference)
	if (status === 403 || code === "subscription_sharing_user_not_eligible")
		return new ChatGPTError("ChatGPT plan access denied. Check your account, workspace permissions and plan consent.")
	if (status === 400 || status === 404 || code === "subscription_sharing_unsupported_capability")
		return new ChatGPTError("ChatGPT rejected this model or request. Refresh models and check your selection.")
	return new ChatGPTError("ChatGPT is unavailable. Try again later.")
}

const providerError = z.object({ code: z.string().nullish() })
export const request = async function (token: string, signal: AbortSignal, body?: object) {
	signal.throwIfAborted()
	const response = await fetch("https://api.openai.com/v1/" + (body ? "responses" : "models"), {
		method: body ? "POST" : "GET",
		headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
		body: body && JSON.stringify(body),
		redirect: "error",
		signal,
	}).catch(() => { throw failure(503) })
	if (!response.ok) {
		const result = z.object({ error: providerError }).safeParse(await response.json().catch(() => null))
		throw failure(response.status, result.data?.error.code ?? undefined, response.headers.get("x-request-id"))
	}
	return response
}

const output = z.object({
	type: z.literal("message"),
	role: z.literal("assistant"),
	phase: z.enum(["commentary", "final_answer"]).nullish(),
	content: z.array(z.object({ type: z.literal("output_text"), text: z.string() })).min(1),
})
const completed = z.object({
	status: z.literal("completed"),
	output: z.array(z.union([output, z.object({ type: z.literal("reasoning") })])),
})
const event = z.object({
	type: z.string(),
	code: z.string().nullish(),
	response: z.object({ error: providerError.nullish() }).passthrough().optional(),
})

// Consume only the final snapshot. Deltas, including syntactically complete
// JSON, must never commit a partial reply after cancellation or disconnection.
export const readReply = async function (response: Response, signal: AbortSignal): Promise<unknown> {
	if (!response.body || !response.headers.get("content-type")?.startsWith("text/event-stream"))
		throw new ChatGPTError("ChatGPT did not return a response stream.")
	let answer: string | undefined
	const parser = createParser({
		maxBufferSize: 4_000_000,
		onEvent({ data }) {
			if (data === "[DONE]") return
			const item = event.parse(JSON.parse(data))
			if (item.type === "error" || item.type === "response.failed")
				throw failure(0, item.response?.error?.code ?? item.code ?? undefined, response.headers.get("x-request-id"))
			if (item.type === "response.incomplete" || item.type === "response.refusal.done")
				throw new ChatGPTError("ChatGPT declined or could not complete the request. Revise it and try again.")
			if (item.type !== "response.completed") return
			answer = completed.parse(item.response).output.flatMap((part) =>
				part.type === "message" && part.phase !== "commentary" ? part.content.map((text) => text.text) : [],
			).join("")
		},
	})
	const decoder = new TextDecoder()
	let size = 0
	for await (const chunk of response.body) {
		signal.throwIfAborted()
		size += chunk.byteLength
		if (size > 16_000_000) throw new ChatGPTError("ChatGPT response too large. Try a smaller request.")
		parser.feed(decoder.decode(chunk, { stream: true }))
		if (answer !== undefined) return JSON.parse(answer)
	}
	throw new ChatGPTError("ChatGPT stopped before completing the response. No partial result was applied.")
}
