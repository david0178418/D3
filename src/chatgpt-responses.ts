import { previewStream, type Preview } from "./chatgpt-progress"
import { createParser } from "eventsource-parser"
import { z } from "zod"

// Only curated errors may reach task history. Provider bodies can contain
// parts of the owner's request, credentials or untrusted model output.
export class ChatGPTError extends Error {}

export class PlanLimit extends ChatGPTError {}

const requestId = function (response: Response) {
	return response.headers.get("x-request-id") ?? response.headers.get("x-oai-request-id")
}

const requestReference = function (id?: string | null) {
	return id && /^[a-zA-Z0-9_-]{1,128}$/.test(id) ? " Request ID " + id : ""
}

const failure = function (status: number, code?: string, id?: string | null) {
	if (code === "subscription_sharing_usage_limit_exceeded")
		return new PlanLimit("ChatGPT requests paused. Check app and plan limits in ChatGPT Settings → Usage, then select a model again on the desktop.")
	if (status === 429) return new ChatGPTError("ChatGPT is rate limiting requests. Try again later.")
	if (code === "subscription_sharing_invalid_user" || status === 401)
		return new ChatGPTError("ChatGPT could not verify this session. Check the account and plan permission on the desktop." + requestReference(id))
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
		throw failure(response.status, result.data?.error.code ?? undefined, requestId(response))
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

// Commit only the final snapshot. Deltas, including syntactically complete
// JSON, must never commit a partial reply after cancellation or disconnection.
export const readReply = async function (response: Response, signal: AbortSignal, preview?: Preview): Promise<unknown> {
	const contentType = response.headers.get("content-type")
	const mediaType = contentType?.split(";", 1)[0]?.trim().toLowerCase()
	// Some plan responses omit Content-Type. Require the same completed SSE event below.
	if (!response.body || (contentType !== null && mediaType !== "text/event-stream")) {
		// Only known media types are safe to include in conversation history.
		const type = !mediaType ? "missing" : [
			"text/event-stream", "application/json", "application/problem+json", "text/html", "text/plain", "application/octet-stream",
		].includes(mediaType) ? mediaType : "other"
		const details = `HTTP ${response.status}, Content-Type ${type}, body ${response.body ? "present" : "missing"}`
		throw new ChatGPTError(`ChatGPT did not return a response stream. ${details}.` + requestReference(requestId(response)))
	}
	let answer: string | undefined
	const update = preview && previewStream(preview)
	const parser = createParser({
		maxBufferSize: 4_000_000,
		onEvent({ data }) {
			if (data === "[DONE]" || signal.aborted) return
			const raw: unknown = JSON.parse(data)
			const item = event.parse(raw)
			if (answer === undefined) update?.(item.type, raw)
			if (item.type === "error" || item.type === "response.failed")
				throw failure(0, item.response?.error?.code ?? item.code ?? undefined, requestId(response))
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
		signal.throwIfAborted()
		if (answer !== undefined) return JSON.parse(answer)
	}
	throw new ChatGPTError("ChatGPT stopped before completing the response. No partial result was applied.")
}
