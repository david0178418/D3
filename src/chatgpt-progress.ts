import { JSONParser } from "@streamparser/json"
import { z } from "zod"

export type ModelProgress = { kind: "reply" | "commentary" | "progress"; text: string }
export type Preview = {
	kind: "view" | "program" | "chat" | "side"
	progress: (event: ModelProgress) => void
}

const message = z.object({
	item: z.object({
		type: z.literal("message"), role: z.literal("assistant"), id: z.string().min(1),
		phase: z.enum(["commentary", "final_answer"]).nullish(),
	}),
})
const commentary = message.shape.item.extend({
	phase: z.literal("commentary"),
	content: z.array(z.object({ type: z.literal("output_text"), text: z.string() })),
})
const chunk = z.object({ item_id: z.string(), delta: z.string() })
const ordinary = z.object({ steps: z.tuple([]), python: z.never().optional(), recover: z.literal(false).optional() })

// Only the conversation's top-level reply can become a text preview. For builds,
// report what is arriving without exposing source, generated records or JSON.
const structured = function ({ kind, progress }: Preview) {
	const parser = new JSONParser({
		paths: kind === "view" || kind === "side" ? ["$.reply"] : ["$.program.html", "$.program.css", "$.program.js"],
		emitPartialTokens: true, emitPartialValues: true,
	})
	parser.onValue = ({ key, value, parent }) => {
		if (typeof value !== "string" || !value) return
		if (key === "reply" && (kind === "side" || ordinary.safeParse(parent).success))
			progress({ kind: "reply", text: value.slice(0, kind === "side" ? 8000 : 4000) })
		if (key === "html" || key === "css" || key === "js") {
			const label = { html: "Writing the layout", css: "Styling the app", js: "Writing app behavior" }[key]
			const amount = value.length === 1 ? "1 character" : value.length.toLocaleString() + " characters"
			progress({ kind: "progress", text: label + " · " + amount })
		}
	}
	return parser
}

// Track the assistant item explicitly. Reasoning, tools, refusals and unknown
// events never become visible text. Preview parsing cannot decide the result.
export const previewStream = function (preview: Preview) {
	let current: { id: string; commentary: string } | { id: string; parser: JSONParser } | undefined
	return function (type: string, data: unknown) {
		if (type === "response.output_item.added") {
			const item = message.safeParse(data).data?.item
			current = undefined
			if (!item) return
			if (item.phase === "commentary") current = { id: item.id, commentary: "" }
			else if (preview.kind !== "chat") current = { id: item.id, parser: structured(preview) }
			return
		}
		// Some streams identify commentary only on the completed message.
		if (type === "response.output_item.done") {
			const item = z.object({ item: commentary }).safeParse(data).data?.item
			if (item) preview.progress({ kind: "commentary", text: item.content.map(part => part.text).join("").slice(0, 4000) })
			current = undefined
			return
		}
		if (type !== "response.output_text.delta" || !current) return
		const part = chunk.safeParse(data).data
		if (!part || part.item_id !== current.id) return
		if ("commentary" in current) {
			current.commentary = (current.commentary + part.delta).slice(0, 4000)
			preview.progress({ kind: "commentary", text: current.commentary })
			return
		}
		try {
			current.parser.write(part.delta)
		} catch {
			current = undefined
		}
	}
}
