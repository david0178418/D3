// build.ts supplies the allowlist, integrity hashes and cache name. Do not
// activate over an open client using an older frame or application protocol.
self.addEventListener("install", event => {
	event.waitUntil(caches.open(shell).then(cache => cache.addAll(
		Object.entries(assets).map(([path, integrity]) => new Request(path, {
			credentials: "omit", redirect: "error", cache: "no-store", integrity,
		})),
	)))
})

self.addEventListener("activate", event => {
	event.waitUntil(caches.keys().then(keys => Promise.all(
		keys.filter(key => key.startsWith("d3-shell-") && key !== shell).map(key => caches.delete(key)),
	)))
})

// Opaque sandbox navigations can bypass the worker. These two aliases are
// available only through this worker and must already be sandboxed by CSP.
const offlineFrame = async function (isolated) {
	const cache = await caches.open(shell)
	const response = await cache.match(isolated ? "/isolated.html" : "/frame.html")
	const unavailable = new Response(null, { status: 503 })
	if (!response) return unavailable
	if (isolated)
		return Object.entries(isolation).every(([key, value]) => response.headers.get(key) === value)
			? response : unavailable

	// Sandboxed subresource requests can also bypass a service worker. The
	// built-in editor uses only the exact bundle authorized at build time.
	const csp = response.headers.get("Content-Security-Policy") ?? ""
	if (!csp.split(";").some(rule => rule.trim() === "sandbox allow-scripts")) return unavailable
	const js = await cache.match("/frame.js")
	const css = await cache.match("/frame.css")
	if (!js || !css) return unavailable
	const headers = new Headers(response.headers)
	headers.delete("Content-Length")
	headers.delete("Content-Encoding")
	headers.set("Content-Security-Policy", csp.replace("script-src 'self'", "script-src '" + assets["/frame.js"] + "'"))
	const html = (await response.text())
		.replace('<link rel="stylesheet" href="/frame.css">', "")
		.replace('<script defer src="/frame.js"></script>', "")
	const style = await css.text()
	const script = await js.text()
	if (/<\/script/i.test(script) || /<\/style/i.test(style)) return unavailable
	return new Response(html.replace("</head>", () => "<style>" + style + "</style></head>")
		.replace("</body>", () => "<script>" + script + "</script></body>"), { headers })
}

self.addEventListener("fetch", event => {
	const { request } = event
	if (request.method !== "GET") return
	const url = new URL(request.url)
	if (url.origin !== self.location.origin || url.search) return
	const path = ["/", "/pair", "/invite"].includes(url.pathname) ? "/index.html" : url.pathname
	if (path === "/offline-isolated.html" || path === "/offline-frame.html") {
		event.respondWith(offlineFrame(path === "/offline-isolated.html"))
		return
	}
	if (!Object.hasOwn(assets, path)) return
	// Match a fixed key, never the URL of an invitation. Return the original
	// response so the frame CSP, sandbox and Connection-Allowlist survive.
	event.respondWith(caches.open(shell).then(async cache => await cache.match(path) ?? fetch(request)))
})
