import { z } from "zod"
import { Denied, sourceRows } from "./bindings"
import { rowSchema, type AppRow } from "./applications"
import { layoutStamp } from "./layout-data"
import { clockSchema, combinedReceipts, dominates, mergeRecords, recordClocks, resolveRecords, trackRecords, union } from "./peer-records"
import { applicationSchema, appPreferenceSchema, dataSchema, invitationSchema, stateSchema, type Application, type State } from "./shared"
import { digest } from "./storage"

const fields = stateSchema.shape
// One owner, one replication unit. Code, owned records and local layouts
// can now be accepted or rejected together, including during conflict review.
const appEntity = z.object({
	kind: z.literal("app"), value: applicationSchema, source: dataSchema, layouts: z.array(applicationSchema),
}).refine(({ value, source, layouts }) => !value.received && !value.personalFor && !source.replica &&
	value.data === source.id && (!value.defaultView || layouts.some((layout) => layout.id === value.defaultView)) &&
	layouts.every((layout) => !layout.received && layout.personalFor === value.id && layout.data === source.id) &&
	[value, ...layouts].every((layout) => {
		const id = layoutStamp(layout)?.definition
		return !id || (source.definitions ? source.definitions.some((d) => d.id === id) : source.id === id)
	}))
type AppEntity = z.infer<typeof appEntity>
const entitySchema = z.discriminatedUnion("kind", [
	appEntity,
	z.object({ kind: z.literal("preference"), value: appPreferenceSchema.extend({ id: z.uuid() }) }),
	z.object({ kind: z.literal("item"), value: fields.items.element }),
	z.object({ kind: z.literal("share"), value: fields.shares.element, programs: z.string().length(64).optional() }),
	z.object({ kind: z.literal("invitation"), value: invitationSchema }),
	z.object({ kind: z.literal("template"), value: fields.templates.unwrap().element }),
	z.object({ kind: z.literal("connection"), value: fields.connections.unwrap().element }),
	z.object({ kind: z.literal("ended"), value: fields.endedShares.unwrap().element }),
	z.object({ kind: z.literal("legacy"), value: z.object({ id: z.uuid(), target: z.uuid() }) }),
	z.object({ kind: z.literal("policy"), value: fields.policy }),
])
type Entity = z.infer<typeof entitySchema>
type Value = Entity | null

const stampSchema = z.object({
	clock: clockSchema,
	program: z.object({ hash: z.string().length(64), clock: clockSchema }).optional(),
	rows: recordClocks.optional(),
	hash: z.string().length(64),
	alternatives: z.array(entitySchema.nullable()),
	baseRows: z.array(rowSchema).max(500).optional(),
})
const keySchema = z.string().regex(/^(policy|(item|share|ended|connection|legacy|invitation|preference|template)\/[a-f0-9-]{36})$/i)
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
	if (entity.kind === "app") return "item/" + entity.value.id
	return entity.kind + "/" + (entity.kind === "connection" ? entity.value.data : entity.value.id)
}

export type Snapshot = { ledger: Ledger; data: Map<string, Entity> }

// Two disconnected desktops can independently create "version 2". A
// reusable link follows only the exact programs the owner chose to share.
const sharedPrograms = function (share: State["shares"][number], items: Map<string, State["items"][number]>) {
	if (share.mode !== "application") return
	return checksum(share.views?.map(({ id }) => {
		const view = items.get(id)
		return view?.kind === "application" ? [view.id, view.history.at(-1), layoutStamp(view)?.definition ?? view.data] : null
	}) ?? [])
}

