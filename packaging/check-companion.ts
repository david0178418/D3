import { env } from "node:process"
import manifest from "../package.json" with { type: "json" }

// Run independently of signing so the signing process never needs network access.
const origin = env.D3_COMPANION_ORIGIN
if (!origin?.startsWith("https://") || URL.parse(origin)?.origin !== origin)
	throw Error("A release requires the production companion HTTPS origin.")

const check = async function (path: string, expected: RegExp) {
	const response = await fetch(origin + path, { redirect: "error", signal: AbortSignal.timeout(15000) })
	const body = await response.text()
	if (response.status !== 200 || !expected.test(body))
		throw Error("Production companion check failed for " + path)
	if (path === "/" && !body.includes(`<meta name="d3-version" content="${manifest.version}">`))
		throw Error(`Deploy companion ${manifest.version} before signing the desktop packages.`)
}
// A working shell can still have a broken service binding or migration.
// Looking up a fresh invitation exercises the registry without creating a user.
const checkRegistry = async function () {
	const response = await fetch(origin + "/coord", {
		method: "POST", redirect: "error", signal: AbortSignal.timeout(15000),
		headers: { "Content-Type": "application/json", Origin: origin },
		body: JSON.stringify({ op: "lookup", invite: crypto.randomUUID() }),
	})
	const routes: unknown = await response.json()
	if (!response.ok || !Array.isArray(routes) || routes.length)
		throw Error("Production coordination check failed.")
}
await Promise.all([
	check("/", /<meta name="d3-companion" content="hosted">/),
	check("/sign-in", /data-clerk-publishable-key="pk_live_[\w=-]+"/),
	check("/worker.js", /^const shell = "d3-shell-[a-f0-9]{64}"/),
	checkRegistry(),
])
