import { createRemoteJWKSet, jwtVerify } from "jose"
import { z } from "zod"
import { isolationHeaders } from "../src/isolation"
import { cloudflare, type ProviderConfig } from "./cloudflare"
import { Refusal, Registry } from "./registry"
import { signIn } from "./sign-in"

type Dispatch = { fetch: (request: Request) => Promise<Response> }
type Environment = ProviderConfig & {
	ASSETS: Dispatch
	COORDINATION: { getByName: (name: string) => Dispatch }
	REQUEST_LIMIT?: { limit: (options: { key: string }) => Promise<{ success: boolean }> }
	CLERK_ISSUER: string
	CLERK_PUBLISHABLE_KEY: string
	COMPANION_ORIGIN: string
	CAPACITY: string
	MONTH_TO_DATE_USD: string
	ALERT_URL?: string
	ALERT_FALLBACK?: string
	OPERATOR_TOKEN: string
}

const noStore = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" }
const json = (data: unknown, status = 200) => Response.json(data, { status, headers: noStore })
const unavailable = () => json({ error: "Remote access is unavailable. D3 will retry." }, 503)

export class Coordination {
	private registry: Registry
	constructor(state: { storage: { sql: ConstructorParameters<typeof Registry>[0] } }, private env: Environment) {
		const jwks = createRemoteJWKSet(new URL("/.well-known/jwks.json", env.CLERK_ISSUER))
		this.registry = new Registry(state.storage.sql, {
			now: Date.now, provider: cloudflare(env),
			capacity: z.coerce.number().int().nonnegative().parse(env.CAPACITY),
			costUSD: z.coerce.number().nonnegative().parse(env.MONTH_TO_DATE_USD),
			async clerk(token) {
				try {
					const { payload } = await jwtVerify(token, jwks, {
						issuer: env.CLERK_ISSUER, algorithms: ["RS256"], requiredClaims: ["exp", "nbf", "sub", "azp"],
					})
					if (payload.sub && payload.azp === env.COMPANION_ORIGIN && payload.sts !== "pending") return payload.sub
				} catch {
					// Never return token verification details.
				}
				throw new Refusal("Sign in to D3 again.", 401)
			},
			async alert(event) {
				if (!env.ALERT_URL && env.ALERT_FALLBACK === "workers-logs") {
					console.warn("D3 capacity alert", event)
					return
				}
				if (!env.ALERT_URL?.startsWith("https://")) throw Error("No alert destination.")
				const res = await fetch(env.ALERT_URL, {
					method: "POST", headers: { "Content-Type": "application/json" },
					body: JSON.stringify(event), redirect: "error", signal: AbortSignal.timeout(5000),
				})
				if (!res.ok) throw Error("Delivery failed.")
			},
		})
	}
	async fetch(request: Request) {
		const path = new URL(request.url).pathname
		const token = request.headers.get("authorization")?.match(/^Bearer (\S+)$/)?.[1] ?? ""
		try {
			if (path === "/tick") {
				await this.registry.tick()
				return json({})
			}
			if (path === "/operations")
				return token && token === this.env.OPERATOR_TOKEN ? json(this.registry.stats()) : json({}, 403)
			if (request.headers.get("content-type") !== "application/json")
				return json({ error: "Expected JSON." }, 400)
			const data = await request.text()
			if (data.length > 500000) return json({ error: "Routing metadata too large." }, 413)
			return json(await this.registry.handle(JSON.parse(data), token))
		} catch (e) {
			if (e instanceof Refusal) return json({ error: e.message }, e.status)
			if (e instanceof z.ZodError || e instanceof SyntaxError) return json({ error: "Invalid request." }, 400)
			this.registry.failure()
			return unavailable()
		}
	}
}

const object = (env: Environment) => env.COORDINATION.getByName("d3-phase-3")
const shell = new Set(["/", "/pair", "/invite", "/index.html"])
const staticHeaders = function (path: string) {
	if (path === "/isolated.html") return isolationHeaders
	const frame = path === "/frame.html"
	return {
		...noStore, "Referrer-Policy": "no-referrer", "Cross-Origin-Opener-Policy": "same-origin",
		"Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; " +
			"img-src 'self' data:; form-action 'none'; base-uri 'none'; " + (frame
				? "sandbox allow-scripts; frame-ancestors 'self'"
				: "worker-src 'self'; manifest-src 'self'; frame-src 'self'; connect-src 'self' https:; frame-ancestors 'none'"),
		...(path === "/worker.js" && { "Service-Worker-Allowed": "/" }),
	}
}
export default {
	async fetch(req: Request, env: Environment) {
		const url = new URL(req.url)
		const path = url.pathname
		if (url.origin !== env.COMPANION_ORIGIN) return json({}, 404)
		if (env.REQUEST_LIMIT && (path === "/coord" || path === "/sign-in" || path === "/operations")) {
			const key = path + ":" + (req.headers.get("CF-Connecting-IP") ?? "unknown")
			try {
				if (!(await env.REQUEST_LIMIT.limit({ key })).success)
					return json({ error: "Too many requests. Try again in a minute." }, 429)
			} catch { return unavailable() }
		}
		if (req.method === "POST" && (path === "/coord" || path === "/operations")) {
			const origin = req.headers.get("origin")
			if (origin && origin !== url.origin) return json({}, 403)
			if (Number(req.headers.get("content-length")) > 500000) return json({}, 413)
			try { return await object(env).fetch(req) } catch { return unavailable() }
		}
		if (req.method !== "GET" && req.method !== "HEAD") return json({}, 404)
		if (path === "/sign-in") return signIn(env.CLERK_ISSUER, env.CLERK_PUBLISHABLE_KEY)
		// Fixed filenames prevent HTML routing aliases from losing sandbox headers.
		if (!shell.has(path) && !/^\/[\w-]+\.(html|js|css|png|webmanifest|txt)$/.test(path)) return json({}, 404)
		const target = new URL(shell.has(path) ? "/index.html" : path, url.origin)
		let response: Response
		try {
			response = await env.ASSETS.fetch(new Request(target, { method: req.method }))
		} catch { return unavailable() }
		if (!response.ok) return json({}, 404)
		const headers = new Headers(response.headers)
		for (const [key, value] of Object.entries(staticHeaders(path))) headers.set(key, value)
		return new Response(response.body, { headers })
	},
	async scheduled(_event: unknown, env: Environment) {
		const response = await object(env).fetch(new Request("https://internal/tick", { method: "POST" }))
		if (!response.ok) throw Error("D3 scheduled maintenance failed.")
	},
}
