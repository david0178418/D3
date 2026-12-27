import type { Database } from "bun:sqlite"
import { randomInt } from "node:crypto"
import { hostname } from "node:os"
import { z } from "zod"
import { Denied, secret } from "./domain"
import { digest } from "./storage"
import { directOrigin, hello, negotiate, wire, updateNeeded } from "./compatibility"
import type { ManagedPeer } from "./managed-protocol"

const id = z.uuid()
const credential = z.string().regex(/^[\w-]{43}$/)
const name = z.string().trim().min(1).max(80)
const command = z.discriminatedUnion("op", [
	z.strictObject({ op: z.literal("list") }),
	z.strictObject({ op: z.literal("invite") }),
	z.strictObject({ op: z.literal("request"), link: z.string().max(2048) }),
	z.strictObject({ op: z.literal("approve"), id }),
	z.strictObject({ op: z.literal("remove"), id }),
])
const claim = z.strictObject({ id, name, origin: directOrigin, invitation: credential })
const accepted = z.object({ id, name, key: credential, code: z.string() })
type Link = { id: string; name: string; origin: string; token: string; code: string; status: string; expires: number }
export class Paused extends Error {}
const request = async function (origin: string, path: string, body: unknown, key: string, signal: AbortSignal, workspace?: string) {
	const response = await fetch(directOrigin.parse(origin) + path, {
		method: "POST", signal, redirect: "error", credentials: "omit",
		headers: { Origin: origin, "Content-Type": "application/json", Authorization: "Bearer " + key, "X-D3-Protocol": wire,
			...(workspace && { "X-D3-Workspace": workspace }) },
		body: JSON.stringify(body),
	})
	const result: unknown = await response.json()
	if (response.status === 426) throw new Paused(updateNeeded)
	if (!response.ok) {
		const detail = z.object({ error: z.string() }).safeParse(result)
		throw new Denied(detail.data?.error ?? "The other desktop did not accept this request.")
	}
	return result
}

