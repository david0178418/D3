import { createContext, useContext, useSyncExternalStore } from "react"
import type { Action, Workspace } from "../shared"

export const OfflineContext = createContext(false)
export const PendingContext = createContext(false)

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

// Jobs are recorded in task history before the desktop starts inference.
// A match is evidence for review, not a receipt. Never resubmit on reconnect.
type Request = Extract<Action, { op: "run" | "build" | "askSide" }>
const matches = function (w: Workspace, request: Request) {
	const prompt = request.prompt.trim()
	return w.items.flatMap(function (item) {
		if (item.kind !== "task" || (request.task && item.id !== request.task)) return []
		if (request.op === "askSide") {
			return (item.sideChats ?? []).flatMap((chat) =>
				chat.turns
					.filter((turn) => turn.prompt === prompt)
					.map(
						(turn) =>
							item.title +
							" · side chat " +
							(!turn.result ? "working" : "reply" in turn.result ? "finished" : "failed"),
					),
			)
		}
		return item.messages
			.filter((message) => message.role === "you" && message.text === prompt)
			.map(() => item.title + " · " + item.status)
	})
}
let pending: { request: Request; count: number; status?: string } | undefined
export const markUncertain = function (action: Action, w: Workspace) {
	if (action.op !== "run" && action.op !== "build" && action.op !== "askSide") return
	if (action.op === "run" && (action.request.via === "reuse" || action.request.via === "sample")) return
	pending = { request: action, count: matches(w, action).length }
	notify()
}
export const checkSubmission = function (w: Workspace) {
	if (!pending) return
	const found = matches(w, pending.request)
	const status =
		found.length > pending.count
			? "Matching request found. Check the task before sending again. " + [...new Set(found)].join(", ")
			: "No new match in desktop history yet. Check your tasks before submitting again."
	if (pending.status === status) return
	pending = { ...pending, status }
	notify()
}
export const clearSubmission = function () {
	pending = undefined
	notify()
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
