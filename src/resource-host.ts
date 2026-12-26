import { canEdit, Denied, resourceSource, sourceFields, sourceRows } from "./bindings"
import { defaultView } from "./resource-views"
import { directFrame } from "./grants"
import { indexView, RecordConflict, writeSource } from "./records"
import { exchange, type ExchangeResult } from "./resource-protocol"
import { latest, type Share, type State } from "./shared"
import { digest } from "./storage"

export const grantResource = function (state: State, share: Share) {
	const root = state.items.find((item) => item.id === share.item)
	const source = resourceSource(state.items, share.item)
	if (
		!share.access ||
		!share.recipient ||
		(root?.kind !== "application" && root?.kind !== "resource") ||
		defaultView(state.items, root).history.length !== share.version ||
		(root.kind === "application" && root.received) ||
		(share.access === "edit" && !canEdit(source))
	)
		throw new Denied("Check the resource and access level before sharing.")
	if (source.kind === "resource" && !source.rowHistory) indexView(source)
}

// Retain only enough information to authenticate loss of access. An unknown
// invitation, bad code or proxy error must never erase another workspace.
export const endShare = function (state: State, share: Share, reason: "expired" | "revoked" | "deleted") {
	if (share.mode !== "resource") return
	state.endedShares ??= []
	state.endedShares.push({ id: share.id, codeHash: share.codeHash, reason })
}

export const serveResource = function (
	state: State,
	input: unknown,
	now: number,
	commit: <T>(change: (draft: State) => T) => T,
	includeViews = false,
): ExchangeResult {
	const { id, code, write, seen } = exchange.parse(input)
	const codeHash = digest(code)
	const share = state.shares.find((s) => s.id === id && s.codeHash === codeHash && s.mode === "resource")
	if (!share?.access) {
		const ended = state.endedShares?.find((s) => s.id === id && s.codeHash === codeHash)
		if (ended) return { status: "ended", reason: ended.reason, id }
		throw new Denied("Check the resource invitation and code.")
	}
	if (share.expires <= now) return { status: "ended", reason: "expired", id }
	const frame = directFrame(state.items, share)
	const source = resourceSource(state.items, share.item)
	if (write && share.access === "edit") {
		const { operation, mutation, bases } = write
		if (mutation.name !== "self") throw new Denied("Only the shared records can be edited.")
		try {
			const row = commit((draft) =>
				writeSource(resourceSource(draft.items, share.item), operation, mutation, now, id, bases),
			)
			return { status: "saved", operation, row }
		} catch (e) {
			if (e instanceof RecordConflict) return { status: "conflict", latest: e.latest, fields: e.fields }
			if (e instanceof Denied) return { status: "conflict", rejected: e.message, fields: [] }
			throw e
		}
	}
	const builtin = source.kind === "resource" ? latest(source).kind : undefined
	if (builtin === "compare") throw new Denied("This resource is unavailable.")
	const snapshot = {
		...(includeViews && { resourceId: share.item, viewId: frame.path[0]?.id, embeds: frame.embeds }),
		title: frame.title,
		program: frame.program,
		missing: frame.missing,
		builtin,
		fields: sourceFields(source),
		rows: sourceRows(source),
		access: share.access,
		expires: share.expires,
	}
	const token = digest(JSON.stringify(snapshot))
	if (token === seen) return { status: "unchanged" }
	return { status: "active", ...snapshot, seen: token }
}
