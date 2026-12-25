import { useSyncExternalStore } from "react"
import { z } from "zod"
import { policySchema, type Workspace } from "../shared"
import { isLocal } from "./offline"

// Deliberately separate from the delivery queue. These are device-local
// review bookmarks, never executable actions or proof of confirmation.
const draftSchema = z.discriminatedUnion("kind", [
	z.strictObject({ kind: z.literal("policy"), policy: policySchema, existing: z.boolean() }),
	z.strictObject({ kind: z.literal("item"), id: z.uuid() }),
	z.strictObject({ kind: z.literal("chat"), id: z.uuid(), chat: z.uuid() }),
])
type Draft = z.infer<typeof draftSchema>
const prefix = function (w: Workspace) {
	return "d3-review/" + w.workspaceId + "/" + w.deviceId + "/"
}
const key = function (w: Workspace, draft: Draft) {
	return prefix(w) + (draft.kind === "policy" ? "policy" : draft.kind === "item" ? draft.id : draft.chat)
}
const changed = "d3-review-changed"
const subscribe = function (listener: () => void) {
	window.addEventListener(changed, listener)
	window.addEventListener("storage", listener)
	return () => {
		window.removeEventListener(changed, listener)
		window.removeEventListener("storage", listener)
	}
}
export const prepare = function (w: Workspace, draft: Draft) {
	try {
		if (!w.workspaceId || !w.deviceId) return false
		localStorage.setItem(key(w, draft), JSON.stringify(draft))
		window.dispatchEvent(new Event(changed))
		return true
	} catch {
		return false
	}
}
export const discard = function (w: Workspace, draft: Draft) {
	localStorage.removeItem(key(w, draft))
	window.dispatchEvent(new Event(changed))
}
const read = function (w: Workspace): Draft[] {
	if (!w.workspaceId || !w.deviceId) return []
	const drafts: Draft[] = []
	for (const name of Object.keys(localStorage)) {
		if (!name.startsWith(prefix(w))) continue
		try {
			const draft = draftSchema.parse(JSON.parse(localStorage.getItem(name) ?? "null"))
			if (key(w, draft) === name) drafts.push(draft)
		} catch {
			// Ignore damaged bookmarks without preventing access to the workspace.
		}
	}
	return drafts
}
export const usePreparedPolicy = function (w: Workspace) {
	const snapshot = useSyncExternalStore(subscribe, () =>
		JSON.stringify(read(w).find((d) => d.kind === "policy") ?? null),
	)
	const draft = draftSchema.nullable().parse(JSON.parse(snapshot))
	return draft?.kind === "policy" ? draft : undefined
}

type Props = { w: Workspace; open: (id: string, page: string, chat?: string) => void }
export const PreparedActions = function ({ w, open }: Props) {
	const snapshot = useSyncExternalStore(subscribe, () => JSON.stringify(read(w)))
	const drafts = z.array(draftSchema).parse(JSON.parse(snapshot))
	if (!drafts.length) return null
	return (
		<section className="card stack">
			<b>Saved for review on this device</b>
			<small>
				{isLocal(w) ? "Reconnect to review. " : ""}Nothing here runs automatically. Open the item and use
				Delete, or preview the policy in Settings.
			</small>
			{drafts.map((draft) => {
				const item = draft.kind === "policy" ? undefined : w.items.find((i) => i.id === draft.id)
				const chat =
					draft.kind === "chat" && item?.kind === "task"
						? item.sideChats?.find((c) => c.id === draft.chat)
						: undefined
				const available = draft.kind === "policy" || (draft.kind === "chat" ? !!chat : !!item)
				const label =
					draft.kind === "policy"
						? "Archive & deletion policy"
						: draft.kind === "chat"
							? "Delete side chat · " + chat?.turns[0]?.prompt.slice(0, 65)
							: "Delete " + item?.title
				return (
					<div className="row controls" key={key(w, draft)}>
						<span className="grow">{available ? label : "Deletion target unavailable"}</span>
						{available && (
							<button
								onClick={() =>
									draft.kind === "policy" ? open("", "Settings") : open(draft.id, "Today", chat?.id)
								}
							>
								Review
							</button>
						)}
						<button onClick={() => discard(w, draft)}>Discard reminder</button>
					</div>
				)
			})}
		</section>
	)
}
