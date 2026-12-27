import { z } from "zod"
import { challenge, inventorySchema, registration, secureOrigin } from "../src/managed-protocol"
import type { TunnelProvider } from "./cloudflare"

type Sqlite = { exec: (text: string, ...values: (string | number | null)[]) => Iterable<unknown> }
type Configuration = {
	capacity: number
	costUSD: number
	alert: (event: object) => Promise<void>
	provider: TunnelProvider
	clerk: (token: string) => Promise<string>
	now: () => number
}
const command = z.discriminatedUnion("op", [
	z.strictObject({ op: z.literal("login"), browser: registration }),
	z.strictObject({ op: z.literal("confirm"), challenge }),
	z.strictObject({ op: z.literal("claim"), verifier: challenge, desktop: registration, enabled: z.boolean() }),
	z.strictObject({ op: z.literal("signout") }),
	z.strictObject({ op: z.literal("unregister") }),
	z.strictObject({ op: z.literal("disable") }),
	z.strictObject({ op: z.literal("account") }),
	z.strictObject({ op: z.literal("policy"), review: z.boolean() }),
	z.strictObject({ op: z.literal("decide"), device: z.uuid(), approve: z.boolean() }),
	z.strictObject({ op: z.literal("heartbeat"), inventory: inventorySchema, port: z.number().int().min(1024).max(65535),
		direct: secureOrigin.optional(), connected: z.uuid().optional() }),
	z.strictObject({ op: z.literal("discover") }),
	z.strictObject({ op: z.literal("lookup"), invite: z.uuid() }),
	z.strictObject({ op: z.literal("grants") }),
	z.strictObject({ op: z.literal("authorize"), key: z.string().startsWith("d3m.").max(100) }),
	z.strictObject({ op: z.literal("identify"), key: z.string().startsWith("d3g.").max(100) }),
])

const member = z.object({
	id: z.string(), account: z.string(), desktop: z.number(), approved: z.number(), enabled: z.number(),
	name: z.string(), proof: z.string(), expires: z.number(), direct: z.string().nullable(),
})
const allocation = z.object({
	id: z.string(), device: z.string().nullable(), created: z.number(), seen: z.number().nullable(),
	endpoint: z.string().nullable(), port: z.number(), busy: z.number(),
})
const route = z.object({ workspace: z.string(), invite: z.string().nullable(), recipient: z.string().nullable() })
const routeKey = function ({ workspace, invite, recipient }: z.infer<typeof route>) {
	return JSON.stringify([workspace, invite, recipient])
}
const count = z.object({ count: z.number() })
const onlineFor = 120000
const hour = 3600000
const thresholds = [5, 70, 85, 95]
const random = () => crypto.randomUUID().replaceAll("-", "") + crypto.randomUUID().replaceAll("-", "")
const hash = async function (value: string) {
	const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value))
	return Array.from(new Uint8Array(bytes), (n) => n.toString(16).padStart(2, "0")).join("")
}

export class Refusal extends Error {
	constructor(message: string, readonly status = 403) { super(message) }
}

