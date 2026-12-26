import { Denied, records, resourceSource } from "./bindings"
import type { AppRow } from "./applications"
import type { Connection, Delivery, ExchangeResult, Replica, Snapshot } from "./resource-protocol"
import type { Action, DataResource, State } from "./shared"

export const addReplica = function (
	state: State,
	credentials: Omit<Connection, "data">,
	view: Snapshot,
	now: number,
	viewId?: string,
) {
	if (state.connections?.some((c) => c.id === credentials.id && c.origin === credentials.origin))
		throw new Denied("This invitation is already in Resources.")
	const id = viewId && !state.items.some((i) => i.id === viewId) ? viewId : crypto.randomUUID()
	const data = crypto.randomUUID()
	const base = { updated: now, life: { pinned: false } }
	state.connections ??= []
	state.connections.push({ ...credentials, data })
	state.items.push(
		{
			...base,
			id,
			kind: "application",
			data,
			received: true,
			upstream: view.resourceId
				? { origin: credentials.origin, id: view.resourceId, viewId: view.viewId, embeds: view.embeds }
				: undefined,
			title: view.title,
			history: [view.program],
			bindings: [],
			disconnected: view.missing,
		},
		{
			...base,
			id: data,
			kind: "data",
			title: view.title + " · data",
			fields: view.fields,
			history: [{ rows: view.rows }],
			receipts: [],
			replica: {
				online: true,
				builtin: view.builtin,
				seen: view.seen,
				clock: Math.max(0, ...view.rows.map((r) => r.version)),
				access: view.access,
				expires: view.expires,
				pending: [],
				versions: view.rows.map(({ id, version }) => ({ id, version, bases: [] })),
			},
		},
	)
	return { open: id }
}

export const findReplica = function (state: State, id: string) {
	const data = state.items.find((item) => item.id === id)
	const app = state.items.find((item) => item.kind === "application" && item.received && item.data === id)
	if (data?.kind !== "data" || !data.replica || app?.kind !== "application")
		throw new Denied("This shared resource is no longer available.")
	return { app, data, replica: data.replica }
}

export const refreshReplica = function (state: State, id: string, snapshot: Snapshot, now: number) {
	const { app, data, replica } = findReplica(state, id)
	if (JSON.stringify(data.fields) !== JSON.stringify(snapshot.fields) || snapshot.builtin !== replica.builtin)
		throw new Denied("The owner changed the structure. Synchronization paused.")
	const origin = state.connections?.find((c) => c.data === id)?.origin
	if (
		app.upstream &&
		snapshot.resourceId &&
		(snapshot.resourceId !== app.upstream.id ||
			(snapshot.viewId ?? snapshot.resourceId) !== (app.upstream.viewId ?? app.upstream.id))
	)
		throw new Denied("The shared resource identity changed.")
	if (origin && snapshot.resourceId)
		app.upstream = { origin, id: snapshot.resourceId, viewId: snapshot.viewId, embeds: snapshot.embeds }
	if (JSON.stringify(snapshot.program) !== JSON.stringify(app.history.at(-1)))
		app.history.push(snapshot.program)
	app.disconnected = snapshot.missing
	replica.access = snapshot.access
	replica.expires = snapshot.expires
	replica.online = true
	replica.seen = snapshot.seen
	delete replica.error
	// Never replace an optimistic working copy while delivery is in flight.
	// On downgrade expose the owner's records but keep blocked intents separate.
	if (replica.pending.length && snapshot.access === "edit") return
	if (snapshot.access === "read") delete replica.conflict
	const current = new Map(records(data).map((row) => [row.id, row]))
	const known = new Map(replica.versions.map((entry) => [entry.id, entry]))
	// A restored ID must not reuse the version of a deleted optimistic
	// row, even after we compact the history of this working copy.
	const restoredVersion = replica.clock + 1
	const rows = snapshot.rows.map((row) => {
		const prior = current.get(row.id)
		if (!prior) return { ...row, version: Math.max(row.version, restoredVersion) }
		// A remote revision can have the same number as a different optimistic
		// value. Invalidate stale local drafts even in that case.
		const changed =
			known.get(row.id)?.version !== row.version ||
			JSON.stringify(prior.values) !== JSON.stringify(row.values)
		return { ...row, version: Math.max(row.version, prior.version + Number(changed)) }
	})
	replica.clock = Math.max(replica.clock, ...rows.map((r) => r.version))
	// Retain local deltas for reviewed drafts that span a refresh. The
	// owner only sent its current rows. Never import the owner's history.
	const remaining = new Set(rows.map((row) => row.id))
	for (const key of current.keys()) {
		if (!remaining.has(key)) data.history.push({ rows: [], removed: key })
	}
	const changes = rows.filter((row) => row.version !== current.get(row.id)?.version)
	if (changes.length) data.history.push({ rows: changes })
	const compact = JSON.stringify(data.history).length > 8_000_000
	if (compact) data.history = [{ rows }]
	replica.versions = snapshot.rows.map(({ id, version }) => {
		// A draft can predate multiple owner revisions. Even if its field
		// looks unchanged locally, the owner must check the original base.
		const old = known.get(id)
		const prior = current.get(id)
		const previous = !compact && prior ? (old?.previous ?? []) : []
		if (!compact && prior && old && old.version !== version)
			previous.push({ through: prior.version, version: old.version })
		return { id, version, bases: [], previous }
	})
	data.updated = app.updated = now
}

