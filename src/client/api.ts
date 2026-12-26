import { z } from "zod"
import type { Action, Result, Workspace } from "../shared"

window.addEventListener("hashchange", () => location.reload())
export const params = new URLSearchParams(location.hash.slice(1))
if (params.has("desktop")) {
	if (localStorage.getItem("desktop") !== params.get("desktop")) localStorage.removeItem("d3-owner-key")
	localStorage.setItem("desktop", params.get("desktop") ?? "")
	history.replaceState(null, "", "/")
}
export class AuthError extends Error {}
export class RequestDenied extends Error {}
export class MissingHistory extends RequestDenied {}
export class RecordConflict extends RequestDenied {
	constructor(
		message: string,
		readonly fields: string[] = [],
	) {
		super(message)
	}
}
export const call = async function (path: string, body: unknown, signal?: AbortSignal) {
	const res = await fetch(path, {
		method: "POST",
		credentials: "omit",
		redirect: "error",
		headers: {
			"Content-Type": "application/json",
			...(path !== "/guest" && !path.startsWith("/guest/")
				? { Authorization: "Bearer " + (localStorage.getItem("desktop") ?? "") }
				: {}),
		},
		body: JSON.stringify(body),
		keepalive: path === "/cancel-pair",
		signal: signal ?? AbortSignal.timeout(path === "/workspace" ? 8000 : 30000),
	})
	if (res.status === 204) return
	if (res.status === 401) throw new AuthError()
	const answer: unknown = await res.json()
	if (!res.ok) {
		const {
			error: message,
			historyMissing,
			conflict,
			fields,
		} = z
			.object({
				error: z.string(),
				historyMissing: z.boolean().optional(),
				conflict: z.boolean().optional(),
				fields: z.array(z.string()).optional(),
			})
			.parse(answer)
		if (historyMissing) throw new MissingHistory(message)
		if (conflict) throw new RecordConflict(message, fields)
		throw res.status >= 500 ? Error(message) : new RequestDenied(message)
	}
	return answer
}
export type Panel = {
	changeRow?: (source: string, mutation: import("../applications").Mutation) => void
	w: Workspace
	send: (action: Action) => Promise<Result | undefined>
}
export const date = function (value?: number) {
	return value ? new Date(value).toLocaleString([], { dateStyle: "medium", timeStyle: "short" }) : "Never"
}
export const download = function (name: string, text: string) {
	const link = document.createElement("a")
	link.href = URL.createObjectURL(new Blob([text], { type: "application/json" }))
	link.download = name
	link.click()
	setTimeout(() => URL.revokeObjectURL(link.href), 3000)
}
