import { createHash } from "node:crypto"
import { z } from "zod"
import { records } from "./bindings"
import { resolveEmbedded } from "./resource-views"
import { closure, homeIds, type Index } from "./selective-cache"
import { latest, resolveResource, subjects, type Item, type Workspace } from "./shared"

const selection = z.object({
	want: z.array(z.uuid()),
	opened: z.array(z.uuid()).optional(),
	known: z.record(z.uuid(), z.string().length(64)).optional(),
})

const catalog = function (items: Item[]): Index {
	const byId = new Map(items.map((item) => [item.id, item]))
	const attached = new Set<string>()
	for (const item of items)
		if (item.kind === "application" && !item.personalFor && item.data) attached.add(item.data)
	return items.map((item) => {
		const { id, title, kind, life, updated } = item
		const dependencies = new Set<string>()
		const add = function (target?: string) {
			if (target && target !== id && byId.has(target)) dependencies.add(target)
		}
		const source = item.kind === "application" && item.data ? byId.get(item.data) : item
		const replica = source?.kind === "data" ? source.replica : undefined
		if (item.kind === "live") add(item.source)
		if (item.kind === "task") {
			add(item.source)
			add(item.proposal?.app)
			for (const ref of item.proposal?.additions ?? []) if (ref.access !== "model") add(ref.id)
			for (const message of item.messages) add(message.resource)
		}
		if (item.kind === "resource" || item.kind === "application") {
			if (item.temporary) add(item.task)
			add(item.defaultView)
		}
		if (item.kind === "application") {
			add(item.data)
			add(item.personalFor)
			for (const ref of item.bindings) if (ref.access !== "model") add(ref.id)
			for (const embed of item.upstream?.embeds ?? []) add(resolveEmbedded(items, item, embed.target)?.id)
			// Only live placements count. Resolve a received view in the
			// sender's namespace, just as the frame host does.
			if (source?.kind === "data" && source.fields.some((field) => field.name === "resourceId")) {
				for (const {
					values: { resourceId, viewId },
				} of records(source)) {
					if (typeof resourceId !== "string" || typeof viewId !== "string") continue
					add(resolveEmbedded(items, item, { resourceId, viewId })?.id)
				}
			}
		}
		const content = resolveResource(items, item)
		const hidden =
			(kind === "data" && attached.has(id)) ||
			(item.kind === "application" && !!item.personalFor) ||
			("temporary" in item && !!item.temporary)
		return {
			id,
			title,
			kind,
			contentKind: content && latest(content).kind,
			life,
			updated,
			hidden,
			dependencies: [...dependencies],
			personalFor: item.kind === "application" ? item.personalFor : undefined,
			expires: replica?.expires,
			received: replica ? true : undefined,
		}
	})
}

// Called only after owner authorization and device-specific Home selection.
// Direct desktop API clients without a selection keep the full response.
export const selectiveWorkspace = function (w: Workspace, body: unknown) {
	const { selective } = z.object({ selective: selection.optional() }).parse(body)
	if (!selective) return w
	// Supply retention facts from the same complete revision as the index.
	// No conversation content or attachments are needed to review timers.
	const facts = new Map(subjects(w, Date.now()).map(({ id, pending, shared, running, requires }) =>
		[id, { pending, shared, running, requires }]))
	const index = catalog(w.items).map(row => ({ ...row, retention: facts.get(row.id) }))
	const wanted = closure(index, [...homeIds(w), ...selective.want], selective.opened)
	const versions: Record<string, string> = {}
	const items: Item[] = []
	for (const item of w.items) {
		if (!wanted.has(item.id)) continue
		const value =
			item.kind === "resource"
				? { ...item, receipts: undefined }
				: item.kind === "data"
					? { ...item, receipts: [] }
					: item
		const version = createHash("sha256").update(JSON.stringify(value)).digest("hex")
		versions[item.id] = version
		if (selective.known?.[item.id] !== version) items.push(value)
	}
	return {
		...w,
		shares: w.shares.map(({ snapshot, ...share }) => share),
		items,
		index,
		versions,
	}
}
