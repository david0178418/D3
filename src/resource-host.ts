import { canEdit, Denied, resourceSource, records } from "./bindings"
import { defaultView } from "./resource-views"
import { directFrame } from "./grants"
import { RecordConflict } from "./records"
import { ChooseDestination } from "./delivery"
import { deliverRecord } from "./deliver-record"
import { layoutDefinition } from "./layout-data"
import { exchange, type ExchangeResult } from "./resource-protocol"
import type { Share, State } from "./shared"
import { digest } from "./storage"

export const grantResource = function (state: State, share: Share) {
	const root = state.items.find((item) => item.id === share.item)
	const source = resourceSource(state.items, share.item)
	if (
		!share.access ||
		!share.recipient ||
		root?.kind !== "application" ||
		defaultView(state.items, root).history.length !== share.version ||
		root.received ||
		(share.access === "edit" && !canEdit(source))
	)
		throw new Denied("Check the item and access level before sharing.")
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
		throw new Denied("Check the invitation and code.")
	}
	if (share.expires <= now) return { status: "ended", reason: "expired", id }
	const frame = directFrame(state.items, share)
	const source = resourceSource(state.items, share.item)
	if (write && share.access === "edit") {
		const { operation, mutation } = write
		if (mutation.name !== "self" && !source.collections?.some((c) => c.name === mutation.name))
			throw new Denied("Only the shared records can be edited.")
		try {
			const row = commit((draft) =>
				deliverRecord(resourceSource(draft.items, share.item), write, now, id),
			)
			return { status: "saved", operation, row }
		} catch (e) {
			if (e instanceof ChooseDestination)
				return { status: "conflict", rejected: e.message, destinations: e.destinations, fields: [] }
			if (e instanceof RecordConflict) return { status: "conflict", latest: e.latest, fields: e.fields }
			if (e instanceof Denied) return { status: "conflict", rejected: e.message, fields: [] }
			throw e
		}
	}
	const first = source.definitions?.[0]
	const view = state.items.find((i) => i.id === frame.path[0]?.id)
	const snapshot = {
		...(includeViews && { resourceId: share.item, viewId: frame.path[0]?.id, embeds: frame.embeds }),
		title: frame.title,
		program: frame.program,
		missing: frame.missing,
		fields: source.fields,
		collections: source.collections,
		definition: source.definitions?.at(-1)?.id,
		layout: view?.kind === "application" ? layoutDefinition(view, source, "self") : undefined,
		// A pre-upgrade replica knows only its original field order.
		// Supply opaque identities, never retired names, code or old values.
		initial: first ? { id: first.id, fields: first.fields.flatMap((f) => f.id ? [f.id] : []) } : undefined,
		rows: records(source),
		access: share.access,
		expires: share.expires,
	}
	const token = digest(JSON.stringify(snapshot))
	if (token === seen) return { status: "unchanged" }
	return { status: "active", ...snapshot, seen: token }
}
