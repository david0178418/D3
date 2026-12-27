import { Database } from "bun:sqlite"
import { z } from "zod"
import { afterEach, expect, test } from "bun:test"
import { createHash, randomBytes } from "node:crypto"
import { Registry } from "../managed/registry"
import { accountSchema, leaseSchema, peersSchema, sessionSchema, type ManagedSession } from "../src/managed-protocol"

const hour = 3600000
const dbs: Database[] = []
afterEach(() => {
	for (const db of dbs.splice(0)) db.close()
})
const device = () => ({ id: crypto.randomUUID(), name: "D3 test", proof: randomBytes(32).toString("hex") })
const service = function (max = 3, beforeAllocate?: (id: string) => void) {
	const db = new Database(":memory:")
	dbs.push(db)
	const sql = {
		exec(query: string, ...params: (string | number | null)[]) {
			if (query.includes("CREATE TABLE")) { db.exec(query); return [] }
			return db.query(query).all(...params)
		},
	}
	let now = Date.now()
	let capacity = max
	const alerts: object[] = []
	const removed: string[] = []
	let hold: Promise<void> | undefined
	const registry = new Registry(sql, {
		now: () => now, get capacity() { return capacity }, costUSD: 0,
		async clerk(bearer) { return bearer },
		async alert(event) { alerts.push(event) },
		provider: {
			async allocate(id) {
				beforeAllocate?.(id)
				return { endpoint: "https://" + id + ".example.invalid", token: "connector" }
			},
			async remove(id) { removed.push(id); await hold },
		},
	})
	const desktop = async function (machine = device(), account = "owner", enabled = true) {
		const verifier = randomBytes(32).toString("hex")
		const challenge = createHash("sha256").update(verifier).digest("hex")
		await registry.handle({ op: "confirm", challenge }, account)
		return sessionSchema.parse(await registry.handle({ op: "claim", verifier, desktop: machine, enabled }, ""))
	}
	const browser = async function (account = "owner") {
		return sessionSchema.parse(await registry.handle({ op: "login", browser: device() }, account))
	}
	const workspace = crypto.randomUUID()
	const invite = crypto.randomUUID()
	const beat = async function (session: ManagedSession, connected?: string, guest?: string) {
		const grants = guest ? [{ invite, account: guest }] : undefined
		return leaseSchema.parse(await registry.handle({
			op: "heartbeat", port: 4783, connected, inventory: [{ id: workspace, invitations: [invite], grants }],
		}, session.credential))
	}
	const connect = async function (session: ManagedSession, guest?: string) {
		const result = await beat(session)
		if (result.status !== "allocated" || !result.token) throw Error("Connector expected.")
		await beat(session, result.id, guest)
		return result
	}
	const discover = async (session: ManagedSession) => peersSchema.parse(await registry.handle({ op: "discover" }, session.credential))
	return {
		desktop, browser, beat, connect, discover, workspace, invite, registry, alerts, removed,
		advance: (millis: number) => { now += millis },
		resize: (slots: number) => { capacity = slots },
		block: (pending: Promise<void>) => { hold = pending },
	}
}

test("registration serializes slot claims and never charges browser or guest devices", async () => {
	const { desktop, browser, registry } = service()
	const first = await desktop()
	const attempts = await Promise.allSettled([desktop(), desktop(), desktop()])
	expect(attempts.filter((r) => r.status === "fulfilled")).toHaveLength(2)
	await Promise.all([browser(), browser(), browser("recipient")])
	const account = accountSchema.parse(await registry.handle({ op: "account" }, first.credential))
	expect(account.devices).toHaveLength(5)
	await registry.handle({ op: "signout" }, first.credential)
	await expect(desktop()).rejects.toThrow("Three registered")
	const second = attempts.find((r) => r.status === "fulfilled")
	if (!second) throw Error("Missing second desktop.")
	await registry.handle({ op: "unregister" }, second.value.credential)
	expect((await desktop()).account).toBe(first.account)
})