// Only the mutable workspace is shared. A desktop's approvals, device keys,
// network status and device settings are never inherited by another machine.
export const project = function (state: State) {
	const data = new Map<string, Entity>()
	const add = function (entity: Entity) {
		const key = keyOf(entity)
		if (data.has(key)) throw new Denied("Duplicate identity in workspace.")
		data.set(key, entity)
	}
	const byId = new Map(state.items.map((item) => [item.id, item]))
	const grouped = new Set<string>()
	const apps = new Map<string, AppEntity>()
	for (const value of state.items) {
		if (value.kind !== "application" || value.received || value.personalFor || !value.data) continue
		const source = byId.get(value.data)
		if (source?.kind !== "data" || source.replica) continue
		if (grouped.has(source.id)) throw new Denied("Two apps claim the same records.")
		grouped.add(source.id)
		apps.set(value.id, { kind: "app", value, source, layouts: [] })
	}
	for (const item of state.items) {
		if (item.kind !== "application" || !item.personalFor || item.received) continue
		const root = apps.get(item.personalFor)
		if (!root || item.data !== root.source.id) continue
		root.layouts.push(item)
		grouped.add(item.id)
	}
	for (const item of state.items) {
		if (grouped.has(item.id)) continue
		const app = apps.get(item.id)
		if (app) {
			add(app)
			continue
		}
		if (item.kind === "task") {
			const { grant, grantIncludesHistory, grantHost, ...value } = item
			add({ kind: "item", value })
		} else if (item.kind === "data" && item.replica) {
			const { error, ...replica } = item.replica
			add({ kind: "item", value: { ...item, replica: { ...replica, online: false } } })
		} else add({ kind: "item", value: item })
	}
	for (const value of state.shares) add({ kind: "share", value, programs: sharedPrograms(value, byId) })
	for (const [id, preference] of Object.entries(state.appPreferences ?? {}))
		add({ kind: "preference", value: { id, ...preference } })
	for (const value of state.invitations ?? []) add({ kind: "invitation", value })
	for (const value of state.templates ?? []) add({ kind: "template", value })
	for (const value of state.connections ?? []) add({ kind: "connection", value })
	for (const value of state.endedShares ?? []) add({ kind: "ended", value })
	for (const [id, target] of Object.entries(state.legacyViewIds ?? {})) add({ kind: "legacy", value: { id, target } })
	add({ kind: "policy", value: state.policy })
	return data
}

export const applyData = function (state: State, data: Map<string, Entity>) {
	const previous = new Map(state.items.map((item) => [item.id, item]))
	state.items = []
	state.appPreferences = {}
	state.shares = []
	state.invitations = []
	state.templates = []
	state.connections = []
	state.endedShares = []
	state.legacyViewIds = {}
	for (const entry of structuredClone(data).values()) {
		switch (entry.kind) {
			case "preference": {
				const { id, ...preference } = entry.value
				state.appPreferences[id] = preference
				break
			}
			case "app":
				state.items.push(entry.source, entry.value, ...entry.layouts)
				break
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
			case "template": state.templates.push(entry.value); break
			case "policy": state.policy = entry.value; break
			case "connection": state.connections.push(entry.value); break
			case "ended": state.endedShares.push(entry.value); break
			case "legacy": state.legacyViewIds[entry.value.id] = entry.value.target; break
		}
	}
	const items = new Map(state.items.map((item) => [item.id, item]))
	if (items.size !== state.items.length)
		throw new Denied("Incomplete app transfer. The previous copy is unchanged.")
	state.shares = state.shares.filter((share) => {
		const entry = data.get("share/" + share.id)
		return entry?.kind === "share" && entry.programs === sharedPrograms(share, items)
	})
}

const isOwned = function (value: Value) {
	return value?.kind === "app" || value?.kind === "template" || value?.kind === "item" &&
		!(value.value.kind === "data" && value.value.replica) &&
		!(value.value.kind === "application" && value.value.received)
}
// Keep owner conflicts reviewable when the visible copy was deleted. Never
// offer a restoration path for a revoked invitation or received dataset.
const retained = function (value: Value, choices: Value[]) {
	if (!value) return choices.filter(isOwned)
	if (value.kind === "invitation" && (value.value.revoked || value.value.access === "view")) return []
	if (value.kind === "share" && value.value.mode === "resource" && value.value.access === "read") return []
	if (value.kind === "item" && value.value.kind === "data" && value.value.replica?.access === "read") return []
	return choices
}
const recordsOf = function (value: Value, clock: Clock, a?: Stamp, b?: Stamp) {
	if (value?.kind === "app") return trackRecords(value.source, clock, a?.rows, b?.rows)
	if (value?.kind === "item" && (value.value.kind === "data" || value.value.kind === "resource"))
		return trackRecords(value.value, clock, a?.rows, b?.rows)
}

