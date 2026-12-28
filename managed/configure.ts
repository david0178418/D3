import { mkdir, copyFile } from "node:fs/promises"
import { join } from "node:path"
import { z } from "zod"

// Generate only public configuration. Wrangler supplies secrets separately.
// Use independent Worker names, rate limit namespaces and Pages projects.
const stage = z.enum(["staging", "preview", "production"]).parse(process.argv[2])
const production = stage === "production"
const id = z.string().regex(/^[a-f0-9]{32}$/)
const domain = z.hostname().refine(name => name.includes(".") && !name.endsWith(".invalid"))
const settings = z.object({
	CLOUDFLARE_ACCOUNT_ID: id, CF_ZONE_ID: id, TUNNEL_ZONE: domain,
	CLERK_PUBLISHABLE_KEY: z.string().regex(stage !== "staging" ? /^pk_live_[A-Za-z0-9_-]+=*$/ : /^pk_test_[A-Za-z0-9_-]+=*$/),
	CAPACITY: z.coerce.number().int().positive().max(1000),
	MONTH_TO_DATE_USD: z.coerce.number().nonnegative(),
}).parse(process.env)
const key = settings.CLERK_PUBLISHABLE_KEY
const frontend = Buffer.from(key.slice(8), "base64url").toString("utf8")
if (!frontend.endsWith("$")) throw Error("Invalid Clerk Frontend API hostname.")
const issuer = "https://" + domain.parse(frontend.slice(0, -1))
const name = "d3-companion-" + stage
const project = production ? "d3-davidgranado" : "d3-davidgranado-" + stage
const origin = production ? "https://d3.davidgranado.com" : `https://d3-${stage}.davidgranado.com`
const base = z.object({ compatibility_date: z.string() }).loose().parse(
	Bun.JSONC.parse(await Bun.file(join(import.meta.dir, "wrangler.jsonc")).text()),
)
const worker = {
	...base, name, account_id: settings.CLOUDFLARE_ACCOUNT_ID,
	// Persist aggregate capacity alerts, without logging requests or URLs.
	observability: { redact_query_string: true, logs: { enabled: true, invocation_logs: false } },
	ratelimits: [{
		name: "REQUEST_LIMIT", namespace_id: { production: "330501", staging: "330502", preview: "330503" }[stage],
		simple: { limit: 180, period: 60 },
	}],
	vars: {
		ALERT_FALLBACK: "workers-logs",
		COMPANION_ORIGIN: origin, CLERK_ISSUER: issuer, CLERK_PUBLISHABLE_KEY: key,
		CF_ACCOUNT_ID: settings.CLOUDFLARE_ACCOUNT_ID, CF_ZONE_ID: settings.CF_ZONE_ID,
		TUNNEL_ZONE: settings.TUNNEL_ZONE, CAPACITY: String(settings.CAPACITY),
		MONTH_TO_DATE_USD: String(settings.MONTH_TO_DATE_USD),
	},
}
const pages = {
	name: project, pages_build_output_dir: "./public", compatibility_date: base.compatibility_date,
	services: [{ binding: "COMPANION", service: name }],
}
const output = join(import.meta.dir, "../build/pages", stage)
await mkdir(join(output, "public"), { recursive: true })
await copyFile(join(import.meta.dir, "pages/_worker.js"), join(output, "public/_worker.js"))
await Bun.write(join(output, "wrangler.jsonc"), JSON.stringify(pages, null, "\t") + "\n")
await Bun.write(join(import.meta.dir, stage + ".local.jsonc"), JSON.stringify(worker, null, "\t") + "\n")
console.log(stage, origin, "→", project, "→", name)
