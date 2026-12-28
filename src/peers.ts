import { z } from "zod"
import { Denied, records } from "./bindings"
import { segment, sendPacket, staging } from "./peer-transfer"
import { combineWorkspaces } from "./peer-join"
import { catalogSchema, peerAction, type PeerStatus, type WorkspaceSummary } from "./peer-protocol"
import {
	applyData, capture, changesFor, checksum, conflicts, decodeSnapshot, ledgerSchema, reconcile, recoverPeer, resolvePeer,
	type Snapshot, wireSchema,
} from "./peer-state"
import { isRoot } from "./resource-views"
import { restoreOwner } from "./recovery"
import { latest, stateSchema, type State } from "./shared"
import { canImport, initializeHome } from "./starter"
import type { storage } from "./storage"

export type PeerWorkspace = {
	id: string
	name: string
	readonly state: State
	readonly busy: boolean
	store: ReturnType<typeof storage>
	commit: <T>(fn: (draft: State) => T) => T
}

const id = z.uuid()
const fingerprint = z.string().length(64)
const historySchema = z.object({
	checkpoints: z.array(id),
	receipts: z.array(z.object({ operation: z.string().min(1).max(256), digest: z.string(), result: z.string() })),
})
type History = z.infer<typeof historySchema>
type Peer = { id: string; name: string }
export type PeerOptions = {
	root: string
	desktopId: string
	signal: AbortSignal
	peers: () => Promise<Peer[]>
	peerRequest: (peerId: string, path: string, body: unknown) => Promise<unknown>
	list: () => PeerWorkspace[]
	add: (id: string, name: string, state: State, bootstrap?: { peer: unknown; history: History }) => PeerWorkspace
	remove: (id: string) => void
}

const localSchema = z.object({
	ledger: ledgerSchema,
	// An acknowledged workspace cannot become a disposable starter later.
	enrolled: z.boolean(),
	holds: z.record(id, id),
})
const packetSchema = wireSchema.extend({
	id, revision: fingerprint, history: historySchema,
})
type Packet = z.infer<typeof packetSchema>
const copySchema = z.object({ name: z.string(), home: stateSchema.shape.home, packet: packetSchema })
const requestSchema = z.discriminatedUnion("op", [
	segment,
	z.strictObject({ op: z.literal("hashes"), id }),
	z.strictObject({ op: z.literal("list") }),
	z.strictObject({ op: z.literal("copy"), id, revision: fingerprint }),
	z.strictObject({ op: z.literal("exchange"), packet: packetSchema }),
	z.strictObject({ op: z.literal("hold"), id, revision: fingerprint, token: id }),
	z.strictObject({ op: z.literal("release"), id, token: id }),
])
const acknowledge = z.object({ token: id })
const offline = "Disconnected. Changes stay on this desktop until both desktops reconnect."
const changed = "The workspace changed. Refresh and review it again."
const countRows = function (state: State) {
	let rows = 0
	for (const item of state.items) {
		if (item.kind === "data") rows += records(item).length
		if (item.kind !== "resource") continue
		const view = latest(item)
		rows += view.kind === "list" ? view.rows.length : view.kind === "chart" ? view.bars.length : 1
	}
	return rows
}

const revisionOf = function (workspace: string, snapshot: Snapshot, history: History) {
	return checksum({ workspace, ledger: snapshot.ledger, history })
}
const inspect = function (workspace: PeerWorkspace, desktop: string) {
	const { state, store, id, name } = workspace
	const saved = store.readPeer()
	const info = localSchema.parse(saved ?? { ledger: {}, enrolled: false, holds: {} })
	const snapshot = capture(state, info.ledger, desktop)
	if (!saved || checksum(info.ledger) !== checksum(snapshot.ledger)) {
		info.ledger = snapshot.ledger
		store.writePeer(info)
	}
	const history = store.history()
	history.checkpoints.sort()
	history.receipts.sort((a, b) => a.operation < b.operation ? -1 : a.operation > b.operation ? 1 : 0)
	const revision = revisionOf(id, snapshot, history)
	const summary: WorkspaceSummary = {
		id, name, revision,
		resources: state.items.filter(isRoot).length,
		conversations: state.items.filter((i) => i.kind === "task").length,
		records: countRows(state),
		grants: state.shares.length + (state.invitations?.filter((invite) => !invite.revoked).length ?? 0),
		empty: !info.enrolled && !state.devices.length && !state.invitations?.length &&
			!history.receipts.length && !Object.keys(info.holds).length && canImport(state),
	}
	const packet: Packet = { id, revision, history, ledger: snapshot.ledger, values: [...snapshot.data.values()] }
	return { summary, info, packet, snapshot, checkpoint: store.checkpoint }
}
const verify = function (workspace: string, packet: Packet, base?: Snapshot) {
	const snapshot = decodeSnapshot(packet, base)
	if (packet.id !== workspace || packet.revision !== revisionOf(workspace, snapshot, packet.history))
		throw new Denied("Incomplete workspace transfer. The previous copy is unchanged.")
	return snapshot
}
const writable = function (workspace: PeerWorkspace) {
	if (workspace.busy || workspace.state.items.some((item) => item.kind === "data" && item.replica?.pending.length))
		throw new Denied("Finish running requests and synchronize pending edits first.")
}