// Separate the last code/layout edit from the last record edit. Two
// concurrent record writes do not imply competing program revisions.
const programOf = function (value: Value, clock: Clock, a?: Stamp, b?: Stamp) {
	if (value?.kind !== "app") return
	const hash = checksum([value.value, value.layouts, value.source.definitions, value.source.fields, value.source.collections])
	const left = a?.program
	const right = b?.program
	if (left && right) return { hash, clock: union(left.clock, right.clock) }
	return left?.hash === hash ? left : { hash, clock }
}

const advance = function (prior: Clock, desktop: string) {
	return { ...prior, [desktop]: (prior[desktop] ?? 0) + 1 }
}
// Two relay paths can serialize the same edit with different version
// numbers and interleavings. Present the actual field choice once.
const choiceKey = function (value: Value): string {
	if (value?.kind === "app") return checksum({
		root: value.value, layouts: value.layouts, source: choiceKey({ kind: "item", value: value.source }),
	})
	if (value?.kind !== "item" || !isOwned(value)) return checksum(value)
	const item = value.value
	if (item.kind !== "data" && (item.kind !== "resource" || !item.rowHistory)) return checksum(value)
	const { updated, history, receipts, ...metadata } = item
	if ("rowHistory" in metadata) delete metadata.rowHistory
	return checksum({ metadata, rows: sourceRows(item).map(({ id, collection, values }) => ({ id, collection, values })) })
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

// Previous desktops tracked these as independent items. Fold their clocks,
// pending decisions and row bases into the owner before retiring those keys.
const previousApp = function (app: AppEntity, root: Stamp, previous: Ledger): Stamp {
	const data = previous["item/" + app.source.id]
	let clock = root.clock
	let programClock = root.clock
	let unchanged = root.hash === checksum({ kind: "item", value: app.value })
	const alternatives: Value[] = []
	for (const item of [app.value, app.source, ...app.layouts]) {
		const prior = previous["item/" + item.id]
		if (!prior) continue
		clock = union(clock, prior.clock)
		if (item.kind === "application") {
			programClock = union(programClock, prior.clock)
			unchanged &&= prior.hash === checksum({ kind: "item", value: item })
		}
		for (const other of prior.alternatives) {
			if (!other) alternatives.push(null)
			else if (other.kind === "app" || (other.kind === "item" && other.value.kind === "resource"))
				alternatives.push(other)
			else if (other.kind === "item" && other.value.kind === "data")
				alternatives.push({ ...app, source: other.value })
			else if (other.kind === "item" && other.value.kind === "application") {
				const next = other.value
				alternatives.push(next.id === app.value.id ? { ...app, value: next } :
					{ ...app, layouts: app.layouts.map((layout) => layout.id === next.id ? next : layout) })
			}
		}
	}
	return {
		...root, clock, alternatives, rows: data?.rows ?? root.rows, baseRows: data?.baseRows ?? root.baseRows,
		program: unchanged ? programOf(app, programClock) : undefined,
	}
}

// Tombstones outlive disconnections. A subsequent edit advances our component
// of the vector, even when the owner resolves a conflict by keeping this copy.
export const capture = function (state: State, previous: Ledger, desktop: string): Snapshot {
	const data = project(state)
	const ledger: Ledger = {}
	const grouped = new Set<string>()
	for (const entry of data.values()) if (entry.kind === "app")
		for (const item of [entry.source, ...entry.layouts]) grouped.add("item/" + item.id)
	for (const key of new Set([...data.keys(), ...Object.keys(previous)])) {
		const value = data.get(key) ?? null
		const known = previous[key]
		const prior = value?.kind === "app" && known && !known.program ? previousApp(value, known, previous) : known
		const hash = checksum(value)
		if (prior?.hash === hash) {
			ledger[key] = prior
			continue
		}
		const clock = advance(prior?.clock ?? {}, desktop)
		const alternatives = grouped.has(key) ? [] : prior?.alternatives ?? []
		ledger[key] = {
			clock, hash, rows: recordsOf(value, clock, prior), program: programOf(value, clock, prior),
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

const mergeApp = function (app: AppEntity, other: Entity, left: Stamp, right: Stamp) {
	if (!left.rows || !right.rows) return
	if (other.kind === "app") {
		if (!left.program || !right.program || app.source.id !== other.source.id) return
		if (left.program.hash !== right.program.hash &&
			(!dominates(left.program.clock, right.program.clock) ||
				dominates(right.program.clock, left.program.clock))) return
	} else if (other.kind !== "item" || other.value.kind !== "resource" ||
		other.value.id !== app.source.convertedFrom) return
	const source = other.kind === "app" ? other.source : other.value
	if (source.kind !== "resource" && source.kind !== "data") return
	const merged = mergeRecords(app.source, source, left.rows, right.rows)
	if (merged?.primary.kind !== "data") return
	const current: AppEntity = { ...app, source: merged.primary }
	const alternatives: AppEntity[] = merged.alternative?.kind === "data" ? [{ ...app, source: merged.alternative }] : []
	return { current, alternatives, baseRows: alternatives.length ? sourceRows(current.source) : undefined }
}

// A disconnected alias is permanent. Even selecting an older branch must
// not silently give its program a connection that was revoked elsewhere.
const restrictApp = function (app: AppEntity, choices: Value[]) {
	const views = choices.flatMap((choice) => choice?.kind === "app" ? [choice.value, ...choice.layouts] : [])
	const limit = function (view: Application) {
		const disconnected = new Set(view.disconnected)
		for (const other of views) if (other.id === view.id)
			for (const name of other.disconnected) disconnected.add(name)
		return {
			...view, disconnected: [...disconnected],
			bindings: view.bindings.filter((ref) => !disconnected.has(ref.name)),
		}
	}
	return { ...app, value: limit(app.value), layouts: app.layouts.map(limit) }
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
	// Visiting on one desktop must not undo starring on another, or produce
	// an app revision conflict with edits made in the meantime.
	if (x.kind === "preference" && y.kind === "preference") {
		const a = x.value
		const b = y.value
		const star = (a.starredAt ?? 0) >= (b.starredAt ?? 0) ? a : b
		const recent = (a.recent ?? 0) >= (b.recent ?? 0) ? a.recent : b.recent
		return { current: { kind: "preference", value: { ...star, recent } }, alternatives: [] }
	}
	if (x.kind === "share" && y.kind === "share" && x.value.mode === "resource" &&
		y.value.mode === "resource" && x.value.access !== y.value.access)
		return { current: x.value.access === "read" ? x : y, alternatives: [] }
	if (x.kind === "app" || y.kind === "app") {
		const merged = (x.kind === "app" && mergeApp(x, y, left, right)) ||
			(y.kind === "app" && mergeApp(y, x, right, left))
		if (merged) return merged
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
			const choices = [...a.alternatives, ...b.alternatives, ...result.alternatives]
			if (current?.kind === "app" && choices.length) current = restrictApp(current, choices)
			const hash = checksum(current)
			const alternatives = unique(retained(current, choices), current)
			const baseRows = current && alternatives.length ? result.baseRows ?? left.baseRows ?? right.baseRows : undefined
			stamp = { hash, clock, alternatives, baseRows, rows: recordsOf(current, clock, left, right),
				program: programOf(current, clock, left, right) }
		}
		if (current) data.set(key, current)
		else data.delete(key)
		ledger[key] = stamp
	}
	return { data, ledger }
}

const fieldName = function (name: string) {
	return name.replaceAll("_", " ").replace(/([a-z])([A-Z])/g, "$1 $2")
}

const describe = function (value: Value) {
	if (!value) return "Deleted"
	if (value.kind === "policy") return JSON.stringify(value.value)
	if (value.kind === "invitation") return value.value.name + " · " + value.value.access
	if (value.kind === "template") return value.value.design.title + " · " + value.value.design.description + " · v" + value.value.version
	if (value.kind === "share") return value.value.mode + " · " + (value.value.access ?? "View")
	if (value.kind === "app") {
		const { value: app, source } = value
		const rows = sourceRows(source)
		const fields = source.fields.map((field) => fieldName(field.name)).join(", ")
		const collections = (source.collections ?? []).map((collection) => fieldName(collection.name))
		const examples = rows.slice(0, 5).map((row) => Object.entries(row.values).map(([name, value]) =>
			typeof value === "boolean" ? (value ? "✓ " : "○ ") + fieldName(name) : value).join(" · ")).join(" / ")
		const count = rows.length === 1 ? "1 entry" : rows.length + " entries"
		return [app.title, new Date(Math.max(app.updated, source.updated)).toLocaleString(), count, fields,
			...collections, examples.slice(0, 1200)].join(" · ")
	}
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
			recoverable: [snapshot.data.get(key), ...stamp.alternatives].flatMap((item, index) =>
				item?.kind === "app" ? [index] : []),
		}] : [],
	)
}

