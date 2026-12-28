import { Denied, records, resourceSource } from "./bindings"
import type { AppRow } from "./applications"
import { layoutStamp } from "./layout-data"
import { pin } from "./app-evolution"
import type { Connection, Delivery, ExchangeResult, Replica, Snapshot } from "./resource-protocol"
import type { Action, DataResource, State, Workspace } from "./shared"

const snapshotDefinition = function (view: Snapshot, from: number) {
	return view.definition && {
		id: view.definition, from, fields: view.fields, collections: view.collections,
	}
}

export const addReplica = function (
	state: State,
	credentials: Omit<Connection, "data">,
	view: Snapshot,
	now: number,
	viewId?: string,
) {
	if (state.connections?.some((c) => c.id === credentials.id && c.origin === credentials.origin))
		throw new Denied("This invitation is already in your Library.")
	const id = viewId && !state.items.some((i) => i.id === viewId) ? viewId : crypto.randomUUID()
	const data = crypto.randomUUID()
	const definition = snapshotDefinition(view, 1)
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
			collections: view.collections,
			definitions: definition ? [definition] : undefined,
			history: [{ rows: view.rows }],
			receipts: [],
			replica: {
				online: true,
				builtin: view.builtin,
				definition: view.definition,
				layout: view.layout,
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
		throw new Denied("This shared item is no longer available.")
	return { app, data, replica: data.replica }
}

export const refreshReplica = function (state: State, id: string, snapshot: Snapshot, now: number) {
	const { app, data, replica } = findReplica(state, id)
	const changedDefinition = snapshot.definition !== replica.definition
	if (!changedDefinition && (JSON.stringify([data.fields, data.collections]) !==
		JSON.stringify([snapshot.fields, snapshot.collections]) || snapshot.builtin !== replica.builtin))
		throw new Denied("The owner’s fields could not be verified. Update both copies of D3 to resume.")
	const origin = state.connections?.find((c) => c.data === id)?.origin
	if (
		app.upstream &&
		snapshot.resourceId &&
		(snapshot.resourceId !== app.upstream.id ||
			(snapshot.viewId ?? snapshot.resourceId) !== (app.upstream.viewId ?? app.upstream.id))
	)
		throw new Denied("This link points to a different item.")
	replica.access = snapshot.access
	replica.expires = snapshot.expires
	replica.online = true
	replica.seen = snapshot.seen
	delete replica.error
	// Never replace an optimistic working copy while delivery is in flight.
	// On downgrade expose the owner's records but keep blocked intents separate.
	if (replica.pending.length && snapshot.access === "edit") return
	if (snapshot.access === "read") delete replica.conflict
	if (origin && snapshot.resourceId)
		app.upstream = { origin, id: snapshot.resourceId, viewId: snapshot.viewId, embeds: snapshot.embeds }
	if (changedDefinition || snapshot.layout?.id !== replica.layout?.id ||
		JSON.stringify(snapshot.program) !== JSON.stringify(app.history.at(-1)))
		app.history.push(snapshot.program)
	replica.layout = snapshot.layout
	app.disconnected = snapshot.missing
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
	if (changedDefinition) {
		const next = snapshotDefinition(snapshot, data.history.length + 1)
		if (!next || data.definitions?.some((v) => v.id === next.id))
			throw new Denied("Waiting for the owner’s latest app and records.")
		if (!data.definitions) {
			const initial = snapshot.initial
			if (!initial || initial.fields.length !== data.fields.length)
				throw new Denied("The owner’s original fields are missing. Update both copies of D3 to resume.")
			const fields = data.fields.map((field, i) => ({ ...field, id: initial.fields[i] }))
			data.definitions = [{ id: initial.id, from: 1, fields, collections: data.collections }]
		}
		const previous = data.definitions.at(-1)
		if (!previous) throw new Denied("The original app is unavailable.")
		// Preserve local programs and their input names when the owner renames
		// fields. Only the received default follows the new program.
		for (const item of state.items) {
			if (item.kind !== "application" || item === app) continue
			const inputs = item.bindings.filter((b) => b.id === id).map((b) => b.name)
			if (item.data === id) inputs.push("self")
			for (const name of inputs)
				if (!layoutStamp(item, name)) pin(item, name, 1, previous.id, data.history.length)
		}
		data.history.push({ rows, reset: true })
		data.definitions.push(next)
		data.fields = next.fields
		data.collections = next.collections
		replica.definition = next.id
		replica.builtin = snapshot.builtin
	} else {
		const remaining = new Set(rows.map((row) => row.id))
		for (const key of current.keys()) {
			if (!remaining.has(key)) data.history.push({ rows: [], removed: key })
		}
		const changes = rows.filter((row) => row.version !== current.get(row.id)?.version)
		if (changes.length) data.history.push({ rows: changes })
	}
	const compact = JSON.stringify(data.history).length > 8_000_000
	if (compact) {
		// Old field identities are still needed by pending phones and layouts.
		data.history = data.definitions?.map((definition, i, versions) => {
			definition.from = i + 1
			return { rows: i === versions.length - 1 ? rows : [], reset: true }
		}) ?? [{ rows }]
	}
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
	if (replica.access !== "edit") return
	// Show one decision at a time. Remember subsequent conflicts across
	// polling and restarts, and skip their transitive dependencies until
	// the current choice is resolved. Independent rows can still converge.
	const blocked = new Set<string>()
	const first = replica.pending.find(({ operation, mutation, deferred }) => {
		if (!replica.conflict) return true
		const row = mutation.op === "insert" ? operation : mutation.id
		if (!deferred && operation !== replica.conflict.operation && !blocked.has(row) &&
			(mutation.op === "remove" || !Object.values(mutation.values).some((v) => typeof v === "string" && blocked.has(v))))
			return true
		blocked.add(row)
		return false
	})
	if (!first) return
	const { operation, mutation } = first
	const known = mutation.op !== "insert" && replica.versions.find((v) => v.id === mutation.id)
	const bases =
		known && mutation.op === "update"
			? known.bases.filter((b) => Object.hasOwn(mutation.values, b.field))
			: []
	return { operation, mutation, bases, definition: replica.definition, destination: first.destination }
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
	const index = replica.pending.findIndex((p) => p.operation === write.operation)
	const first = replica.pending[index]
	if (!first || first.operation !== write.operation || replica.access !== "edit") return
	replica.online = true
	delete replica.error
	if (result.status === "conflict") {
		if (replica.conflict) {
			first.deferred = true
			return
		}
		replica.conflict = {
			operation: first.operation,
			mutation: first.mutation,
			latest: result.latest,
			fields: result.fields,
			rejected: result.rejected,
			destinations: result.destinations,
		}
		return
	}
	const { row } = result
	if (result.operation !== first.operation || (!row && first.mutation.op !== "remove"))
		throw new Denied("The owner could not confirm this change.")
	replica.pending.splice(index, 1)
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
		if (action.apply && action.destination) {
			if (!conflict.destinations?.some((choice) => choice.id === action.destination))
				throw new Denied("Choose one of the available destinations.")
			first.destination = action.destination
		}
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
export const forgetViews = function (state: State & Pick<Workspace, "index">, removed = new Set<string>()) {
	const roots = new Set<string>()
	const retired = new Set<string>()
	for (const item of state.items) {
		if (item.kind !== "application" && item.kind !== "resource") continue
		roots.add(item.id)
		if (item.defaultView) retired.add(item.id)
	}
	// An on-demand app can be absent from the browser's working copy.
	for (const row of state.index ?? [])
		if ((row.kind === "resource" || row.kind === "application") && !removed.has(row.id)) roots.add(row.id)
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
	if (removed.size) state.items = state.items.filter((item) => !removed.has(item.id))
	const missing = function (id: string) { return removed.has(id) || !roots.has(id) }
	for (const item of state.items) {
		if (item.kind === "application" || item.kind === "resource") {
			if (item.preferredView && removed.has(item.preferredView)) delete item.preferredView
			if (item.task && removed.has(item.task)) delete item.task
		}
		if (item.kind !== "task") continue
		// Preserve the exact historical IDs. A missing result must still be
		// shown as unavailable and must never redirect a reply to an older app.
		// A peer can also lose the target independently of its pending review.
		const unavailable = "This app or view is no longer available. No change was applied."
		if (item.proposal && (missing(item.proposal.app) || retired.has(item.proposal.app))) {
			delete item.proposal
			delete item.fulfilledThrough
			item.activity.push(unavailable)
		}
		for (const step of item.steps ?? []) {
			if (step.status !== "pending" && step.status !== "review") continue
			const lostReview = step.status === "review" && step.id !== item.proposal?.step
			const needsOriginal = step.kind === "revise" || step.kind === "import"
			const lostTarget = step.target && (missing(step.target) || (needsOriginal && retired.has(step.target)))
			if (!lostReview && !lostTarget) continue
			step.status = "failed"
			step.error = unavailable
			delete step.edits
			delete item.fulfilledThrough
		}
		if (item.buildingWith?.some((id) => removed.has(id))) {
			item.status = "interrupted"
			item.activity.push(unavailable)
			delete item.buildingWith
			delete item.fulfilledThrough
		}
	}
}
