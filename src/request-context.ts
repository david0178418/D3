import { canBind, canEdit, Denied, records, viewSource } from "./bindings"
import { referenceTo, resolveView } from "./resource-views"
import type { Item, Task } from "./shared"
import type { RequestContext } from "./request-schema"
import type { Field, Values } from "./applications"
import type { History } from "./conversation"
import { modelFiles, type Attachment } from "./files"

export const requestView = function (items: Item[], id?: string) {
	const item = items.find((i) => i.id === id)
	if (item?.kind !== "application") return
	return resolveView(items, referenceTo(item))
}

// Only the latest selection (including an explicit empty one) or a newer
// result belongs in the next composer. These IDs never authorize records.
export const currentContexts = function (task: Pick<Task, "messages" | "source">): string[] {
	const selection = task.messages.findLast(m => m.resource || (m.role === "you" && m.contexts !== undefined))
	if (selection?.role === "you" && selection.contexts) return [...selection.contexts]
	const id = selection?.resource ?? task.source
	return id ? [id] : []
}

export const currentContext = function (task: Pick<Task, "messages" | "source">) {
	return currentContexts(task)[0]
}

// Replace relationship IDs with local ordinals. Neither persistent identities
// nor values from connected apps are part of an ordinary conversation.
export const contextData = function (items: Item[], ref: RequestContext) {
	const view = requestView(items, ref.id)
	if (!view || view.history.length !== ref.version) throw new Denied("This view changed or is unavailable.")
	const id = referenceTo(view).resourceId
	const root = items.find(i => i.id === id)
	const source = viewSource(items, id)
	if (source && !canBind(source)) throw new Denied("Access to this app ended.")
	const title = root?.title
	const base = {
		title, view: view.id !== id ? view.title : "Default view",
		editable: !!source && canEdit(source),
		canRevise: !view.received,
	}
	if (!source || !ref.records) return base
	const groups = [{ name: "self", fields: source.fields }, ...source.collections ?? []]
	const shape = (fields: Field[]) => fields.map(({ name, type, optional, references }) => ({ name, type, optional, references }))
	const rows = records(source)
	const numbers = new Map(rows.map((row, i) => [row.id, i + 1]))
	const identities = new Set(items.map(item => item.id))
	return {
		...base,
		collections: groups.map(({ name, fields }) => ({ name, fields: shape(fields) })),
		records: rows.map(({ collection = "self", values }, i) => {
			const fields = groups.find(g => g.name === collection)?.fields
			const visible: Values = {}
			for (const [key, value] of Object.entries(values)) {
				if (fields?.some(f => f.name === key && f.references) && typeof value === "string") {
					const number = numbers.get(value)
					if (number) visible[key] = number
				} else if (typeof value !== "string" || !identities.has(value)) visible[key] = value
			}
			return { record: i + 1, collection, values: visible }
		}),
	}
}
export type AppContext = ReturnType<typeof contextData>
export type ConversationInput = {
	prompt: string
	apps?: { input: AppContext }[]
	history?: History
	createApp?: boolean
	revisionTarget?: string
}

// The review and the host measure the same serialized text, including JSON
// escaping. Image bytes travel separately and have their own upload limit.
export const conversationPayload = function (
	{ prompt, apps = [], history, createApp, revisionTarget }: ConversationInput, attachments?: Attachment[],
) {
	const files = attachments && modelFiles(attachments)
	const content = JSON.stringify({
		history, revisionAvailable: !!revisionTarget, createApp,
		apps: apps.map(({ input }, i) => ({ number: i + 1, ...input })),
		attachments: files?.attachments, request: prompt,
	})
	if (new TextEncoder().encode(content).length > 32_000)
		throw new Denied("The request and its context exceed 32 KB. Include fewer entries or text files, or start a new conversation.")
	return { content, images: files?.images }
}
