// The SDK only loads on this page. The companion and generated views never
// require a third-party script or an exception to their own script policies.
export const signIn = function (issuer: string, key: string) {
	if (!/^https:\/\/[a-z0-9.-]+$/.test(issuer) || !/^pk_(live|test)_[\w=-]+$/.test(key))
		return new Response("Managed sign-in has not been configured.", { status: 503 })
	const nonce = crypto.randomUUID()
	const headers = {
		"Content-Type": "text/html; charset=utf-8",
		"Cache-Control": "no-store", "Referrer-Policy": "no-referrer",
		"Content-Security-Policy": "default-src 'none'; base-uri 'none'; frame-ancestors 'none'; " +
			"script-src 'nonce-" + nonce + "' " + issuer + " https://challenges.cloudflare.com https://*.protect.clerk.com; " +
			"connect-src 'self' " + issuer + " https://*.protect.clerk.com:* https://clerk-telemetry.com https://*.clerk-telemetry.com; " +
			"img-src data: https:; frame-src https://challenges.cloudflare.com https://*.protect.clerk.com " + issuer + "; " +
			"worker-src 'self' blob:; style-src 'unsafe-inline'; font-src data: https:",
	}
	return new Response(`<!doctype html>
<html lang="en"><head><title>Sign in to D3</title><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>body{font:16px/1.5 system-ui;color:#193434;margin:3rem auto;padding:0 1rem;max-width:30rem}
button{border:none;padding:.75rem;background:#105550;color:white;border-radius:.4rem;font:inherit;cursor:pointer}</style>
<script defer crossorigin="anonymous" src="${issuer}/npm/@clerk/ui@1/dist/ui.browser.js"></script>
<script defer crossorigin="anonymous" data-clerk-publishable-key="${key}" src="${issuer}/npm/@clerk/clerk-js@6/dist/clerk.browser.js"></script>
</head><body><h1>D3</h1><p id="message">Opening sign-in…</p><div id="account"></div>
<p><a href="/">Back to D3</a></p>
<script nonce="${nonce}">
const message = document.getElementById("message")
const container = document.getElementById("account")
const sessionKey = "d3-managed-browser-v3"
const challenge = new URLSearchParams(location.hash.slice(1)).get("confirm")
if (/^[0-9a-f]{64}$/.test(challenge)) {
	sessionStorage.setItem("d3-confirm", challenge)
	sessionStorage.setItem("d3-confirm-until", String(Date.now() + 300000))
	history.replaceState(null, "", "/sign-in")
}
const forgetChallenge = function () {
	sessionStorage.removeItem("d3-confirm")
	sessionStorage.removeItem("d3-confirm-until")
}
if (!(Number(sessionStorage.getItem("d3-confirm-until")) > Date.now())) forgetChallenge()
const pending = sessionStorage.getItem("d3-confirm")
const fail = function (error) {
	message.textContent = error.message || "Sign-in failed. Please try again."
}
const post = async function (body) {
	const token = await Clerk.session.getToken()
	if (!token) throw Error("Sign in to D3 again.")
	const response = await fetch("/coord", { method: "POST", credentials: "omit", redirect: "error",
		headers: {"Content-Type":"application/json", Authorization:"Bearer "+token}, body: JSON.stringify(body) })
	const data = await response.json()
	if (!response.ok) throw Error(data.error)
	return data
}
const button = function (label, action) {
	const node = document.createElement("button")
	node.textContent = label
	node.onclick = () => { node.disabled = true; action().catch(fail).finally(() => { node.disabled = false }) }
	container.append(node, document.createTextNode(" "))
}
window.addEventListener("load", async () => {
	await Clerk.load({ui:{ClerkUI:window.__internal_ClerkUICtor}})
	if (location.hash === "#logout" || localStorage.getItem("d3-end-clerk-session")) {
		forgetChallenge()
		if (Clerk.isSignedIn) await Clerk.signOut()
		localStorage.removeItem("d3-end-clerk-session")
		return location.replace("/")
	}
	if (!Clerk.isSignedIn) {
		message.textContent = "Sign in or create an account to connect your devices."
		const back = location.origin + "/sign-in"
		Clerk.mountSignIn(container, {routing:"hash", withSignUp:true, forceRedirectUrl:back, signUpForceRedirectUrl:back})
		return
	}
	const who = Clerk.user.primaryEmailAddress?.emailAddress || Clerk.user.fullName || "your D3 account"
	if (pending) {
		message.textContent = "Register a desktop for " + who + "? Only continue if you started this on your desktop and the code matches: " + pending.slice(0, 8)
		button("Register desktop", async () => {
			if (Number(sessionStorage.getItem("d3-confirm-until")) <= Date.now())
				throw Error("Confirmation timed out. Start sign-in on your desktop again.")
			await post({op:"confirm", challenge:pending})
			forgetChallenge()
			container.replaceChildren()
			message.textContent = "Return to D3 on your desktop to check registration. You can close this tab."
		})
		button("Cancel", async () => { forgetChallenge(); location.replace("/") })
	} else {
		message.textContent = "Continue with " + who + "?"
		button("Use this account", async () => {
			// A browser can renew its current account. It must finish the D3
			// sign-out and pending work flow before switching to another one.
			const id = "d3-managed-device-v3-" + Clerk.user.id
			const saved = JSON.parse(localStorage.getItem(sessionKey))
			const browser = JSON.parse(localStorage.getItem(id)) || {id:crypto.randomUUID(), name:"Web companion",
				proof: Array.from(crypto.getRandomValues(new Uint8Array(32)), n=>n.toString(16).padStart(2,"0")).join("")}
			if (saved && saved.device !== browser.id) throw Error("Sign out of D3 first to protect saved work.")
			localStorage.setItem(id, JSON.stringify(browser))
			const session = await post({op:"login", browser})
			localStorage.setItem(sessionKey, JSON.stringify(session))
			const next = new URL(sessionStorage.getItem("d3-return") || "/", location.origin)
			sessionStorage.removeItem("d3-return")
			location.replace(next.origin === location.origin ? next.href : "/")
		})
	}
	button("Change account", async () => Clerk.signOut({redirectUrl:location.origin + "/sign-in"}))
})
window.addEventListener("unhandledrejection", () => fail(Error("Could not open sign-in. Check your connection and try again.")))
</script></body></html>`, { headers })
}