// The singleton Durable Object serializes SQLite mutations until an await. Check
// session and lease ownership again at every external provisioning boundary.
export class Registry {
	constructor(private sql: Sqlite, private config: Configuration) {
		sql.exec(`
			CREATE TABLE IF NOT EXISTS accounts(id TEXT PRIMARY KEY, clerk TEXT UNIQUE, review INTEGER DEFAULT 0);
			CREATE TABLE IF NOT EXISTS claims(challenge TEXT PRIMARY KEY, account TEXT, expires INTEGER);
			CREATE TABLE IF NOT EXISTS devices(id TEXT PRIMARY KEY, account TEXT, desktop INTEGER, name TEXT,
				proof TEXT, approved INTEGER, enabled INTEGER, credential TEXT UNIQUE, guest TEXT UNIQUE, expires INTEGER, direct TEXT);
			CREATE INDEX IF NOT EXISTS owner ON devices(account);
			CREATE TABLE IF NOT EXISTS access(key TEXT PRIMARY KEY, source TEXT, target TEXT);
			CREATE TABLE IF NOT EXISTS routes(device TEXT, workspace TEXT, invite TEXT, recipient TEXT);
			CREATE INDEX IF NOT EXISTS host ON routes(device);
			CREATE INDEX IF NOT EXISTS invitation ON routes(invite);
			CREATE TABLE IF NOT EXISTS leases(id TEXT PRIMARY KEY, device TEXT UNIQUE, created INTEGER,
				seen INTEGER, endpoint TEXT, port INTEGER, busy INTEGER DEFAULT 0);
			CREATE TABLE IF NOT EXISTS totals(id INTEGER PRIMARY KEY, requests INTEGER, errors INTEGER);
			INSERT OR IGNORE INTO totals VALUES (1,0,0);
			CREATE TABLE IF NOT EXISTS alarms(level INTEGER PRIMARY KEY);
			CREATE TABLE IF NOT EXISTS outbox(id TEXT PRIMARY KEY, payload TEXT);
		`)
	}
	private read<T>(schema: z.ZodType<T>, query: string, ...params: (string | number | null)[]) {
		return Array.from(this.sql.exec(query, ...params), (v) => schema.parse(v))
	}
	private total(query: string, ...params: (string | number)[]) {
		return this.read(count, "SELECT count(*) count FROM " + query, ...params)[0]?.count ?? 0
	}
	private current(credential: string) {
		const user = this.read(member, "SELECT * FROM devices WHERE credential=? AND expires>?", credential, this.config.now())[0]
		if (!user) throw new Refusal("D3 sign-in expired or revoked. Sign in again.", 401)
		return user
	}
	private clear(id: string) {
		this.sql.exec("DELETE FROM access WHERE source=? OR target=?", id, id)
		this.sql.exec("DELETE FROM routes WHERE device=?", id)
		this.sql.exec("UPDATE devices SET credential=NULL, guest=NULL, expires=0, enabled=0 WHERE id=?", id)
	}
	private remove(id: string) {
		this.clear(id)
		this.sql.exec("DELETE FROM devices WHERE id=?", id)
		this.sql.exec("UPDATE leases SET device=NULL WHERE device=?", id)
	}
	private review(account: string) {
		return this.total("accounts WHERE id=? AND review=1", account) > 0
	}
	private async login(cmd: Extract<z.infer<typeof command>, {op:"login"|"claim"|"confirm"}>, bearer: string) {
		const now = this.config.now()
		let account: string
		if (cmd.op === "claim") {
			const digest = await hash(cmd.verifier)
			const claim = this.read(z.object({ account: z.string() }),
				"DELETE FROM claims WHERE challenge=? AND expires>? RETURNING account", digest, now)[0]
			if (!claim) return { waiting: true }
			account = claim.account
		} else {
			const subject = await this.config.clerk(bearer)
			this.sql.exec("INSERT OR IGNORE INTO accounts(id, clerk) VALUES(?,?)", crypto.randomUUID(), subject)
			const row = this.read(z.object({ id: z.string() }), "SELECT id FROM accounts WHERE clerk=?", subject)[0]
			if (!row) throw Error("Unavailable account.")
			account = row.id
			if (cmd.op === "confirm") {
				this.sql.exec("INSERT OR IGNORE INTO claims VALUES(?,?,?)", cmd.challenge, account, now + 5 * 60000)
				return {}
			}
		}
		const desktop = cmd.op === "claim"
		const device = desktop ? cmd.desktop : cmd.browser
		const credential = "d3s." + random(), key = "d3g." + random()
		const [session, guest, proof] = await Promise.all([hash(credential), hash(key), hash(device.proof)])
		const old = this.read(member, "SELECT * FROM devices WHERE id=?", device.id)[0]
		if (old && (old.proof !== proof || old.account !== account || !!old.desktop !== desktop))
			throw new Refusal("This device belongs to another D3 account. Unregister there first.")
		// No await between counting and inserting. Browser IDs never consume a slot.
		const desktops = this.total("devices WHERE desktop=1 AND account=?", account)
		if (!old && desktop && desktops >= 3) throw new Refusal("Three registered desktops. Unregister a desktop first.", 409)
		const approved = old?.approved ?? Number(!this.review(account) || (desktop && !desktops))
		const expires = now + (desktop ? 30 : 7) * 24 * hour
		this.clear(device.id)
		this.sql.exec("INSERT OR REPLACE INTO devices VALUES(?,?,?,?,?,?,?,?,?,?,NULL)",
			device.id, account, Number(desktop), device.name, proof, approved,
			Number(!desktop || cmd.enabled), session, guest, expires)
		return { account, device: device.id, credential, key, expires }
	}
	private live(account?: string) {
		return this.read(member.extend({ endpoint: z.string() }), `
			SELECT d.*, l.endpoint FROM devices d JOIN leases l ON l.device=d.id
			WHERE l.seen>? AND d.expires>? AND d.approved=1 AND d.enabled=1 AND l.endpoint IS NOT NULL
			AND (? IS NULL OR d.account=?)`,
		this.config.now() - onlineFor, this.config.now(), account ?? null, account ?? null)
	}
	private async discover(credential: string, bearer: string) {
		const user = this.current(credential)
		if (!user.approved) throw new Refusal("Waiting for approval on another desktop.")
		if (!user.enabled) return []
		const peers = this.live(user.account).filter((peer) => peer.id !== user.id)
		return Promise.all(peers.map(async (peer) => {
			const key = "d3m." + await hash(bearer + ":" + peer.id)
			const digest = await hash(key)
			this.current(credential)
			// The key is deterministic for this session and peer. Revocation removes the row.
			this.sql.exec("INSERT OR IGNORE INTO access VALUES(?,?,?)", digest, user.id, peer.id)
			const workspaces = this.read(z.object({ workspace: z.string() }),
				"SELECT DISTINCT workspace FROM routes WHERE device=?", peer.id)
			return { id: peer.id, name: peer.name, endpoint: peer.endpoint, direct: peer.direct ?? undefined,
				workspaces: workspaces.map((r) => r.workspace), key }
		}))
	}
	private updateRoutes(device: string, inventory: z.infer<typeof inventorySchema>) {
		// Heartbeats carry a full inventory. Deleting and recreating even unchanged
		// routes can exhaust the daily SQLite write allowance on one desktop.
		const wanted = new Map<string, z.infer<typeof route>>()
		for (const workspace of inventory) {
			const recipients = new Map(workspace.grants?.map((g) => [g.invite, g.account]))
			const entry = { workspace: workspace.id, invite: null, recipient: null }
			wanted.set(routeKey(entry), entry)
			for (const invite of workspace.invitations) {
				const item = { workspace: workspace.id, invite, recipient: recipients.get(invite) ?? null }
				wanted.set(routeKey(item), item)
			}
		}
		const current = this.read(route.extend({ rowid: z.number() }),
			"SELECT rowid, workspace, invite, recipient FROM routes WHERE device=?", device)
		for (const item of current)
			if (!wanted.delete(routeKey(item))) this.sql.exec("DELETE FROM routes WHERE rowid=?", item.rowid)
		for (const item of wanted.values())
			this.sql.exec("INSERT INTO routes VALUES(?,?,?,?)", device, item.workspace, item.invite, item.recipient)
	}
	private async heartbeat(credential: string, cmd: Extract<z.infer<typeof command>, {op:"heartbeat"}>) {
		const user = this.current(credential)
		if (!user.approved) return { status: "approval" }
		const now = this.config.now()
		const sql = this.sql
		const direct = cmd.direct ?? null
		if (!user.enabled || user.direct !== direct)
			sql.exec("UPDATE devices SET enabled=1,direct=? WHERE id=?", direct, user.id)
		this.updateRoutes(user.id, cmd.inventory)
		let lease = this.read(allocation, "SELECT * FROM leases WHERE device=?", user.id)[0]
		if (!lease) {
			if (this.total("leases") >= this.config.capacity) return { status: "waiting" }
			lease = { id: crypto.randomUUID(), device: user.id, created: now, seen: null, endpoint: null, port: cmd.port, busy: 0 }
			sql.exec("INSERT INTO leases VALUES(?,?,?,NULL,NULL,?,0)", lease.id, user.id, now, cmd.port)
			this.observe()
		}
		if (lease.busy > now) return { status: "provisioning" }
		if (cmd.connected === lease.id && lease.endpoint && lease.port === cmd.port) {
			sql.exec("UPDATE leases SET seen=? WHERE id=?", now, lease.id)
			return { status: "allocated", id: lease.id, endpoint: lease.endpoint }
		}
		sql.exec("UPDATE leases SET busy=? WHERE id=?", now + 120000, lease.id)
		// A provider failure retains the reservation and the retry delay. A
		// successful call releases the lock even if registration changed meanwhile.
		const result = await this.config.provider.allocate(lease.id, cmd.port)
		try {
			if (!this.current(credential).enabled || !this.total("leases WHERE id=? AND device=?", lease.id, user.id))
				throw new Refusal("Access stopped.")
			sql.exec("UPDATE leases SET endpoint=?,port=? WHERE id=?", result.endpoint, cmd.port, lease.id)
			return { status: "allocated", id: lease.id, ...result }
		} finally {
			sql.exec("UPDATE leases SET busy=0 WHERE id=?", lease.id)
		}
	}
	async handle(body: unknown, bearer: string) {
		this.sql.exec("UPDATE totals SET requests=requests+1")
		const cmd = command.parse(body)
		if (cmd.op === "login" || cmd.op === "claim" || cmd.op === "confirm") return this.login(cmd, bearer)
		if (cmd.op === "lookup") {
			return this.read(z.object({ endpoint: secureOrigin }), `
				SELECT DISTINCT l.endpoint FROM routes r JOIN leases l ON r.device=l.device JOIN devices d ON r.device=d.id
				WHERE r.invite=? AND l.seen>? AND l.endpoint IS NOT NULL AND d.expires>? AND d.approved=1 AND d.enabled=1`,
			cmd.invite, this.config.now() - onlineFor, this.config.now()).map((row) => row.endpoint)
		}
		const credential = await hash(bearer)
		const user = this.current(credential)
		if (cmd.op === "signout") {
			this.clear(user.id)
			return {}
		}
		if (cmd.op === "grants")
			return this.read(z.object({ workspace: z.string(), invite: z.string() }),
				"SELECT DISTINCT workspace,invite FROM routes WHERE recipient=?", user.account)
		if (cmd.op === "discover") return this.discover(credential, bearer)
		if (!user.desktop) throw new Refusal("Use a registered desktop.")
		if (cmd.op === "unregister") {
			this.remove(user.id)
			return {}
		}
		if (cmd.op === "disable") {
			this.sql.exec("UPDATE devices SET enabled=0 WHERE id=?", user.id)
			this.sql.exec("DELETE FROM access WHERE source=? OR target=?", user.id, user.id)
			return {}
		}
		if (cmd.op === "heartbeat") return this.heartbeat(credential, cmd)
		if (!user.approved && cmd.op !== "account") throw new Refusal("Waiting for approval.")
		if (cmd.op === "authorize" || cmd.op === "identify") {
			const digest = await hash(cmd.key)
			const host = this.current(credential)
			if (!host.enabled) return null
			const now = this.config.now()
			const source = cmd.op === "identify"
				? this.read(member, "SELECT * FROM devices WHERE guest=? AND expires>?", digest, now)[0]
				: this.read(member, `SELECT d.* FROM devices d JOIN access a ON d.id=a.source
					WHERE a.key=? AND a.target=? AND d.account=? AND d.approved=1 AND d.enabled=1 AND d.expires>?`,
				digest, host.id, host.account, now)[0]
			return source ? { account: source.account, device: source.id, desktop: !!source.desktop } : null
		}
		if (cmd.op === "policy") this.sql.exec("UPDATE accounts SET review=? WHERE id=?", Number(cmd.review), user.account)
		if (cmd.op === "decide") {
			if (cmd.device === user.id || !this.total("devices WHERE id=? AND account=?", cmd.device, user.account))
				throw new Refusal("Unknown device.")
			if (cmd.approve) this.sql.exec("UPDATE devices SET approved=1 WHERE id=?", cmd.device)
			else this.remove(cmd.device)
		}
		const online = new Set(this.live(user.account).map((item) => item.id))
		const devices = user.approved ? this.read(member, "SELECT * FROM devices WHERE account=?", user.account) : []
		return {
			account: user.account, device: user.id, approved: !!user.approved, review: this.review(user.account),
			devices: devices.map((device) => ({
				id: device.id, name: device.name, desktop: !!device.desktop, approved: !!device.approved,
				online: device.desktop ? online.has(device.id) : device.expires > this.config.now(),
			})),
		}
	}
	failure() { this.sql.exec("UPDATE totals SET errors=errors+1") }
	stats() {
		const values = this.read(z.object({ requests: z.number(), errors: z.number() }), "SELECT * FROM totals")[0]
		const allocated = this.total("leases"), capacity = this.config.capacity
		return { ...values, allocated, capacity, online: this.live().length, saturated: allocated >= capacity,
			costUSD: this.config.costUSD, percent: capacity ? 100 * allocated / capacity : allocated ? 100 : 0 }
	}
	private observe() {
		const stats = this.stats()
		for (const level of thresholds) {
			if (stats.percent < level) {
				this.sql.exec("DELETE FROM alarms WHERE level=?", level)
			} else if (!this.total("alarms WHERE level=?", level)) {
				this.sql.exec("INSERT INTO alarms VALUES(?)", level)
				const id = crypto.randomUUID()
				this.sql.exec("INSERT INTO outbox VALUES(?,?)", id, JSON.stringify({ id, level, ...stats }))
			}
		}
	}
	async tick() {
		const now = this.config.now()
		this.sql.exec("DELETE FROM claims WHERE expires<=?", now)
		// Detach expired allocations synchronously before any external deletes.
		// Reconnection gets a fresh hostname. Cleanup is bound only to the old ID.
		this.sql.exec(`UPDATE leases SET device=NULL WHERE device IS NOT NULL AND busy<=? AND
			((seen IS NULL AND created<=?) OR seen<=?)`, now, now - hour, now - 2 * hour)
		this.observe()
		const expired = this.read(allocation, "SELECT * FROM leases WHERE device IS NULL AND busy<=? LIMIT 6", now)
		for (const old of expired) {
			this.sql.exec("UPDATE leases SET busy=? WHERE id=?", now + 120000, old.id)
			try {
				await this.config.provider.remove(old.id)
				this.sql.exec("DELETE FROM leases WHERE id=? AND device IS NULL", old.id)
			} catch {
				this.failure()
			}
		}
		this.observe()
		const events = this.read(z.object({ id: z.string(), payload: z.string() }), "SELECT * FROM outbox LIMIT 8")
		for (const event of events) {
			try {
				await this.config.alert(z.record(z.string(), z.unknown()).parse(JSON.parse(event.payload)))
				this.sql.exec("DELETE FROM outbox WHERE id=?", event.id)
			} catch { this.failure() }
		}
	}
}
