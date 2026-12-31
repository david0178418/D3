import { z } from "zod"

// Release numbers are deliberately independent from wire and durable formats.
// Unknown optional features are ignored by older clients.
const range = z.object({ min: z.int().positive(), max: z.int().positive() })
	.refine(({ min, max }) => min <= max)
export const capabilities = z.object({
	protocol: range,
	data: range,
	features: z.array(z.string().max(64)).max(128),
})
export type Capabilities = z.infer<typeof capabilities>
export const supported: Capabilities = {
	protocol: { min: 4, max: 4 }, data: { min: 6, max: 6 },
	features: ["index", "guests", "replication", "remote-ai", "workspaces", "app-history", "live-build"],
}
export const negotiate = function (remote: unknown, local = supported) {
	const result = capabilities.safeParse(remote)
	if (!result.success) return
	const common = function (key: "protocol" | "data") {
		const max = Math.min(local[key].max, result.data[key].max)
		if (max >= Math.max(local[key].min, result.data[key].min)) return max
	}
	const protocol = common("protocol")
	const data = common("data")
	if (protocol && data) return { protocol, data, features: local.features.filter(f => result.data.features.includes(f)) }
}

export const updateNeeded = "These devices use incompatible versions of D3. Update D3 on both devices to resume. Pending work is preserved."
export const wire = JSON.stringify(supported)
export const hello = z.object({ desktopId: z.uuid(), capabilities })
export const directOrigin = z.url().refine(value => {
	if (!URL.canParse(value)) return false
	const url = new URL(value)
	return url.origin === value && (url.protocol === "https:" ||
		(url.protocol === "http:" && url.hostname === "127.0.0.1"))
})
