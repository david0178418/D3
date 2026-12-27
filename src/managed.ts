import { createHash, randomBytes } from "node:crypto"
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { hostname } from "node:os"
import { dirname, join } from "node:path"
import { z } from "zod"
import { Denied } from "./bindings"
import {
	accountSchema, challenge, coordinate, inventorySchema, leaseSchema, managedCommand, ManagedFailure,
	managedIdentity, peersSchema, secureOrigin, sessionSchema, type ManagedPeer, type ManagedSession,
} from "./managed-protocol"

declare const D3_PACKAGED_COMPANION: string
const packaged = typeof D3_PACKAGED_COMPANION === "string" ? D3_PACKAGED_COMPANION : ""

type Options = {
	root: string
	local: string
	desktopId: string
	signal: AbortSignal
	inventory: () => z.infer<typeof inventorySchema>
}
const preferences = z.object({
	proof: challenge, enabled: z.boolean(), origin: secureOrigin.optional(), session: sessionSchema.optional(),
})
const fresh = () => randomBytes(32).toString("hex")

const openSignIn = function (link: string) {
	if (process.env.NO_OPEN_BROWSER) return
	const launcher = process.platform === "win32" ? ["rundll32.exe", "url.dll,FileProtocolHandler"] : ["xdg-open"]
	try {
		Bun.spawn([...launcher, link], {
			env: { ...process.env, BROWSER: undefined },
			windowsHide: true, stdin: "ignore", stdout: "ignore", stderr: "ignore",
		}).unref()
	} catch {
		// The settings panel also provides the URL and confirmation code.
	}
}

const executable = function () {
	const name = process.platform === "win32" ? "cloudflared.exe" : "cloudflared"
	const bundled = join(dirname(process.execPath), name)
	const binary = process.env.D3_CLOUDFLARED || (Bun.isStandaloneExecutable && existsSync(bundled) ? bundled : Bun.which(name))
	if (!binary || !existsSync(binary)) throw Error("Install cloudflared to enable managed connections.")
	return binary
}
const connect = function (binary: string, id: string, token: string) {
	// Use a private, loopback-only readiness socket, independent of the D3 port.
	const temp = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response(null, { status: 404 }) })
	const metrics = "127.0.0.1:" + temp.port
	temp.stop(true)
	const child = Bun.spawn([binary, "tunnel", "--no-autoupdate", "--metrics", metrics, "run"], {
		env: { TUNNEL_TOKEN: token, SYSTEMROOT: process.env.SYSTEMROOT, PATH: process.env.PATH },
		windowsHide: true, stdin: "ignore", stdout: "ignore", stderr: "ignore",
	})
	return {
		id, child, startingUntil: Date.now() + 30000,
		async ready() {
			try {
				const res = await fetch("http://" + metrics + "/ready", { redirect: "error", signal: AbortSignal.timeout(1200) })
				return child.exitCode === null && res.ok
			} catch {
				return false
			}
		},
		stop() {
			if (child.exitCode !== null) return
			child.kill("SIGTERM")
			const force = setTimeout(() => { if (child.exitCode === null) child.kill("SIGKILL") }, 2000)
			void child.exited.finally(() => clearTimeout(force))
		},
	}
}

