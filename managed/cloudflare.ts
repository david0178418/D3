import { z } from "zod"

export type ProviderConfig = {
	CF_ACCOUNT_ID: string
	CF_ZONE_ID: string
	CF_API_TOKEN: string
	TUNNEL_ZONE: string
}

export type TunnelProvider = {
	allocate: (id: string, port: number) => Promise<{ endpoint: string; token: string }>
	remove: (id: string) => Promise<void>
}

const envelope = z.object({ success: z.literal(true), result: z.unknown() })
const rows = z.array(z.object({ id: z.string().regex(/^[a-f0-9-]+$/), name: z.string() }))

// Give each allocation its own immutable name. Both retries after a lost response
// and a new lease created during cleanup can then be handled without ambiguity.
export const cloudflare = function (env: ProviderConfig): TunnelProvider {
	const tunnels = "/accounts/" + env.CF_ACCOUNT_ID + "/cfd_tunnel"
	const dns = "/zones/" + env.CF_ZONE_ID + "/dns_records"
	const request = async function (path: string, method = "GET", body?: unknown) {
		if (!env.CF_API_TOKEN || !env.CF_ACCOUNT_ID || !env.CF_ZONE_ID || !env.TUNNEL_ZONE)
			throw Error("Tunnel provider is unconfigured.")
		const response = await fetch("https://api.cloudflare.com/client/v4" + path, {
			headers: { Authorization: "Bearer " + env.CF_API_TOKEN, "Content-Type": "application/json" },
			method, body: JSON.stringify(body), redirect: "error", signal: AbortSignal.timeout(10000),
		})
		if (!response.ok) throw Error("Tunnel provider unavailable.")
		return envelope.parse(await response.json()).result
	}
	const find = async function (path: string, name: string) {
		const filter = path === tunnels ? "&is_deleted=false" : "&type=CNAME"
		return rows.parse(await request(path + "?name=" + encodeURIComponent(name) + filter))
			.find((row) => row.name === name)?.id
	}
	const hostname = (id: string) => "d3-" + id + "." + env.TUNNEL_ZONE
	return {
		async allocate(id, port) {
			const name = "d3-" + id
			const host = hostname(id)
			const existing = await find(tunnels, name)
			const tunnel = existing ?? z.object({ id: z.uuid() }).parse(
				await request(tunnels, "POST", { name, config_src: "cloudflare" }),
			).id
			const base = tunnels + "/" + tunnel
			await request(base + "/configurations", "PUT", { config: { ingress: [
				{ hostname: host, service: "http://127.0.0.1:" + port },
				{ service: "http_status:404" },
			] } })
			const record = await find(dns, host)
			await request(record ? dns + "/" + record : dns, record ? "PUT" : "POST", {
				type: "CNAME", name: host, content: tunnel + ".cfargotunnel.com", proxied: true,
			})
			const token = z.string().min(1).parse(await request(base + "/token"))
			return { endpoint: "https://" + host, token }
		},
		async remove(id) {
			const record = await find(dns, hostname(id))
			if (record) await request(dns + "/" + record, "DELETE")
			const tunnel = await find(tunnels, "d3-" + id)
			if (tunnel) {
				await request(tunnels + "/" + tunnel + "/connections", "DELETE")
				await request(tunnels + "/" + tunnel, "DELETE")
			}
		},
	}
}
