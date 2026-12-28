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

// Opaque sandbox navigations can bypass the worker. Only serve the cached
// bootstrap through this alias when all isolation headers are intact.
const offlineFrame = async function () {
	const cache = await caches.open(shell)
	const response = await cache.match("/isolated.html")
	return response && Object.entries(isolation).every(([key, value]) => response.headers.get(key) === value)
		? response : new Response(null, { status: 503 })
}

self.addEventListener("fetch", event => {
	const { request } = event
	if (request.method !== "GET") return
	const url = new URL(request.url)
	if (url.origin !== self.location.origin || url.search) return
	const path = ["/", "/pair", "/invite"].includes(url.pathname) ? "/index.html" : url.pathname
	if (path === "/offline-isolated.html") {
		event.respondWith(offlineFrame())
		return
	}
	if (!Object.hasOwn(assets, path)) return
	// Match a fixed key, never the URL of an invitation. Return the original
	// response so the frame CSP, sandbox and Connection-Allowlist survive.
	event.respondWith(caches.open(shell).then(async cache => await cache.match(path) ?? fetch(request)))
})
