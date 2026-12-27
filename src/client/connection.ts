import { z } from "zod"
import type { AITarget } from "../remote-ai-protocol"
import { submissionStatusSchema, type Workspace } from "../shared"
import { AuthError, call, Incompatible, RequestDenied, workspaceKey } from "./api"
import { createContext, useContext, useSyncExternalStore } from "react"

export const OfflineContext = createContext(false)
export const PendingContext = createContext(false)

// Sharing uses the desktop copy. A queued edit can hide data from the
// local preview that a guest would still receive from that desktop.
export const useSharingPause = function () {
	const offline = useContext(OfflineContext)
	const pending = useContext(PendingContext)
	if (offline) return "Reconnect to the desktop to create a link or invitation."
	if (pending) return "Finish syncing edits before sharing so you can review exactly what guests will receive."
}

const listeners = new Set<() => void>()
const subscribe = function (listener: () => void) {
	listeners.add(listener)
	return () => {
		listeners.delete(listener)
	}
}
const notify = function () {
	for (const listener of listeners) listener()
}

let shell = "Preparing offline startup…"
const prepare = async function () {
	try {
		const registration = await navigator.serviceWorker.register("/worker.js", { updateViaCache: "none" })
		const installing = registration.installing
		if (!registration.active && installing) {
			await new Promise<void>((resolve, reject) => {
				const check = function () {
					if (installing.state === "redundant") reject(Error("Incomplete shell"))
					if (installing.state === "activated") resolve()
				}
				installing.addEventListener("statechange", check)
				check()
			})
		}
		await navigator.serviceWorker.ready
		shell = "Offline startup ready in this browser."
	} catch {
		shell = "Offline startup unavailable. Reopen D3 online in a secure browser with site storage enabled."
	}
	notify()
}
if (!new URLSearchParams(location.hash.slice(1)).has("guest")) void prepare()
export const useShellStatus = function () {
	return useSyncExternalStore(subscribe, () => shell)
}

// A per-request marker is written before dispatch. It contains only random IDs,
// never a prompt, action or credential. Reloads may check status but cannot send.
type Pending = { key: string; id: string; desktopId: string; status?: z.infer<typeof submissionStatusSchema> }
let pending: Pending | undefined
const prefix = function (w: Workspace) {
	return "d3-submission/" + workspaceKey(w.workspaceId + "/" + w.deviceId + "/")
}
const findMarker = function (w: Workspace) {
	const start = prefix(w)
	for (const key of Object.keys(localStorage)) {
		if (!key.startsWith(start)) continue
		const id = z.uuid().safeParse(key.slice(start.length))
		const host = z.uuid().safeParse(localStorage.getItem(key))
		if (id.success && host.success) return { key, id: id.data, desktopId: host.data }
	}
}
export const clearSubmission = function () {
	pending = undefined
	notify()
}
export const dismissSubmission = function (w: Workspace) {
	if (!pending?.status || pending.status.status === "working") return
	localStorage.removeItem(pending.key)
	checkSubmission(w)
}
export const checkSubmission = function (w: Workspace) {
	const marker = findMarker(w)
	if (marker?.key === pending?.key) return
	pending = marker
	notify()
}
export const readStatus = async function (w: Workspace, marker: Pending) {
	const read = async function () {
		if (pending !== marker || !marker.key.startsWith(prefix(w))) return
		if (!localStorage.getItem(marker.key)) return checkSubmission(w)
		const status = submissionStatusSchema.parse(
			await call("/ai/status", {
				desktopId: marker.desktopId,
				workspaceId: w.workspaceId,
				deviceId: w.deviceId,
				id: marker.id,
			}),
		)
		if (pending !== marker) return
		pending = { ...marker, status }
		notify()
	}
	if (navigator.locks)
		return navigator.locks.request(marker.key, { ifAvailable: true }, (lock) => lock && read())
	await read()
}
export const submitModel = async function (
	w: Workspace,
	path: "/action" | "/discover" | "/record-prompt",
	body: unknown,
	signal?: AbortSignal,
	target?: AITarget,
) {
	if (w.features && !w.features.includes("remote-ai"))
		throw new RequestDenied("Update the connected desktop to use host selection.")
	if (!w.trackedPrompts || !w.workspaceId || !w.deviceId || !target)
		throw new RequestDenied("Reconnect and select a desktop and provider before sending.")
	const id = crypto.randomUUID()
	const key = prefix(w) + id
	const send = async function () {
		localStorage.setItem(key, target.desktopId)
		try {
			const response = await call(
				"/ai/model",
				{ workspaceId: w.workspaceId, deviceId: w.deviceId, id, path, body, target, revision: w.revision },
				signal,
			)
			localStorage.removeItem(key)
			return response
		} catch (error) {
			if (error instanceof RequestDenied || error instanceof AuthError || error instanceof Incompatible) localStorage.removeItem(key)
			throw error
		} finally {
			checkSubmission(w)
		}
	}
	return navigator.locks ? navigator.locks.request(key, send) : send()
}
export const useSubmission = function () {
	return useSyncExternalStore(subscribe, () => pending)
}
export const useModelPause = function () {
	const offline = useContext(OfflineContext)
	const pendingEdits = useContext(PendingContext)
	const uncertain = useSubmission()
	if (offline) return "Model requests need a connected desktop. Your draft won’t send automatically."
	if (pendingEdits) return "Finish syncing edits before reviewing model requests against desktop data."
	if (uncertain) return "Check the previous request before sending again."
}
