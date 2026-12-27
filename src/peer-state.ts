import { z } from "zod"
import { Denied, sourceRows } from "./bindings"
import { rowSchema, type AppRow } from "./applications"
import { clockSchema, dominates, mergeRecords, recordClocks, resolveRecords, trackRecords, union } from "./peer-records"
import { invitationSchema, stateSchema, type State } from "./shared"
import { digest } from "./storage"

const fields = stateSchema.shape
const entitySchema = z.discriminatedUnion("kind", [
	z.object({ kind: z.literal("item"), value: fields.items.element }),
	z.object({ kind: z.literal("share"), value: fields.shares.element }),
	z.object({ kind: z.literal("invitation"), value: invitationSchema }),
	z.object({ kind: z.literal("connection"), value: fields.connections.unwrap().element }),
	z.object({ kind: z.literal("ended"), value: fields.endedShares.unwrap().element }),
	z.object({ kind: z.literal("legacy"), value: z.object({ id: z.uuid(), target: z.uuid() }) }),
	z.object({ kind: z.literal("policy"), value: fields.policy }),
])
type Entity = z.infer<typeof entitySchema>
type Value = Entity | null

const stampSchema = z.object({
	clock: clockSchema,
	rows: recordClocks.optional(),
	hash: z.string().length(64),
	alternatives: z.array(entitySchema.nullable()),
	baseRows: z.array(rowSchema).max(500).optional(),
})
const keySchema = z.string().regex(/^(policy|(item|share|ended|connection|legacy|invitation)\/[a-f0-9-]{36})$/i)
export const ledgerSchema = z.record(keySchema, stampSchema)
export type Ledger = z.infer<typeof ledgerSchema>
type Clock = z.infer<typeof clockSchema>
type Stamp = z.infer<typeof stampSchema>

// Canonical key order keeps checksums stable through JSON and schema round-trips.
export const checksum = function (value: unknown) {
	return digest(JSON.stringify(value, (_, v: unknown) => {
		if (typeof v !== "object" || v === null || Array.isArray(v)) return v
		return Object.fromEntries(Object.entries(v).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0))
	}))
}
const keyOf = function (entity: Entity) {
	if (entity.kind === "policy") return "policy"
	return entity.kind + "/" + (entity.kind === "connection" ? entity.value.data : entity.value.id)
}

export type Snapshot = { ledger: Ledger; data: Map<string, Entity> }

// Only the mutable workspace is shared. A desktop's approvals, device keys,
// network status and preferences are never inherited by another machine.
export const project = function (state: State) {
	const data = new Map<string, Entity>()
	const add = function (entity: Entity) {
		const key = keyOf(entity)
		if (data.has(key)) throw new Denied("Duplicate identity in workspace.")
		data.set(key, entity)
	}
	for (const item of state.items) {
		if (item.kind === "task") {
			const { grant, grantIncludesHistory, grantHost, ...value } = item
			add({ kind: "item", value })
		} else if (item.kind === "data" && item.replica) {
			const { error, ...replica } = item.replica
			add({ kind: "item", value: { ...item, replica: { ...replica, online: false } } })
		} else add({ kind: "item", value: item })
	}
	for (const value of state.shares) add({ kind: "share", value })
	for (const value of state.invitations ?? []) add({ kind: "invitation", value })
	for (const value of state.connections ?? []) add({ kind: "connection", value })
	for (const value of state.endedShares ?? []) add({ kind: "ended", value })
	for (const [id, target] of Object.entries(state.legacyViewIds ?? {})) add({ kind: "legacy", value: { id, target } })
	add({ kind: "policy", value: state.policy })
	return data
}

export const applyData = function (state: State, data: Map<string, Entity>) {
	const previous = new Map(state.items.map((item) => [item.id, item]))
	state.items = []
	state.shares = []
	state.invitations = []
	state.connections = []
	state.endedShares = []
	state.legacyViewIds = {}
	for (const entry of structuredClone(data).values()) {
		switch (entry.kind) {
			case "item": {
				const item = entry.value
				const old = previous.get(item.id)
				if (item.kind === "task") {
					delete item.grant
					delete item.grantIncludesHistory
					delete item.grantHost
					if (old?.kind === "task" && old.grant && checksum(old.messages) === checksum(item.messages)) {
						item.grant = old.grant
						item.grantHost = old.grantHost
						item.grantIncludesHistory = old.grantIncludesHistory
					}
				}
				if (item.kind === "data" && item.replica && old?.kind === "data" && old.replica) {
					item.replica.online = old.replica.online
					item.replica.error = old.replica.error
				}
				state.items.push(item)
				break
			}
			case "share": state.shares.push(entry.value); break
			case "invitation": state.invitations.push(entry.value); break
			case "policy": state.policy = entry.value; break
			case "connection": state.connections.push(entry.value); break
			case "ended": state.endedShares.push(entry.value); break
			case "legacy": state.legacyViewIds[entry.value.id] = entry.value.target; break
		}
	}
}