test("approval, scoped owner authentication and account boundaries survive device reuse", async () => {
	const { desktop, browser, connect, discover, registry, invite, workspace } = service()
	const machine = device()
	const host = await desktop(machine)
	const recipient = await browser("recipient")
	await connect(host, recipient.account)
	expect(await discover(recipient)).toHaveLength(0)
	expect(await registry.handle({ op: "grants" }, recipient.credential)).toEqual([{ invite, workspace }])
	expect(await registry.handle({ op: "identify", key: recipient.key }, host.credential)).toMatchObject({ account: recipient.account })
	await registry.handle({ op: "policy", review: true }, host.credential)
	const viewer = await browser()
	await expect(discover(viewer)).rejects.toThrow("Waiting for approval")
	await registry.handle({ op: "decide", device: viewer.device, approve: true }, host.credential)
	const [peer] = await discover(viewer)
	if (!peer) throw Error("Expected an approved route.")
	expect(peer.workspaces).toEqual([workspace])
	const command = { op: "authorize", key: peer.key }
	expect(await registry.handle(command, host.credential)).toEqual({ account: host.account, desktop: false, device: viewer.device })
	await registry.handle({ op: "decide", device: viewer.device, approve: false }, host.credential)
	expect(await registry.handle(command, host.credential)).toBeNull()
	await expect(discover(viewer)).rejects.toThrow("revoked")
	await registry.handle({ op: "signout" }, host.credential)
	await expect(desktop(machine, "recipient")).rejects.toThrow("another D3 account")
	const signedIn = await desktop(machine, "owner", false)
	expect(await discover(signedIn)).toEqual([])
	expect(await registry.handle({ op: "lookup", invite }, "")).toEqual([])
})

test("a changed desktop inventory drops withdrawn grants without removing another replica's routes", async () => {
	const { desktop, browser, connect, beat, registry, invite, workspace } = service()
	const host = await desktop()
	const guest = await browser("recipient")
	const primary = await connect(host, guest.account)
	const backup = await connect(await desktop())
	const grants = () => registry.handle({ op: "grants" }, guest.credential)
	expect(await grants()).toEqual([{ invite, workspace }])
	await beat(host, primary.id)
	expect(await grants()).toEqual([])
	await registry.handle({ op: "heartbeat", port: 4783, connected: primary.id, inventory: [] }, host.credential)
	expect(await registry.handle({ op: "lookup", invite }, "")).toEqual([backup.endpoint])
})

test("a provider failure backs off, holds the last slot and retries the same tunnel", async () => {
	const attempts: string[] = []
	const { desktop, beat, advance } = service(1, function (id) {
		attempts.push(id)
		if (attempts.length === 1) throw Error("Provider unavailable")
	})
	const host = await desktop()
	await expect(beat(host)).rejects.toThrow("Provider unavailable")
	advance(45000)
	expect((await beat(host)).status).toBe("provisioning")
	expect((await beat(await desktop())).status).toBe("waiting")
	advance(90000)
	expect(await beat(host)).toMatchObject({ status: "allocated", id: attempts[0], token: "connector" })
})

test("a returning desktop keeps its route until cleanup wins, then uses a new endpoint with the original invitation", async () => {
	const { desktop, connect, beat, registry, invite, removed, advance, block } = service(2)
	const host = await desktop()
	const lease = await connect(host)
	const idle = await desktop()
	await beat(idle)
	expect((await beat(await desktop())).status).toBe("waiting")
	advance(hour)
	await registry.tick()
	expect(removed).toHaveLength(1)
	advance(hour)
	await beat(host, lease.id)
	await registry.tick()
	expect(removed).not.toContain(lease.id)
	advance(2 * hour)
	const pending = Promise.withResolvers<void>()
	block(pending.promise)
	const cleanup = registry.tick()
	const replacement = await connect(host)
	pending.resolve()
	await cleanup
	expect(replacement.endpoint).not.toBe(lease.endpoint)
	expect(await registry.handle({ op: "lookup", invite }, "")).toEqual([replacement.endpoint])
	expect(registry.stats().allocated).toBe(1)
})

test("capacity alerts cover jumps, sustained saturation, recovery and renewed crossing without identifying users", async () => {
	const { desktop, connect, registry, alerts, resize } = service(100)
	const host = await desktop()
	await connect(host)
	await registry.tick()
	expect(alerts).toHaveLength(0)
	resize(20)
	await registry.tick()
	resize(1)
	await registry.tick()
	await registry.tick()
	expect(alerts.map((event) => z.object({ level: z.number() }).parse(event).level)).toEqual([5, 70, 85, 95])
	expect(registry.stats().saturated).toBe(true)
	resize(2)
	await registry.tick()
	resize(1)
	await registry.tick()
	expect(alerts).toHaveLength(7)
	for (const payload of alerts) expect(Object.keys(payload).sort()).toEqual([
		"allocated", "capacity", "costUSD", "errors", "id", "level", "online", "percent", "requests", "saturated",
	])
})