// Check the *actual* target before switching. A failed POST can have committed,
// so never re-dispatch a write or AI request on a different route.
export const links = function (db: Database, desktopId: string, base: string, managed: () => Promise<ManagedPeer[]>, signal: AbortSignal) {
	db.exec(`CREATE TABLE IF NOT EXISTS peer_invitations(hash TEXT PRIMARY KEY, expires INTEGER NOT NULL);
		CREATE TABLE IF NOT EXISTS peer_links(id TEXT PRIMARY KEY, name TEXT NOT NULL, origin TEXT NOT NULL,
		token TEXT NOT NULL UNIQUE, code TEXT NOT NULL, status TEXT NOT NULL, expires INTEGER NOT NULL);
		CREATE TABLE IF NOT EXISTS routes(id TEXT PRIMARY KEY, origin TEXT NOT NULL);`)
	const local = () => db.query<Link, []>("SELECT * FROM peer_links WHERE status='active' OR expires>unixepoch()*1000").all()
	const authenticate = function (key: string) {
		return db.query<Link, [string]>("SELECT * FROM peer_links WHERE token=? AND status='active'").get(key)?.id
	}
	const save = function (peer: z.infer<typeof accepted>, origin: string, status: string) {
		signal.throwIfAborted()
		const now = Date.now()
		db.run("DELETE FROM peer_links WHERE status!='active' AND expires<=?", [now])
		// A claimed token must never replace another desktop's authorization.
		if (peer.id === desktopId || !db.run("INSERT INTO peer_links VALUES(?,?,?,?,?,?,?) ON CONFLICT DO NOTHING",
			[peer.id, peer.name, origin, peer.key, peer.code, status, now + 300000]).changes)
			throw new Denied("Choose a different, unpaired desktop.")
	}
	const receive = db.transaction((input: unknown) => {
		const data = claim.parse(input)
		const used = db.run("DELETE FROM peer_invitations WHERE hash=? AND expires>?", [digest(data.invitation), Date.now()])
		if (!used.changes) throw new Denied("Invitation expired or already used.")
		const key = secret()
		const code = String(randomInt(100000, 1000000))
		save({ ...data, key, code }, data.origin, "requested")
		return { id: desktopId, name: hostname(), key, code }
	})
	const settings = async function (body: unknown) {
		const data = command.parse(body)
		db.run("DELETE FROM peer_links WHERE status!='active' AND expires<=?", [Date.now()])
		db.run("DELETE FROM peer_invitations WHERE expires<=?", [Date.now()])
		let link: string | undefined
		switch (data.op) {
			case "invite": {
				const token = secret()
				db.run("INSERT INTO peer_invitations VALUES(?,?)", [digest(token), Date.now() + 300000])
				link = base + "/#peer=" + token
				break
			}
			case "request": {
				const url = URL.parse(data.link)
				const invitation = credential.safeParse(new URLSearchParams(url?.hash.slice(1)).get("peer")).data
				if (!url || !invitation || !directOrigin.safeParse(url.origin).success ||
					data.link !== url.origin + "/#peer=" + invitation || url.origin === base)
					throw new Denied("Paste a desktop pairing link from another computer.")
				const remote = accepted.parse(await request(url.origin, "/peer/claim", {
					id: desktopId, name: hostname(), origin: base, invitation,
				}, "", AbortSignal.any([signal, AbortSignal.timeout(8000)])))
				save(remote, url.origin, "waiting")
				break
			}
			case "approve":
				if (!db.run("UPDATE peer_links SET status='active',code='' WHERE id=? AND status='requested'", [data.id]).changes)
					throw new Denied("Request expired. Pair again.")
				break
			case "remove":
				db.run("DELETE FROM peer_links WHERE id=?", [data.id])
				break
		}
		return { link, peers: local().map(({ token, ...rest }) => rest) }
	}
	const checking = new Set<string>()
	const checkApproval = async function (peer: Link) {
		if (checking.has(peer.token)) return
		checking.add(peer.token)
		try {
			const deadline = AbortSignal.any([signal, AbortSignal.timeout(3000)])
			const reply = hello.parse(await request(peer.origin, "/peer/hello", {}, peer.token, deadline))
			if (!deadline.aborted && reply.desktopId === peer.id && negotiate(reply.capabilities))
				db.run("UPDATE peer_links SET status='active',code='' WHERE id=? AND token=? AND status='waiting' AND expires>?",
					[peer.id, peer.token, Date.now()])
		} catch {
			// Still awaiting confirmation, or offline. The next scan retries.
		} finally {
			checking.delete(peer.token)
		}
	}
	let discovery: Promise<ManagedPeer[]> | undefined
	const discover = function () {
		if (discovery) return discovery
		discovery = managed()
		const finished = function () { discovery = undefined }
		void discovery.then(finished, finished)
		return discovery
	}
	const peers = async function () {
		const result = new Map<string, { id: string; name: string }>()
		if (signal.aborted) return []
		for (const peer of local()) {
			if (peer.status === "waiting") void checkApproval(peer)
			if (peer.status === "active") result.set(peer.id, { id: peer.id, name: peer.name })
		}
		// A warm managed directory resolves immediately. On a cache miss, let
		// it populate for the next scan while local links continue to work.
		const lookup = discover()
		const remote = await (result.size || checking.size ? Promise.race([lookup, []]) : lookup).catch(() => [])
		if (signal.aborted) return []
		for (const peer of remote) result.set(peer.id, { id: peer.id, name: peer.name })
		return [...result.values()]
	}
	const peerRequest = async function (peerId: string, path: string, body: unknown, workspace?: string, abort?: AbortSignal) {
		const direct = local().find(p => p.id === peerId && p.status === "active")
		const last = db.query<{ origin: string }, [string]>("SELECT origin FROM routes WHERE id=?").get(peerId)
		const lifetime = AbortSignal.any([signal, abort ?? AbortSignal.timeout(30000)])
		const probe = async function (origin: string, key: string, cancel = lifetime) {
			try {
				const data = hello.parse(await request(origin, "/peer/hello", {}, key,
					AbortSignal.any([cancel, AbortSignal.timeout(3000)])))
				const common = negotiate(data.capabilities)
				if (!common?.features.includes(path === "/peer/ai" ? "remote-ai" : "replication")) throw new Paused(updateNeeded)
				if (data.desktopId === peerId) return { origin, key }
			} catch (error) {
				// A speculative probe can finish before the preferred route.
				// Surface incompatibility only if we select its result.
				if (error instanceof Paused) return error
			}
		}
		let route = direct && await probe(direct.origin, direct.token)
		if (!route) {
			const remote = (await discover()).find(p => p.id === peerId)
			if (remote) {
				const cancel = new AbortController()
				const previous = last?.origin === remote.endpoint
					? probe(remote.endpoint, remote.key, AbortSignal.any([lifetime, cancel.signal])) : undefined
				if (remote.direct) route = await probe(remote.direct, remote.key)
				route ??= await (previous ?? probe(remote.endpoint, remote.key))
				cancel.abort()
			}
		}
		lifetime.throwIfAborted()
		if (route instanceof Paused) throw route
		if (!route) throw Error("Desktop unavailable. Reconnect to resume.")
		if (direct && route.key === direct.token && authenticate(direct.token) !== peerId)
			throw new Denied("Desktop pairing was revoked.")
		if (last?.origin !== route.origin) db.run("INSERT OR REPLACE INTO routes VALUES(?,?)", [peerId, route.origin])
		return request(route.origin, path, body, route.key, lifetime, workspace)
	}
	return { authenticate, settings, receive, peers, peerRequest }
}
