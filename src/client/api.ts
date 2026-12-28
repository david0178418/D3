import { z } from "zod"
import { stringifyRecovery } from "../files"
import type { Action, Result, Workspace } from "../shared"

import { directOrigin, hello, negotiate, updateNeeded, wire } from "../compatibility"
import { discoverManaged, lockManaged, lookupInvitation, managedAccount, managedKey, managedLocked, unlockManaged } from "./managed-session"
import { ManagedFailure } from "../managed-protocol"
import { viewRefSchema } from "../resource-protocol"

window.addEventListener("hashchange", () => location.reload())
export const params = new URLSearchParams(location.hash.slice(1))
export const hosted = !!document.querySelector('meta[name="d3-companion"]')
if (localStorage.getItem("d3-phase") !== "3") {
	// Ignore earlier profiles without deleting old snapshots or pending work.
	localStorage.removeItem("desktop")
	localStorage.setItem("d3-phase", "3")
}
const forgetLocalPointers = function () {
	for (const key of Object.keys(localStorage))
		if (key.startsWith("d3-p3/local/")) localStorage.removeItem(key)
}
if (params.has("desktop") && !hosted) {
	if (params.get("desktop") !== localStorage.getItem("desktop")) forgetLocalPointers()
	localStorage.setItem("desktop", params.get("desktop") ?? "")
	history.replaceState(null, "", "/")
}
const account = () => hosted && managedAccount() || undefined
const namespace = () => "d3-p3/" + (account() ?? "local") + "/"
const selectedKey = () => namespace() + "selection"
let selected = localStorage.getItem(selectedKey()) ?? ""
export const workspaceKey = (key: string) => namespace() + selected + "/" + key
export const ownerKey = () => account() ?? localStorage.getItem("desktop")
export const chooseWorkspace = function (id: string) {
	localStorage.setItem(selectedKey(), z.uuid().parse(id))
	sessionStorage.removeItem("item")
	location.replace("/")
}
export const selectionChanged = (key: string) => key === selectedKey() && localStorage.getItem(key) !== selected
export class Incompatible extends Error {}
export class Unavailable extends Error {
	constructor(message: string, readonly alternatives: Profile["workspaces"] = []) { super(message) }
}
export class AuthError extends Error {}
export const authorizationRefused = function (error: unknown) {
	return error instanceof AuthError || (error instanceof ManagedFailure && (error.status === 401 || error.status === 403))
}
export class RequestDenied extends Error {}
export class MissingHistory extends RequestDenied {}
export class RecordConflict extends RequestDenied {
	constructor(
		message: string,
		readonly fields: string[] = [],
	) {
		super(message)
	}
}
type Route = { origin: string; key: string; id?: string }
const send = async function (
	route: Route, path: string, body: unknown, signal?: AbortSignal, workspace = selected,
) {
	const owner = ownerKey()
	const headers = new Headers({ "Content-Type": "application/json", "X-D3-Protocol": wire })
	if (workspace) headers.set("X-D3-Workspace", workspace)
	if (route.key) headers.set("Authorization", "Bearer " + route.key)
	if (path === "/owner-write" || path === "/owner-action") {
		const checkpoint = localStorage.getItem(workspaceKey("d3-last-checkpoint"))
		if (checkpoint) headers.set("X-D3-Checkpoint", checkpoint)
	}
	if (route.id && path === "/workspace" &&
		(route.id !== localStorage.getItem(workspaceKey("last-host")) || localStorage.getItem(workspaceKey("pending-home")))) {
		const home = localStorage.getItem(workspaceKey("home"))
		if (home) headers.set("X-D3-Home", home)
	}
	const res = await fetch(route.origin + path, {
		method: "POST", credentials: "omit", redirect: "error", headers,
		body: path === "/restore-owner" ? stringifyRecovery(body) : JSON.stringify(body),
		keepalive: path === "/cancel-pair",
		signal: signal ?? AbortSignal.timeout(path === "/workspace" ? 8000 : 30000),
	})
	if (res.status === 426) throw new Incompatible(updateNeeded)
	if (res.status === 404) throw new Unavailable("This workspace is unavailable on the connected desktop.")
	if (res.status === 204) return
	if (res.status === 401) throw new AuthError()
	const answer: unknown = await res.json()
	if (!res.ok) {
		const {
			error: message,
			historyMissing,
			conflict,
			fields,
		} = z
			.object({
				error: z.string(),
				historyMissing: z.boolean().optional(),
				conflict: z.boolean().optional(),
				fields: z.array(z.string()).optional(),
			})
			.parse(answer)
		if (historyMissing) throw new MissingHistory(message)
		if (conflict) throw new RecordConflict(message, fields)
		throw res.status >= 500 ? Error(message) : new RequestDenied(message)
	}
	// Carry acknowledged changes across route expiry and browser restarts.
	// The next snapshot and dependent write must include this commit.
	const checkpoint = res.headers.get("X-D3-Checkpoint")
	if (checkpoint && (path === "/owner-action" || path === "/owner-write") &&
		owner && owner === ownerKey() && workspace === selected && workspace)
		localStorage.setItem(workspaceKey("d3-last-checkpoint"), z.uuid().parse(checkpoint))
	return answer
}
const profile = hello.extend({
	selected: z.uuid(), workspaces: z.array(z.object({ id: z.uuid(), name: z.string() })),
})
type Profile = z.infer<typeof profile>
const validate = function (data: z.infer<typeof hello>, feature?: string) {
	const common = negotiate(data.capabilities)
	if (!common || (feature && !common.features.includes(feature))) throw new Incompatible(updateNeeded)
	return common
}
const wait = () => AbortSignal.timeout(3500)
let route: (Route & { profile: Profile; until: number }) | undefined
let directory: Profile["workspaces"] = []
const remember = function (id: string) {
	selected = id
	localStorage.setItem(selectedKey(), id)
}
const connect = async function (key: string, behind = new Set<string>()) {
	if (route && !managedLocked() && !behind.has(route.profile.desktopId) && route.until > Date.now() && ownerKey() === key) return route
	const managed = account()
	const candidates: Route[] = []
	if (managed) {
		const peers = await discoverManaged()
		const prior = localStorage.getItem(workspaceKey("last-host"))
		peers.sort((a, b) => Number(b.id === prior) - Number(a.id === prior))
		const ids = new Set(peers.flatMap(p => p.workspaces))
		directory = [...ids].map(id => ({ id, name: directory.find(w => w.id === id)?.name ?? "Workspace " + id.slice(0, 8) }))
		for (const peer of peers) {
			if (behind.has(peer.id)) continue
			if (selected && !peer.workspaces.includes(selected)) continue
			if (peer.direct) candidates.push({ origin: peer.direct, key: peer.key, id: peer.id })
			candidates.push({ origin: peer.endpoint, key: peer.key, id: peer.id })
		}
		// Authorized discovery permits cached work if no matching desktop is
		// online or all accepted reads are behind. Otherwise wait for the host.
		if (!candidates.length) unlockManaged()
	} else {
		const origin = hosted ? directOrigin.parse(localStorage.getItem("d3-direct")) : location.origin
		candidates.push({ origin, key })
	}
	let error: unknown = new Unavailable(
		"No connected desktop has this workspace. Check approval and remote access in desktop Settings.",
		directory.filter(w => w.id !== selected),
	)
	for (const candidate of candidates) {
		try {
			const result = profile.parse(await send(candidate, "/profile", {}, wait(), ""))
			if (candidate.id && result.desktopId !== candidate.id) continue
			validate(result, "index")
			if (ownerKey() !== key) throw new AuthError()
			// Never retarget an in-flight edit when a replica has been removed.
			// Opening another workspace must start a fresh shell and queue.
			if (!selected) remember(result.selected)
			if (!result.workspaces.some(w => w.id === selected)) {
				if (managed) continue
				throw new Unavailable("This desktop no longer holds this workspace. Saved work stays on this device.", result.workspaces)
			}
			route = { ...candidate, profile: result, until: Date.now() + (managed ? 20000 : 60000) }
			return route
		} catch (e) {
			// An unreachable fallback must not hide a confirmed refusal.
			if (!authorizationRefused(error)) error = e
		}
	}
	throw error
}

