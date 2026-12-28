import { restoreLayout } from "./app-history"
import { z } from "zod"
import { fieldsSchema, mutationSchema, pathSchema } from "./applications"
import { Denied } from "./bindings"
import { isDefault, isRoot, resolveView, setHome } from "./resource-views"
import { organizeConversation } from "./conversation"
import { organizeApp } from "./app-preferences"
import { actionSchema, subjects, type Action, type Result, type Workspace } from "./shared"
import { adoptDesign } from "./template-adoption"
import { validateTemplateDraft } from "./templates"

const id = z.uuid()
const version = z.int().positive()
const envelope = z.strictObject({ workspaceId: id, deviceId: id, checkpoint: id, operation: id })
export const ownerWriteSchema = envelope
	.extend({
		source: id,
		fields: fieldsSchema,
		definition: id.optional(),
		destination: id.optional(),
		mutation: mutationSchema,
		path: pathSchema,
		bases: z
			.array(z.strictObject({ field: z.string().max(40), version }))
			.max(32)
			.optional(),
	})
	.refine(
		({ bases, mutation }) =>
			!bases?.length ||
			(mutation.op === "update" &&
				new Set(bases.map((b) => b.field)).size === bases.length &&
				bases.every((b) => Object.hasOwn(mutation.values, b.field))),
	)
export type OwnerWrite = z.infer<typeof ownerWriteSchema>
export const ownerReceiptSchema = z.strictObject({
	row: z.strictObject({ id, version, changed: z.boolean() }).optional(),
	upstream: z.boolean().optional(),
})
export type OwnerReceipt = z.infer<typeof ownerReceiptSchema>

export const isOwnerAction = function (action: Action) {
	switch (action.op) {
		case "useTemplate":
			return !action.task && !action.draft.author && !!action.draft.source
		case "life":
			return action.action !== "delete"
		case "setHome":
		case "favorite":
		case "preferView":
		case "options":
			return true
		case "restore":
			return !action.snapshot
		default:
			return false
	}
}
export const ownerActionSchema = envelope.extend({
	action: actionSchema.refine(isOwnerAction),
	base: z.string().min(1).max(2000),
})
export type OwnerAction = z.infer<typeof ownerActionSchema>
type LocalState = Pick<Workspace, "items" | "home" | "policy" | "detailed" | "presets" | "shares" | "appPreferences" | "templates">

// Match only the parts of the workspace affected by the action. Content edits,
// for example, don't invalidate a pin. Never use a transient server revision.
export const ownerActionBase = function (state: LocalState, action: Action): string {
	if (!isOwnerAction(action)) return ""
	if (action.op === "useTemplate") {
		validateTemplateDraft(state, action.draft)
		return JSON.stringify([action.draft.trial, action.draft.source])
	}
	if (action.op === "options")
		return JSON.stringify([
			action.detailed === undefined ? null : state.detailed,
			action.presets === undefined ? null : state.presets,
		])
	if (!("id" in action)) return ""
	const item = state.items.find((i) => i.id === action.id)
	if (!item) return ""
	if (action.op === "life") {
		const life = item.life
		return JSON.stringify([
			life.pinned,
			life.snoozeUntil,
			life.settledAt,
			life.archiveAt,
			life.deleteDays,
			life.deleteAt,
			state.policy.archiveDays,
			state.policy.deleteDays,
		])
	}
	if (item.kind !== "application") return ""
	if (action.op === "favorite") return JSON.stringify([!!state.appPreferences?.[item.id]?.favorite])
	if (action.op === "setHome") return JSON.stringify([state.home])
	if (action.op === "preferView") return JSON.stringify([item.preferredView])
	// A queued private restore must never publish old code after promotion.
	// Offline copies omit invitations, so shared defaults need online review.
	if (action.op === "restore" && isDefault(state.items, item)) {
		const root = item.personalFor ?? item.id
		const shared = state.shares.some((share) => share.mode === "resource" && share.item === root)
		if (shared || item.personalFor) return JSON.stringify([item.history.length, root, shared])
	}
	// Keep the private layout base stable for restores already queued offline.
	return JSON.stringify([item.history.length, false])
}

// Apply to a transaction draft on the desktop or a working copy in the browser.
// Retention and external effects are always left to the desktop.
export const projectOwnerAction = function (state: LocalState, request: OwnerAction, now: number): Result {
	const { action, base } = request
	if (!base || base !== ownerActionBase(state, action))
		throw new Denied("The original version changed. Review this action on the latest copy.")
	if (action.op === "useTemplate") {
		const { draft } = action
		return { open: adoptDesign(state, draft.design, draft.entries, now, draft.trial) }
	}
	if (action.op === "options") {
		if (action.detailed !== undefined) state.detailed = action.detailed
		if (action.presets) state.presets = [...new Set(action.presets)]
		return {}
	}
	if (!("id" in action)) throw new Denied("Reconnect to perform this action.")
	const item = state.items.find((i) => i.id === action.id)
	if (!item) throw new Denied("This item is unavailable.")
	if (action.op === "favorite") {
		organizeApp(state, action, now)
		return {}
	}
	if (action.op === "life") {
		switch (action.action) {
			case "pin":
				if (item.kind !== "task") throw new Denied("Use the star to favorite an app.")
				item.life.pinned = !item.life.pinned
				break
			case "reopen":
			case "archive":
			case "settle": {
				const subject = subjects(state, now).find((s) => s.id === item.id)
				if (!subject) throw new Denied("This item is unavailable.")
				organizeConversation(item, subject, action.action, state.policy, now)
				break
			}
			case "snooze":
				if (!action.until || action.until <= now || item.life.settledAt !== undefined)
					throw new Denied("Pick a future time on active work.")
				item.life.snoozeUntil = action.until
				break
			default:
				throw new Denied("Review deletion with the desktop connected.")
		}
		return {}
	}
	if (action.op === "setHome") {
		setHome(state, item.id, action.view)
		return {}
	}
	if (action.op === "preferView" && isRoot(item)) {
		if (
			!resolveView(state.items, { resourceId: item.id, viewId: action.view ?? item.defaultView ?? item.id })
		)
			throw new Denied("Choose a view for this app.")
		item.preferredView = action.view
		item.updated = now
		return {}
	}
	if (
		item.kind === "application" &&
		action.op === "restore" &&
		!item.received &&
		item.history.length === action.version
	) {
		restoreLayout(state.items, item, action.from, now)
		return {}
	}
	throw new Denied("This item changed. Review the latest version.")
}