const isOwned = function (value: Value) {
	return value?.kind === "item" &&
		!(value.value.kind === "data" && value.value.replica) &&
		!(value.value.kind === "application" && value.value.received)
}
// Keep owner conflicts reviewable when the visible copy was deleted. Never
// offer a restoration path for a revoked invitation or received dataset.
const retained = function (value: Value, choices: Value[]) {
	if (!value) return choices.filter(isOwned)
	if (value.kind === "invitation" && (value.value.revoked || value.value.access === "view")) return []
	if (value.kind === "item" && value.value.kind === "data" && value.value.replica?.access === "read") return []
	return choices
}
const recordsOf = function (value: Value, clock: Clock, a?: Stamp, b?: Stamp) {
	if (value?.kind === "item" && (value.value.kind === "data" || value.value.kind === "resource"))
		return trackRecords(value.value, clock, a?.rows, b?.rows)
}

const advance = function (prior: Clock, desktop: string) {
	return { ...prior, [desktop]: (prior[desktop] ?? 0) + 1 }
}
// Two relay paths can serialize the same edit with different version
// numbers and interleavings. Present the actual field choice once.
const choiceKey = function (value: Value) {
	if (value?.kind !== "item" || !isOwned(value)) return checksum(value)
	const item = value.value
	if (item.kind !== "data" && (item.kind !== "resource" || !item.rowHistory)) return checksum(value)
	const { updated, history, receipts, ...metadata } = item
	if ("rowHistory" in metadata) delete metadata.rowHistory
	return checksum({ metadata, rows: sourceRows(item).map(({ id, values }) => ({ id, values })) })
}
const unique = function (values: Value[], current: Value) {
	if (!values.length) return []
	const chosen = choiceKey(current)
	const result = new Map<string, Value>()
	for (const value of values) {
		const key = choiceKey(value)
		const previous = result.get(key)
		if (key !== chosen && (!previous || checksum(value) < checksum(previous))) result.set(key, value)
	}
	return [...result.keys()].sort().map((key) => result.get(key) ?? null)
}

// Tombstones outlive disconnections. A subsequent edit advances our component
// of the vector, even when the owner resolves a conflict by keeping this copy.
export const capture = function (state: State, previous: Ledger, desktop: string): Snapshot {
	const data = project(state)
	const ledger: Ledger = {}
	for (const key of new Set([...data.keys(), ...Object.keys(previous)])) {
		const prior = previous[key]
		const value = data.get(key) ?? null
		const hash = checksum(value)
		if (prior?.hash === hash) {
			ledger[key] = prior
			continue
		}
		const clock = advance(prior?.clock ?? {}, desktop)
		const alternatives = prior?.alternatives ?? []
		ledger[key] = {
			clock, hash, rows: recordsOf(value, clock, prior),
			alternatives: unique(retained(value, alternatives), value),
			baseRows: value ? prior?.baseRows : undefined,
		}
	}
	return { ledger, data }
}

export const wireSchema = z.object({
	ledger: ledgerSchema,
	values: z.array(entitySchema),
})
export const changesFor = function (snapshot: Snapshot, present: ReadonlySet<string>) {
	return [...snapshot.data].flatMap(([key, entity]) =>
		present.has(snapshot.ledger[key]?.hash ?? "") ? [] : [entity],
	)
}

export const decodeSnapshot = function (input: z.infer<typeof wireSchema>, base?: Snapshot): Snapshot {
	const data = new Map(input.values.map((entity) => [keyOf(entity), entity]))
	const ledger = input.ledger
	if (!ledger.policy || data.size !== input.values.length || [...data.keys()].some((key) => !ledger[key]))
		throw new Denied("Incomplete workspace transfer.")
	for (const [key, stamp] of Object.entries(ledger)) {
		const prior = base?.data.get(key)
		const known = base?.ledger[key]
		if (!data.has(key) && prior && known?.hash === stamp.hash) data.set(key, prior)
		// An old duplicate may omit a value the receiver has since changed
		// or deleted. Its strictly older clock will be discarded on merge.
		if (!data.has(key) && known && dominates(known.clock, stamp.clock) && !dominates(stamp.clock, known.clock))
			continue
		if (!Object.keys(stamp.clock).length || stamp.hash !== checksum(data.get(key) ?? null) ||
			stamp.alternatives.some((item) => item && keyOf(item) !== key))
			throw new Denied("Incomplete workspace transfer.")
	}
	if (!data.has("policy") && !base?.data.has("policy")) throw new Denied("Incomplete workspace transfer.")
	return { data, ledger }
}

