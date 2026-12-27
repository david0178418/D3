import { z } from "zod"
import { coordinate, peersSchema, secureOrigin, sessionSchema } from "../managed-protocol"

const key = "d3-managed-browser-v3"
const installedKey = "d3-managed-installation-v3"
const hosted = () => !!document.querySelector('meta[name="d3-companion"]')
const identity = sessionSchema.pick({ account: true, key: true })
const stored = function (storage: Storage, key: string): unknown {
	try {
		return JSON.parse(storage.getItem(key) ?? "null")
	} catch {
		return null
	}
}
const browser = function () {
	if (!hosted()) return
	return sessionSchema.safeParse(stored(localStorage, key)).data
}
const current = function () {
	if (!hosted()) return identity.safeParse(stored(sessionStorage, installedKey)).data
	return browser()
}

export const setDesktopIdentity = function (account?: string, key?: string) {
	if (account && key) sessionStorage.setItem(installedKey, JSON.stringify({ account, key }))
	else sessionStorage.removeItem(installedKey)
}

export const managedKey = () => current()?.key
export const managedAccount = () => current()?.account

export const discoverManaged = async function () {
	const session = browser()
	if (!session) return []
	return peersSchema.parse(await coordinate(location.origin, { op: "discover" }, session.credential))
}

export const lookupInvitation = async function (invite: string) {
	if (!hosted()) return []
	return z.array(secureOrigin).parse(await coordinate(location.origin, { op: "lookup", invite }))
}

export const managedGrants = async function () {
	const session = browser()
	if (!session) return []
	const grants = z.array(z.object({ workspace: z.uuid(), invite: z.uuid() }))
	return grants.parse(await coordinate(location.origin, { op: "grants" }, session.credential))
}

export const signOutManaged = async function () {
	const session = browser()
	if (!session) return
	const [{ clearManagedGuests }, { clearAccountCopies }] = await Promise.all([import("./GuestCache"), import("./offline")])
	if (!await clearManagedGuests(clearAccountCopies)) return
	if (browser()?.credential !== session.credential) throw Error("D3 sign-in changed. Reopen the workspace.")
	try {
		await coordinate(location.origin, { op: "signout" }, session.credential, AbortSignal.timeout(4000))
	} catch {
		// A disconnected browser must still be able to forget its local account.
	}
	if (browser()?.credential !== session.credential) return
	// Keep Clerk signed out on the next connection even if we only have
	// the cached shell available when the user clears the account.
	localStorage.setItem("d3-end-clerk-session", "1")
	localStorage.removeItem(key)
	location.replace(navigator.onLine ? "/sign-in#logout" : "/")
}
window.addEventListener("storage", (event) => {
	if (event.key === key) location.reload()
})