const guestRoutes = new Map<string, string>()
export const guestCall = async function (workspace: string, invite: string, body: unknown) {
	const origins = hosted ? await lookupInvitation(invite) : [location.origin]
	const previous = guestRoutes.get(workspace)
	const read = typeof body === "object" && body !== null &&
		!("code" in body && body.code) && !("write" in body && body.write) && !("edit" in body && body.edit)
	let failure: unknown = new Unavailable("No desktop with this invitation is reachable. Try again when one is online.")
	for (const origin of origins.toSorted((a, b) => Number(b === previous) - Number(a === previous))) {
		try {
			const data = hello.parse(await send({ origin, key: "" }, "/hello", {}, wait(), ""))
			validate(data, "guests")
		} catch (error) {
			if (error instanceof Incompatible) failure = error
			continue
		}
		try {
			const result = await send({ origin, key: managedKey() ?? "" }, "/guest/visit", body, undefined, workspace)
			guestRoutes.set(workspace, origin)
			return result
		} catch (error) {
			if (origin === previous) guestRoutes.delete(workspace)
			// A peer can be behind on the initial claim or disappear between
			// hello and the read. Revalidate before retrying a queued mutation.
			if (!read) throw error
			failure = error
		}
	}
	throw failure
}

const newHome = z.object({ op: z.literal("setHome"), id: z.uuid(), view: z.uuid() })
export const call = async function (path: string, body: unknown, signal?: AbortSignal) {
	if (path === "/guest" || path.startsWith("/guest/"))
		return send({ origin: location.origin, key: "" }, path, body, signal, "")
	if (path === "/pair" || path === "/cancel-pair") {
		const direct = path === "/pair" ? sessionStorage.getItem("d3-pair-direct") : localStorage.getItem("d3-direct")
		const origin = hosted ? directOrigin.parse(direct) : location.origin
		const workspace = params.get("workspace") ?? selected
		const reply = await send({ origin, key: path === "/pair" ? "" : localStorage.getItem("desktop") ?? "" },
			path, body, signal, workspace)
		if (path === "/pair") {
			const paired = z.object({ workspaceId: z.uuid(), token: z.string().regex(/^[\w-]{43}$/), code: z.string() }).parse(reply)
			if (hosted) {
				localStorage.setItem("d3-direct", origin)
				sessionStorage.removeItem("d3-pair-direct")
			}
			forgetLocalPointers()
			localStorage.setItem("desktop", paired.token)
			remember(paired.workspaceId)
			route = undefined
		}
		return reply
	}
	const key = ownerKey()
	if (!key) throw new AuthError()
	const identity = hosted && managedKey()
	const locked = managedLocked()
	try {
		let active = await connect(key)
		if (key !== ownerKey()) throw new AuthError()
		if (path.startsWith("/ai/")) validate(active.profile, "remote-ai")
		if (path === "/invitations") validate(active.profile, "guests")
		if (path === "/workspaces") validate(active.profile, "workspaces")
		if (path === "/peers" || path === "/links") validate(active.profile, "replication")
		let result = await send(active, path, body, signal)
		if (path === "/workspace" && active.id) {
			// A responsive route need not have the latest data. Only retry
			// snapshot reads, never redispatch a mutation or a model request.
			const behind = new Set<string>()
			while (z.object({ replicationPending: z.literal(true) }).safeParse(result).success) {
				behind.add(active.profile.desktopId)
				route = undefined
				try {
					active = await connect(key, behind)
				} catch (e) {
					if (authorizationRefused(e)) throw e
					throw new Unavailable("Waiting for a desktop with the latest changes. Your edits are saved here.")
				}
				result = await send(active, path, body, signal)
			}
		}
		if (key !== ownerKey()) throw new AuthError()
		if (locked && identity && identity === managedKey() && path === "/workspace") unlockManaged()
		if (result && path === "/workspace") {
			const features = validate(active.profile).features
			const data = z.looseObject({}).parse(result)
			if (!account()) return { ...data, features }
			const w = z.object({
				home: viewRefSchema.optional(), workspaces: profile.shape.workspaces,
				replicationPending: z.boolean().optional(), historyMissing: z.boolean().optional(),
			}).parse(data)
			if (!w.replicationPending && !w.historyMissing) {
				const pending = localStorage.getItem(workspaceKey("pending-home"))
				if (w.home && (!pending || pending === JSON.stringify(w.home))) {
					localStorage.setItem(workspaceKey("home"), JSON.stringify(w.home))
					localStorage.removeItem(workspaceKey("pending-home"))
				}
				localStorage.setItem(workspaceKey("last-host"), active.profile.desktopId)
			}
			directory = [...new Map([...directory, ...w.workspaces].map(w => [w.id, w])).values()]
			return { ...data, features, workspaces: directory }
		}
		if (account() && (path === "/action" || path === "/owner-action")) {
			// An acknowledgement may be the last response before host failover.
			const action = path === "/action" ? newHome.safeParse(body).data
				: z.object({ action: newHome }).safeParse(body).data?.action
			if (action) {
				// A replicated receipt proves delivery, but Home belongs to the
				// device. Replay the preference even when this host saw a retry.
				const home = JSON.stringify({ resourceId: action.id, viewId: action.view })
				localStorage.setItem(workspaceKey("home"), home)
				localStorage.setItem(workspaceKey("pending-home"), home)
				localStorage.setItem(workspaceKey("last-host"), active.profile.desktopId)
			}
		}
		return result
	} catch (e) {
		if (identity && identity === managedKey() && authorizationRefused(e)) lockManaged()
		if (!(e instanceof RequestDenied)) route = undefined
		throw e
	}
}
export type Panel = {
	w: Workspace
	send: (action: Action, target?: import("../remote-ai-protocol").AITarget) => Promise<Result | undefined>
}
export const date = function (value?: number) {
	return value ? new Date(value).toLocaleString([], { dateStyle: "medium", timeStyle: "short" }) : "Never"
}
export const download = function (name: string, text: string) {
	const link = document.createElement("a")
	link.href = URL.createObjectURL(new Blob([text], { type: "application/json" }))
	link.download = name
	link.click()
	setTimeout(() => URL.revokeObjectURL(link.href), 3000)
}