const concurrent = function (x: Value, y: Value, left: Stamp, right: Stamp): { current: Value; alternatives: Value[]; baseRows?: AppRow[] } {
	if (!x || !y) {
		const value = x ?? y
		// A retracted grant or confirmed loss must not be restored by an old
		// peer. Local deletions racing an edit remain reviewable.
		return { current: null, alternatives: isOwned(value) ? [value] : [] }
	}
	if (x.kind === "invitation" && y.kind === "invitation") {
		if (x.value.revoked || y.value.revoked) return { current: x.value.revoked ? x : y, alternatives: [] }
		if (x.value.access !== y.value.access) return { current: x.value.access === "view" ? x : y, alternatives: [] }
	}
	if (x.kind === "item" && y.kind === "item") {
		const a = x.value
		const b = y.value
		if (a.kind === "data" && b.kind === "data" && a.replica && b.replica &&
			a.replica.access !== b.replica.access)
			return { current: a.replica.access === "read" ? x : y, alternatives: [] }
		if (left.rows && right.rows && (a.kind === "data" || a.kind === "resource") &&
			(b.kind === "data" || b.kind === "resource")) {
			const merged = mergeRecords(a, b, left.rows, right.rows)
			if (merged) return {
				current: { kind: "item", value: merged.primary },
				baseRows: merged.alternative ? sourceRows(merged.primary) : undefined,
				alternatives: merged.alternative ? [{ kind: "item", value: merged.alternative }] : [],
			}
		}
	}
	return { current: x, alternatives: [y] }
}

export const reconcile = function (local: Snapshot, remote: Snapshot): Snapshot {
	const data = new Map(local.data)
	const ledger = { ...local.ledger }
	for (const [key, b] of Object.entries(remote.ledger)) {
		const a = local.ledger[key]
		let current = remote.data.get(key) ?? null
		let stamp = b
		const seenRemote = a && dominates(a.clock, b.clock)
		const seenLocal = a && dominates(b.clock, a.clock)
		if (a && seenRemote && (!seenLocal || checksum(a) === checksum(b))) continue
		if (a && (!seenLocal || seenRemote)) {
			const clock = union(a.clock, b.clock)
			const here = local.data.get(key) ?? null
			const first = a.hash < b.hash || (a.hash === b.hash && checksum(a) < checksum(b))
			const left = first ? a : b
			const right = first ? b : a
			// Identical clocks describe the same events. Replaying two different
			// serializations of those events must not append history forever.
			const sameEvents = seenLocal && seenRemote
			const result = a.hash === b.hash ? { current, alternatives: [] } :
				sameEvents && isOwned(here) && isOwned(current) ?
					{ current: first ? here : current, alternatives: [first ? current : here] } :
					first ? concurrent(here, current, a, b) : concurrent(current, here, b, a)
			current = result.current
			const hash = checksum(current)
			const choices = [...a.alternatives, ...b.alternatives, ...result.alternatives]
			const alternatives = unique(retained(current, choices), current)
			const baseRows = current && alternatives.length ? result.baseRows ?? left.baseRows ?? right.baseRows : undefined
			stamp = { hash, clock, alternatives, baseRows, rows: recordsOf(current, clock, left, right) }
		}
		if (current) data.set(key, current)
		else data.delete(key)
		ledger[key] = stamp
	}
	return { data, ledger }
}

const describe = function (value: Value) {
	if (!value) return "Deleted"
	if (value.kind === "policy") return JSON.stringify(value.value)
	if (value.kind === "invitation") return value.value.name + " · " + value.value.access
	if (value.kind === "share") return value.value.mode + " · " + (value.value.access ?? "View")
	if (value.kind !== "item") return value.kind
	const item = value.value
	const details = item.kind === "task" ? item.messages.at(-1)?.text :
		item.kind === "live" ? item.source : item.kind === "data" ? JSON.stringify(sourceRows(item).map((row) => row.values)) :
			JSON.stringify(item.history.at(-1))
	return item.title + " · " + new Date(item.updated).toLocaleString() + " · " + (details ?? "").slice(0, 2000)
}

export const conflicts = function (snapshot: Snapshot) {
	return Object.entries(snapshot.ledger).flatMap(([key, stamp]) =>
		stamp.alternatives.length ? [{
			key, revision: checksum(stamp),
			choices: [snapshot.data.get(key) ?? null, ...stamp.alternatives].map(describe),
		}] : [],
	)
}

export const resolvePeer = function (snapshot: Snapshot, desktop: string, key: string, revision: string, choice: number) {
	const stamp: Stamp | undefined = snapshot.ledger[key]
	if (!stamp || !stamp.alternatives.length || checksum(stamp) !== revision || choice > stamp.alternatives.length)
		throw new Denied("This change has moved on. Review it again.")
	const current = snapshot.data.get(key)
	let selected = choice ? stamp.alternatives[choice - 1] : current
	if (choice && stamp.baseRows && selected?.kind === "item" && current?.kind === "item" &&
		(selected.value.kind === "data" || selected.value.kind === "resource") &&
		(current.value.kind === "data" || current.value.kind === "resource")) {
		const value = resolveRecords(stamp.baseRows, selected.value, current.value)
		if (!value) throw new Denied("Review this record again. Its structure changed.")
		selected = { kind: "item", value }
	}
	if (selected) snapshot.data.set(key, selected)
	else snapshot.data.delete(key)
	const clock = advance(stamp.clock, desktop)
	snapshot.ledger[key] = {
		hash: checksum(selected ?? null), clock, rows: recordsOf(selected ?? null, clock, stamp), alternatives: [],
	}
}
