import { z } from "zod"
import type { Action, Result, Workspace } from "../shared"

window.addEventListener("hashchange", () => location.reload())
export const params = new URLSearchParams(location.hash.slice(1))
if (params.has("desktop")) {
	localStorage.setItem("desktop", params.get("desktop") ?? "")
	history.replaceState(null, "", "/")
}
export class AuthError extends Error {}
export class RequestDenied extends Error {}
export class RecordConflict extends RequestDenied {}
export const call = async function (path: string, body: unknown, signal?: AbortSignal) {
	const res = await fetch(path, {
		method: "POST",
		credentials: "omit",
		redirect: "error",
		headers: {
			"Content-Type": "application/json",
			...(!path.startsWith("/guest/")
				? { Authorization: "Bearer " + (localStorage.getItem("desktop") ?? "") }
				: {}),
		},
		body: JSON.stringify(body),
		keepalive: path === "/cancel-pair",
		signal: signal ?? AbortSignal.timeout(path === "/workspace" ? 90000 : 30000),
	})
	if (res.status === 204) return
	if (res.status === 401) throw new AuthError()
	const answer: unknown = await res.json()
	if (!res.ok) {
		const { error: message, conflict } = z
			.object({ error: z.string(), conflict: z.boolean().optional() })
			.parse(answer)
		if (conflict) throw new RecordConflict(message)
		throw res.status >= 500 ? Error(message) : new RequestDenied(message)
	}
	return answer
}
export type Panel = { w: Workspace; send: (action: Action) => Promise<Result | undefined> }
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