export const nextDelivery = function (replica: Replica): Delivery | undefined {
	const first = replica.pending[0]
	if (!first || replica.conflict || replica.access !== "edit") return
	const { operation, mutation } = first
	const known = mutation.op !== "insert" && replica.versions.find((v) => v.id === mutation.id)
	const bases =
		known && mutation.op === "update"
			? known.bases.filter((b) => Object.hasOwn(mutation.values, b.field))
			: []
	return { operation, mutation, bases }
}

// After a lost insert reply the owner returns the same assigned ID from the
// receipt. Remap the working copy and every dependent edit atomically.
const remapInsert = function (
	data: DataResource,
	replica: Replica,
	local: string,
	row: Pick<AppRow, "id" | "version">,
) {
	// A paired device may still be retrying the original desktop receipt.
	// Its follow-up operations can refer to the original temporary row ID.
	replica.aliases ??= []
	replica.aliases.push({ local, assigned: row.id })
	for (const change of data.history) {
		if (change.removed === local) change.removed = row.id
		for (const item of change.rows) if (item.id === local) item.id = row.id
	}
	for (const { mutation } of replica.pending) {
		if (mutation.op === "insert" || mutation.id !== local) continue
		mutation.id = row.id
		mutation.version = row.version
	}
	replica.versions.push({ id: row.id, version: row.version, bases: [] })
}

export const acknowledge = function (
	state: State,
	id: string,
	write: Delivery,
	result: Extract<ExchangeResult, { status: "saved" | "conflict" }>,
) {
	const { replica, data } = findReplica(state, id)
	const first = replica.pending[0]
	if (!first || first.operation !== write.operation || replica.access !== "edit") return
	replica.online = true
	delete replica.error
	if (result.status === "conflict") {
		replica.conflict = {
			operation: first.operation,
			mutation: first.mutation,
			latest: result.latest,
			fields: result.fields,
			rejected: result.rejected,
		}
		return
	}
	const { row } = result
	if (result.operation !== first.operation || (!row && first.mutation.op !== "remove"))
		throw new Denied("The owner could not confirm this change.")
	replica.pending.shift()
	delete replica.seen
	if (first.localId && row) remapInsert(data, replica, first.localId, row)
	if (first.mutation.op !== "update" || !row) return
	const known = replica.versions.find((v) => v.id === row.id)
	if (!known) throw new Denied("Missing the base record.")
	// Do not advance the base of untouched fields past concurrent owner
	// changes. Subsequent offline edits to those fields must still conflict.
	for (const field of Object.keys(first.mutation.values)) {
		known.bases = known.bases.filter((b) => b.field !== field)
		known.bases.push({ field, version: row.version })
	}
	if (row.changed && row.version === known.version + 1) {
		known.version = row.version
		for (const { mutation } of replica.pending) {
			if (mutation.op === "remove" && mutation.id === row.id) mutation.version = row.version
		}
	}
}

