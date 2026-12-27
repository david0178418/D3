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
export const managedBrowserId = () => browser()?.device

// A refusal locks every workspace in this browser account. Keep the copy
// pointers and checkpoints intact for reauthorization and replica selection.
const lockKey = (account: string) => "d3-p3/" + account + "/locked"
const lockChanged = "d3-managed-lock"
export const managedLocked = function () {
	const session = browser()
	return !!session && localStorage.getItem(lockKey(session.account)) !== null
}
export const subscribeManagedLock = function (notify: () => void) {
	window.addEventListener(lockChanged, notify)
	return () => window.removeEventListener(lockChanged, notify)
}
export const lockManaged = function () {
	const session = browser()
	if (!session || managedLocked()) return
	localStorage.setItem(lockKey(session.account), "1")
	window.dispatchEvent(new Event(lockChanged))
}
export const unlockManaged = function () {
	const session = browser()
	if (!session || !managedLocked()) return
	localStorage.removeItem(lockKey(session.account))
	window.dispatchEvent(new Event(lockChanged))
}

export const discoverManaged = async function () {
	const session = browser()
	if (!session) return []
	const locked = managedLocked()
	const peers = peersSchema.parse(await coordinate(location.origin, { op: "discover" }, session.credential))
	if (browser()?.credential !== session.credential || (!locked && managedLocked()))
		throw Error("D3 sign-in changed. Reopen the workspace.")
	return peers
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
	// A poll in another tab or an online event during sign-out must not
	// repopulate the local copies after the user has cleared them.
	const signOut = async function () {
		if (browser()?.credential !== session.credential) return
		if (!await clearManagedGuests(clearAccountCopies)) return
		if (browser()?.credential !== session.credential) throw Error("D3 sign-in changed. Reopen the workspace.")
		localStorage.setItem("d3-end-clerk-session", "1")
		localStorage.removeItem(key)
		try {
			await coordinate(location.origin, { op: "signout" }, session.credential, AbortSignal.timeout(4000))
		} catch {
			// A disconnected browser must still be able to forget its local account.
		}
		if (!browser()) location.replace(navigator.onLine ? "/sign-in#logout" : "/")
	}
	if (navigator.locks) return navigator.locks.request("d3-sync", signOut)
	return signOut()
}
window.addEventListener("storage", (event) => {
	if (event.key === key) location.reload()
	const session = browser()
	if (session && event.key === lockKey(session.account)) window.dispatchEvent(new Event(lockChanged))
})