export const createManaged = function ({ root, local, desktopId, signal, inventory }: Options) {
	const path = join(root, "managed.json")
	const origin = secureOrigin.safeParse((process.env.D3_COMPANION_ORIGIN ?? packaged) || undefined).data
	const direct = secureOrigin.safeParse(process.env.D3_ORIGIN).data
	const config = existsSync(path) ? preferences.parse(JSON.parse(readFileSync(path, "utf8")))
		: { proof: fresh(), enabled: true, origin, session: undefined }
	if (config.origin !== origin || config.session?.device !== desktopId) config.session = undefined
	const save = function () {
		const temp = path + "." + crypto.randomUUID()
		writeFileSync(temp, JSON.stringify(config), { flag: "wx", mode: 0o600, flush: true })
		renameSync(temp, path)
	}
	let user: z.infer<typeof accountSchema> | undefined
	let login: { verifier: string; link: string; expires: number } | undefined
	let connector: ReturnType<typeof connect> | undefined
	let endpoint: string | undefined
	let status = origin ? "Sign in to register this desktop." : "Managed access is not configured on this installation."
	let generation = 0
	let refreshing = false
	let retryAt = 0
	let cache: { until: number; peers: ManagedPeer[] } | undefined
	const enabled = () => !!(origin && config.enabled && config.session && config.session.expires > Date.now() && !signal.aborted)
	const disconnect = function () {
		generation++
		cache = undefined
		connector?.stop()
		connector = undefined
		endpoint = undefined
	}
	const drop = function () {
		disconnect()
		config.session = undefined
		user = undefined
		save()
	}
	const request = async function (command: unknown, session?: ManagedSession) {
		if (!origin) throw new Denied("Managed access is not configured.")
		try {
			return await coordinate(origin, command, session?.credential, signal)
		} catch (e) {
			if (e instanceof ManagedFailure && e.status === 401 && session && config.session === session) {
				drop()
				status = "D3 sign-in expired or was revoked. Local work is still here."
			}
			throw e
		}
	}
	const attempt = async function () {
		const pending = login
		if (!pending) return
		if (Date.now() >= pending.expires) {
			login = undefined
			status = "Sign-in timed out. Try again."
			return
		}
		const answer = await request({
			op: "claim", verifier: pending.verifier, enabled: config.enabled,
			desktop: { id: desktopId, proof: config.proof, name: hostname().slice(0, 80) || "Desktop" },
		})
		if (pending !== login || z.object({ waiting: z.literal(true) }).safeParse(answer).success) return
		config.session = sessionSchema.parse(answer)
		login = undefined
		save()
	}
	const pulse = async function () {
		await attempt()
		const current = config.session
		const version = generation
		if (!current || signal.aborted) return
		if (current.expires <= Date.now()) {
			drop()
			status = "Sign in again to reconnect. Local work is still here."
			return
		}
		const account = accountSchema.parse(await request({ op: "account" }, current))
		if (version !== generation) return
		user = account
		if (!config.enabled) {
			status = "Managed access is off. Local pairings are unchanged."
			return
		}
		if (!account.approved) {
			status = "Approve this device from a registered desktop."
			return
		}
		const binary = executable()
		const process = connector
		const connected = process && await process.ready() ? process.id : undefined
		if (version !== generation) return
		// The connector may still be establishing its first edge connection.
		// Do not recreate the tunnel or claim it is reachable during startup.
		if (!connected && process && process.child.exitCode === null && Date.now() < process.startingUntil) return
		if (connected && process) process.startingUntil = 0
		const lease = leaseSchema.parse(await request({
			op: "heartbeat", inventory: inventory(), direct, connected, port: Number(new URL(local).port),
		}, current))
		if (version !== generation || !enabled()) return
		if (lease.status !== "allocated") {
			status = lease.status === "waiting" ? "Tunnel capacity is full. D3 will retry automatically."
				: lease.status === "approval" ? "Waiting for device approval." : "Preparing remote access…"
			return
		}
		if (connected !== lease.id && lease.token) {
			connector?.stop()
			endpoint = undefined
			connector = connect(binary, lease.id, lease.token)
			const child = connector.child
			void child.exited.then(() => {
				if (connector?.child !== child) return
				connector = undefined
				endpoint = undefined
				status = "Tunnel disconnected. D3 will retry automatically."
			})
		}
		endpoint = lease.endpoint
		status = connected === lease.id ? "Remote access connected." : "Connecting to Cloudflare…"
	}
	const refresh = async function () {
		if (refreshing || !origin || signal.aborted) return
		if (Date.now() < retryAt && (!login || login.expires > Date.now())) return
		refreshing = true
		const version = generation
		try {
			await pulse()
		} catch (e) {
			if (version !== generation) return
			if (e instanceof ManagedFailure && e.status === 429) {
				// The browser may already have confirmed. Keep the verifier
				// until the original deadline and wait for the rate window.
				retryAt = Date.now() + 60000
			} else if (e instanceof ManagedFailure && e.status < 500) login = undefined
			status = e instanceof ManagedFailure || (e instanceof Error && e.message.startsWith("Install cloudflared"))
				? e.message : "Remote access is unavailable. D3 will retry automatically."
		} finally {
			refreshing = false
		}
	}
	let timer: ReturnType<typeof setTimeout> | undefined
	const schedule = function (delay: number) {
		clearTimeout(timer)
		if (signal.aborted || !origin) return
		const next = Math.max(Date.now() + delay, retryAt)
		const wake = login ? Math.min(login.expires, next) : next
		timer = setTimeout(async () => {
			await refresh()
			const starting = connector && Date.now() < connector.startingUntil
			if (login || config.session) schedule(login || starting ? 2500 : 45000)
		}, Math.max(0, wake - Date.now()))
	}
	if (config.session) schedule(0)
	signal.addEventListener("abort", () => { clearTimeout(timer); disconnect() }, { once: true })

	const handle = async function (body: unknown) {
		const cmd = managedCommand.parse(body)
		const session = config.session
		if (cmd.op === "start" && origin && !session) {
			const verifier = fresh()
			const code = createHash("sha256").update(verifier).digest("hex")
			config.origin = origin
			save()
			login = { verifier, link: origin + "/sign-in#confirm=" + code, expires: Date.now() + 300000 }
			openSignIn(login.link)
			status = "Confirm code " + code.slice(0, 8) + " in your browser."
			schedule(1000)
		}
		if (cmd.op === "cancel") {
			login = undefined
			status = "Sign-in cancelled."
		}
		if (session) {
			try {
				if (cmd.op === "enable") {
					disconnect()
					config.enabled = cmd.enabled
					save()
					if (!cmd.enabled) {
						status = "Managed access is off."
						await request({ op: "disable" }, session)
					} else schedule(0)
				}
				if (cmd.op === "policy" || cmd.op === "decide") {
					const updated = accountSchema.parse(await request(cmd, session))
					if (config.session === session) user = updated
					cache = undefined
				}
				if (cmd.op === "signout" || cmd.op === "unregister") {
					disconnect()
					clearTimeout(timer)
					if (cmd.op === "signout") drop()
					try {
						await request(cmd, session)
					} catch (e) {
						if (cmd.op === "unregister") { schedule(0); throw e }
					}
					if (cmd.op === "unregister") drop()
					status = cmd.op === "unregister" ? "Desktop unregistered." : "Signed out. Registration and local work retained."
				}
			} catch (e) {
				throw new Denied(e instanceof ManagedFailure ? e.message : "Could not contact D3. Check your connection.")
			}
		}
		return { configured: !!origin, enabled: config.enabled, status, user, link: login?.link, identity: config.session?.key }
	}
	const validate = async function (op: "authorize" | "identify", key: string) {
		const session = config.session
		if (!session || !enabled() || !key.startsWith(op === "authorize" ? "d3m." : "d3g.")) return
		const result = await request({ op, key }, session)
		if (session !== config.session || !enabled() || result === null) return
		return managedIdentity.parse(result)
	}
	return {
		origin, handle, refresh,
		get enabled() { return enabled() },
		get endpoint() { return enabled() ? endpoint : undefined },
		get account() { return config.session?.account },
		authorize: (key: string) => validate("authorize", key),
		identify: async (key: string) => (await validate("identify", key))?.account,
		async peers(): Promise<ManagedPeer[]> {
			const session = config.session
			if (!session || !enabled()) return []
			if (cache && cache.until > Date.now()) return cache.peers
			const peers = peersSchema.parse(await request({ op: "discover" }, session))
			if (session !== config.session || !enabled()) return []
			cache = { peers, until: Date.now() + 45000 }
			return peers
		},
	}
}