export const resolveSync = function (state: State, action: Extract<Action, { op: "resolveSync" }>) {
	const data = resourceSource(state.items, action.id)
	const replica = data.kind === "data" && data.replica
	if (!replica || replica.access !== "edit") throw new Denied("Edit access is required.")
	const conflict = replica.conflict
	const first = replica.pending[0]
	if (
		!conflict ||
		!first ||
		first.operation !== action.operation ||
		conflict.latest?.version !== action.version
	)
		throw new Denied("Review the current conflict.")
	const { mutation } = first
	if (conflict.rejected) {
		if (!action.apply) {
			replica.pending.shift()
			if (first.localId)
				replica.pending = replica.pending.filter(
					(p) => p.mutation.op === "insert" || p.mutation.id !== first.localId,
				)
		}
		delete replica.conflict
		delete replica.seen
		return
	}
	if (mutation.op === "insert") throw new Denied("Invalid insert conflict.")
	const latest = conflict.latest
	if (!latest) {
		if (action.apply) throw new Denied("A deleted record cannot be restored.")
		replica.pending = replica.pending.filter(
			(p) => p.mutation.op === "insert" || p.mutation.id !== mutation.id,
		)
	} else if (mutation.op === "remove") {
		if (action.apply) mutation.version = latest.version
		else replica.pending.shift()
	} else if (action.apply) {
		const known = replica.versions.find((v) => v.id === mutation.id)
		if (!known) throw new Denied("Missing record version.")
		// Only the displayed competing fields get a new base. The owner
		// checks all fields again, including changes during the decision.
		known.bases = known.bases.filter((b) => !conflict.fields.includes(b.field))
		known.bases.push(...conflict.fields.map((field) => ({ field, version: latest.version })))
	} else {
		for (const field of conflict.fields) delete mutation.values[field]
		if (!Object.keys(mutation.values).length) replica.pending.shift()
	}
	delete replica.conflict
	delete replica.seen
}

export const removeReplica = function (
	state: State,
	id: string,
	reason: Extract<ExchangeResult, { status: "ended" }>["reason"],
) {
	const { app } = findReplica(state, id)
	state.notices ??= []
	state.notices.push({ id: app.id, title: app.title, reason })
	state.items = state.items.filter((item) => item.id !== app.id)
	forgetViews(state, new Set([app.id]))
}

// Used for explicit deletion, retention and confirmed access loss. Leave
// conversations and independent outputs intact, including unrelated bindings.
export const forgetViews = function (state: State, removed = new Set<string>()) {
	const roots = new Set(
		state.items.filter((i) => i.kind === "resource" || i.kind === "application").map((i) => i.id),
	)
	for (const item of state.items) {
		if (item.kind === "application" && item.personalFor && !roots.has(item.personalFor)) {
			removed.add(item.personalFor)
			removed.add(item.id)
		}
	}
	if (state.connections)
		state.connections = state.connections.filter((c) => {
			if (state.items.some((i) => i.kind === "application" && i.received && i.data === c.data)) return true
			removed.add(c.data)
			return false
		})
	if (!removed.size) return
	state.items = state.items.filter((item) => !removed.has(item.id))
	for (const item of state.items) {
		if (item.kind === "application" || item.kind === "resource") {
			if (item.preferredView && removed.has(item.preferredView)) delete item.preferredView
			if (item.task && removed.has(item.task)) delete item.task
		}
		if (item.kind !== "task") continue
		if (item.source && removed.has(item.source)) delete item.source
		for (const message of item.messages)
			if (message.resource && removed.has(message.resource)) delete message.resource
		if (item.proposal && removed.has(item.proposal.app)) delete item.proposal
		if (item.buildingWith?.some((id) => removed.has(id))) {
			item.status = "interrupted"
			item.activity.push("The shared resource is no longer available.")
		}
	}
}