export const createPeers = function (options: PeerOptions) {
	const { desktopId, signal, list } = options
	const cache = new WeakMap<PeerWorkspace, ReturnType<typeof inspect>>()
	const enrollment = new WeakMap<PeerWorkspace, boolean>()
	const removing = new Map<string, string>()
	const incoming = staging()
	let known: PeerStatus["peers"] = []
	let stopped = false
	let transfers = 0
	let current: Promise<void> | undefined
	const check = function () {
		if (stopped || signal.aborted) throw new Denied("Desktop is stopping.")
	}
	const active = function (workspaceId: string) {
		check()
		const result = list().find((workspace) => workspace.id === workspaceId)
		if (!result) throw new Denied("This desktop does not have a complete copy of that workspace.")
		return result
	}
	const read = function (workspace: PeerWorkspace) {
		const prior = cache.get(workspace)
		if (prior && prior.checkpoint === workspace.store.checkpoint && prior.summary.name === workspace.name)
			return prior
		const inspected = inspect(workspace, desktopId)
		cache.set(workspace, inspected)
		return inspected
	}
	// The ordinary workspace read path only needs the durable enrollment
	// flag. Never scan or stamp local content to answer that question.
	const enrolled = function (id: string) {
		const workspace = active(id)
		const known = enrollment.get(workspace)
		if (known !== undefined) return known
		const saved = workspace.store.readPeer()
		const value = saved === undefined ? false : localSchema.pick({ enrolled: true }).parse(saved).enrolled
		enrollment.set(workspace, value)
		return value
	}
	const updateInfo = function (workspace: PeerWorkspace, info: z.infer<typeof localSchema>) {
		workspace.store.writePeer(info)
		workspace.store.committed(() => enrollment.set(workspace, info.enrolled))
		cache.delete(workspace)
	}
	const enroll = function (workspace: PeerWorkspace) {
		const { info } = read(workspace)
		if (!info.enrolled) updateInfo(workspace, { ...info, enrolled: true })
	}
	const request = async function (peer: string, body: z.infer<typeof requestSchema>) {
		check()
		const result = await options.peerRequest(peer, "/peer/sync", body)
		check()
		return result
	}

	const apply = function (workspace: PeerWorkspace, snapshot: Snapshot, history?: History) {
		const { info } = read(workspace)
		const touched = Object.entries(snapshot.ledger).some(([key, value]) => info.ledger[key]?.hash !== value.hash)
		workspace.store.transaction(() => {
			if (history) workspace.store.mergeHistory(history)
			if (touched) workspace.commit((draft) => applyData(draft, snapshot.data))
			updateInfo(workspace, { ...info, enrolled: true, ledger: snapshot.ledger })
		})
	}
	const accept = function (workspace: PeerWorkspace, packet: Packet, base: Snapshot) {
		const received = verify(workspace.id, packet, base)
		const local = read(workspace)
		if (packet.revision !== local.packet.revision)
			apply(workspace, reconcile(local.snapshot, received), packet.history)
		else enroll(workspace)
	}
	const exchange = function (packet: Packet) {
		const workspace = active(packet.id)
		accept(workspace, packet, read(workspace).snapshot)
		const next = read(workspace)
		const present = new Set(Object.values(packet.ledger).map((stamp) => stamp.hash))
		return { ...next.packet, values: changesFor(next.snapshot, present) }
	}
	const receive = function (peerId: string, body: unknown) {
		check()
		const action = requestSchema.parse(body)
		if (action.op === "list") {
			const workspaces = list().map(read)
			return {
				workspaces: workspaces.map((w) => w.summary),
				holds: workspaces.flatMap(({ info, summary }) => {
					const token = info.holds[peerId]
					return token ? [{ id: summary.id, token }] : []
				}),
			}
		}
		if (action.op === "exchange") return exchange(action.packet)
		const workspace = active(action.id)
		if (action.op === "part") return incoming.receive(peerId, action, (value) => {
			const packet = packetSchema.parse(value)
			if (packet.id !== action.id) throw new Denied(changed)
			return exchange(packet)
		})
		const { info, packet } = read(workspace)
		if (action.op === "hashes") return Object.values(info.ledger).map((stamp) => stamp.hash)
		if (action.op === "release") {
			if (info.holds[peerId] === action.token) {
				const holds = { ...info.holds }
				delete holds[peerId]
				updateInfo(workspace, { ...info, holds })
			}
			return { token: action.token }
		}
		if (action.revision !== packet.revision || removing.has(action.id)) throw new Denied(changed)
		if (action.op === "copy") {
			enroll(workspace)
			return { name: workspace.name, home: workspace.state.home, packet }
		}
		// A durable hold prevents two machines concurrently dropping the last
		// two complete copies. A crashed requester releases its stale token on
		// next contact. A late release cannot clear a newer hold.
		updateInfo(workspace, { ...info, enrolled: true, holds: { ...info.holds, [peerId]: action.token } })
		return { token: action.token }
	}

	const join = async function (
		peer: string,
		workspaceId: string,
		revision: string,
		merge?: { id: string; revision: string },
		starter?: PeerWorkspace,
	) {
		const copied = copySchema.parse(await request(peer, { op: "copy", id: workspaceId, revision }))
		const snapshot = verify(workspaceId, copied.packet)
		if (list().some((w) => w.id === workspaceId) || copied.packet.revision !== revision)
			throw new Denied(changed)
		const initial: State = {
			items: [], shares: [], devices: [], detailed: false, presets: [], policy: { archiveDays: 0 },
			home: copied.home,
		}
		applyData(initial, snapshot.data)
		if (merge) {
			const source = active(merge.id)
			writable(source)
			const before = read(source)
			if (before.summary.revision !== merge.revision || conflicts(before.snapshot).length)
				throw new Denied("Resolve outstanding changes and review both workspaces before combining.")
			combineWorkspaces(initial, source.state)
		}
		if (starter && (list().length !== 1 || active(starter.id) !== starter || !read(starter).summary.empty))
			throw new Denied(changed)
		const { ledger } = merge ? capture(initial, snapshot.ledger, desktopId) : snapshot
		options.add(workspaceId, copied.name, stateSchema.parse(initial), {
			peer: { ledger, enrolled: true, holds: {} }, history: copied.packet.history,
		})
		if (starter) options.remove(starter.id)
	}

	const visit = async function (peer: Peer) {
		const remote: PeerStatus["peers"][number] = { ...peer, status: "Connected", workspaces: [] }
		try {
			const result = catalogSchema.parse(await request(peer.id, { op: "list" }))
			remote.workspaces = result.workspaces
			for (const { id, token } of result.holds) {
				if (removing.get(id) !== token) await request(peer.id, { op: "release", id, token })
			}
			for (const other of result.workspaces) {
				const workspace = list().find((w) => w.id === other.id)
				if (!workspace || removing.has(other.id)) continue
				enroll(workspace)
				const { snapshot, packet } = read(workspace)
				if (packet.revision === other.revision) continue
				transfers++
				try {
					const hashes = await request(peer.id, { op: "hashes", id: other.id })
					const present = new Set(z.array(fingerprint).parse(hashes))
					const delta = { ...packet, values: changesFor(snapshot, present) }
					const reply = packetSchema.parse(await sendPacket(delta, (body) => request(peer.id, body)))
					if (active(other.id) === workspace) accept(workspace, reply, snapshot)
					other.revision = reply.revision
				} finally { transfers-- }
			}
		} catch (error) {
			remote.status = error instanceof Denied ? error.message :
				error instanceof Error && /incompatib|update|paused/i.test(error.message) ? error.message : offline
		}
		return remote
	}
	const refresh = async function () {
		if (signal.aborted || stopped) return
		incoming.prune()
		const peers = await options.peers()
		const reachable = await Promise.all(peers.filter((p) => p.id !== desktopId).map(visit))
		check()
		known = reachable
		const [local] = list()
		if (!local || list().length !== 1 || !read(local).summary.empty || !known.length) return
		const candidates = new Map<string, { peer: string; summary: WorkspaceSummary }>()
		for (const peer of known) {
			if (peer.status !== "Connected") return
			for (const summary of peer.workspaces) candidates.set(summary.id, { peer: peer.id, summary })
		}
		const [only] = candidates.values()
		if (!only) return
		// When both installations just started, converge on a single stable
		// starter instead of each replacing its own with the other's.
		if (candidates.size !== 1 || only.summary.id === local.id ||
			(only.summary.empty && only.summary.id > local.id)) {
			enroll(local)
			return
		}
		transfers++
		try {
			await join(only.peer, only.summary.id, only.summary.revision, undefined, local)
		} finally { transfers-- }
	}
	const tick = function () {
		current ??= refresh().catch(() => {
			known = known.map((peer) => ({ ...peer, status: offline }))
		}).finally(() => { current = undefined })
		return current
	}
	const remove = async function (workspace: PeerWorkspace, revision: string, detach: boolean) {
		const { id } = workspace
		const confirm = function () {
			const local = read(active(id))
			if (local.summary.revision !== revision || conflicts(local.snapshot).length) throw new Denied(changed)
			if (Object.keys(local.info.holds).length) throw new Denied("Another desktop is relying on this copy.")
			writable(workspace)
		}
		if (removing.has(id)) throw new Denied("Removal is already in progress.")
		confirm()
		const keeper = known.find((p) => p.status === "Connected" &&
			p.workspaces.some((w) => w.id === id && w.revision === revision))
		if (!keeper) throw new Denied("Another desktop must acknowledge all changes before you can remove this copy.")
		const token = crypto.randomUUID()
		removing.set(id, token)
		try {
			const accepted = acknowledge.parse(await request(keeper.id, { op: "hold", id, revision, token }))
			if (accepted.token !== token) throw new Denied(changed)
			confirm()
			if (detach) {
				const copy = structuredClone(workspace.state)
				copy.shares = []
				copy.devices = []
				copy.invitations = []
				copy.endedShares = []
				options.add(crypto.randomUUID(), workspace.name.slice(0, 69) + " (detached)", copy)
			} else if (list().length === 1) {
				const fresh: State = {
					items: [], shares: [], devices: [], detailed: false, presets: [], policy: { archiveDays: 0 },
				}
				initializeHome(fresh, Date.now())
				options.add(crypto.randomUUID(), "My workspace", fresh)
			}
			// Explicit deselection survives restart, including when the only
			// remaining local workspace is a pristine starter.
			for (const other of list()) if (other.id !== id) enroll(other)
			options.remove(id)
		} finally {
			removing.delete(id)
			await request(keeper.id, { op: "release", id, token }).catch(() => undefined)
		}
	}

	const settings = async function (body: unknown): Promise<PeerStatus> {
		check()
		const action = peerAction.parse(body)
		if (action.op === "refresh") await tick()
		if (action.op !== "status" && action.op !== "refresh") {
			transfers++
			try {
				if (action.op === "join") await join(action.peer, action.id, action.revision, action.merge)
				else {
					const workspace = active(action.id)
					if (action.op === "remove") await remove(workspace, action.revision, action.detach)
					else if (action.op === "recover") {
						const { snapshot } = read(workspace)
						const items = recoverPeer(snapshot, action.key, action.revision, action.choice)
						workspace.commit((draft) => restoreOwner(draft, {
							items, workspaceId: action.id, revision: action.revision,
							checkpoint: workspace.store.checkpoint, settings: false,
							detailed: draft.detailed, presets: draft.presets, policy: draft.policy,
						}))
					}
					else {
						const { data, ledger } = read(workspace).snapshot
						const snapshot = { data: new Map(data), ledger: { ...ledger } }
						resolvePeer(snapshot, desktopId, action.key, action.revision, action.choice)
						apply(workspace, snapshot)
					}
				}
			} finally { transfers-- }
		}
		return {
			local: list().map(read).map(({ summary, snapshot }) => ({ ...summary, conflicts: conflicts(snapshot) })),
			peers: known,
		}
	}

	return {
		receive, settings, enrolled, busy: () => transfers > 0 || incoming.busy(), tick,
		stop() { stopped = true; incoming.clear() },
	}
}