const reviewed = function (snapshot: Snapshot, key: string, revision: string, choice: number) {
	const stamp: Stamp | undefined = snapshot.ledger[key]
	if (!stamp || !stamp.alternatives.length || checksum(stamp) !== revision || choice > stamp.alternatives.length)
		throw new Denied("This change has moved on. Review it again.")
	const current = snapshot.data.get(key)
	return { stamp, current, selection: choice ? stamp.alternatives[choice - 1] : current }
}

export const recoverPeer = function (snapshot: Snapshot, key: string, revision: string, choice: number) {
	const { selection } = reviewed(snapshot, key, revision, choice)
	if (selection?.kind !== "app") throw new Denied("This app version is no longer available.")
	const app = { ...selection.value, title: selection.value.title.slice(0, 180) + " (recovered)" }
	return [app, selection.source, ...selection.layouts]
}

const chooseApp = function (selected: AppEntity, choices: Value[]) {
	const app = restrictApp(selected, choices)
	let source = app.source
	const versions: Application[] = []
	for (const other of choices) {
		if (other?.kind !== "app") continue
		versions.push(other.value, ...other.layouts)
		const receipts = combinedReceipts(source, other.source)
		if (!receipts) throw new Denied("Different changes used the same operation ID. Save separate copies.")
		source = { ...source, receipts }
	}
	const advanceView = function (view: Application) {
		const code = view.history.at(-1)
		const branches = versions.filter((v) => v.id === view.id)
		if (!code || !branches.some((v) => v.history.length === view.history.length &&
			(layoutStamp(v)?.definition !== layoutStamp(view)?.definition ||
				checksum(v.history.at(-1)) !== checksum(code)))) return view
		// Invalidate forms that were open on a different branch with the
		// same version number. Never recycle another active branch's number.
		const history = [...view.history, code]
		while (branches.some((v) => v.history.length === history.length)) history.push(code)
		const stamp = layoutStamp(view)
		const schemas = stamp && view.schemas ? [...view.schemas,
			{ ...stamp, version: history.length, at: source.history.length }] : view.schemas
		return { ...view, history, schemas }
	}
	return { ...app, source, value: advanceView(app.value), layouts: app.layouts.map(advanceView) }
}

export const resolvePeer = function (snapshot: Snapshot, desktop: string, key: string, revision: string, choice: number) {
	const { stamp, current, selection } = reviewed(snapshot, key, revision, choice)
	let selected = selection
	if (selected?.kind === "app") {
		if (choice && stamp.baseRows && current?.kind === "app" &&
			selected.source.definitions?.at(-1)?.id === current.source.definitions?.at(-1)?.id) {
			const source = resolveRecords(stamp.baseRows, selected.source, current.source)
			if (source?.kind !== "data") throw new Denied("Review this app again. Its records changed.")
			selected = { ...current, source }
		}
		selected = chooseApp(selected, [current ?? null, ...stamp.alternatives])
	}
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
		program: programOf(selected ?? null, clock, stamp),
	}
}
