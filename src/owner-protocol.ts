import { restoreLayout } from "./app-history"
import { z } from "zod"
import { fieldsSchema, mutationSchema, pathSchema } from "./applications"
import { Denied, legacyValues } from "./bindings"
import { isDefault, isRoot, resolveView, setHome } from "./resource-views"
import { organizeConversation } from "./conversation"
import { organizeApp, usedApp } from "./app-preferences"
import { actionSchema, latest, sampleView, subjects, type Action, type Result, type Workspace } from "./shared"
import { begin } from "./task-run"
import { mutate } from "./view-edits"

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
		path: pathSchema.optional(),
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
		case "run":
			return action.request.via === "sample" || action.request.via === "reuse"
		case "life":
			return action.action !== "delete"
		case "setHome":
		case "favorite":
		case "preferView":
		case "options":
		case "edit":
		case "undo":
		case "choose":
		case "copy":
			return true
		case "restore":
			return !action.snapshot
		default:
			return false
	}
}
// Allocate identities once so edits made before the desktop acknowledges a
// built-in example still refer to the same task, resource and individual rows.
export const prepareCreation = function (action: Action) {
	if (action.op !== "run" || !isOwnerAction(action)) return {}
	const rows =
		action.request.via === "sample" && action.request.example !== "compare"
			? legacyValues(sampleView(action.request.example)).map(() => crypto.randomUUID())
			: []
	return { creation: { resource: crypto.randomUUID(), rows } }
}
export const ownerActionSchema = envelope
	.extend({
		action: actionSchema.refine(isOwnerAction),
		creation: z.strictObject({ resource: id, rows: z.array(id).max(500) }).optional(),
		base: z.string().min(1).max(2000),
	})
	.refine(({ action, creation }) => {
		if (action.op !== "run") return !creation
		if (!creation || new Set(creation.rows).size !== creation.rows.length) return false
		if (action.request.via === "reuse") return !!action.source && !creation.rows.length
		if (action.request.via !== "sample") return false
		if (action.request.example === "compare") return !!action.images && !creation.rows.length
		return creation.rows.length === legacyValues(sampleView(action.request.example)).length
	})
export type OwnerAction = z.infer<typeof ownerActionSchema>
type LocalState = Pick<Workspace, "items" | "home" | "policy" | "detailed" | "presets" | "shares" | "appPreferences">

// Match only the parts of the workspace affected by the action. Content edits,
// for example, don't invalidate a pin. Never use a transient server revision.
export const ownerActionBase = function (state: LocalState, action: Action): string {
	if (!isOwnerAction(action)) return ""
	if (action.op === "run") {
		const source = state.items.find((i) => i.id === action.source)
		const task = state.items.find((i) => i.id === action.task)
		if ((action.task && task?.kind !== "task") || (action.source && source?.kind !== "resource")) return ""
		return JSON.stringify([
			source?.kind === "resource" && source.history.length,
			task?.kind === "task" && task.messages.length,
		])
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
	if (item.kind !== "resource" && item.kind !== "application") return ""
	if (action.op === "favorite") return JSON.stringify([!!state.appPreferences?.[item.id]?.favorite])
	if (action.op === "setHome") return JSON.stringify([state.home])
	if (action.op === "preferView") return JSON.stringify([item.preferredView])
	// A queued private restore must never publish old code after promotion.
	// Offline copies omit invitations, so shared defaults need online review.
	if (action.op === "restore" && item.kind === "application" && isDefault(state.items, item)) {
		const root = item.personalFor ?? item.id
		const shared = state.shares.some((share) => share.mode === "resource" && share.item === root)
		if (shared || item.personalFor) return JSON.stringify([item.history.length, root, shared])
	}
	return JSON.stringify([
		item.history.length,
		item.kind === "resource" && item.choiceVersion,
	])
}

// Apply to a transaction draft on the desktop or a working copy in the browser.
// Retention and external effects are always left to the desktop.
export const projectOwnerAction = function (state: LocalState, request: OwnerAction, now: number): Result {
	const { action, base, operation } = request
	if (!base || base !== ownerActionBase(state, action))
		throw new Denied("The original version changed. Review this action on the latest copy.")
	if (action.op === "run") {
		if (!request.creation || (action.request.via !== "sample" && action.request.via !== "reuse"))
			throw new Denied("Only built-in examples and reuse can run offline.")
		const { open } = begin(state, action, now, { ...request.creation, task: operation })
		return { open }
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
	if (item.kind !== "resource" || !("version" in action) || item.history.length !== action.version)
		throw new Denied("This item changed. Review the latest version.")
	switch (action.op) {
		case "edit":
		case "choose":
			mutate(state, item, action, now)
			usedApp(state, item.id, now)
			break
		case "undo": {
			const view = item.history.at(-2)
			if (!view) throw new Denied("No earlier version.")
			mutate(state, item, { op: "edit", view, version: action.version }, now)
			usedApp(state, item.id, now)
			break
		}
		case "copy": {
			if (state.items.some((i) => i.id === operation))
				throw new Denied("Cannot copy this item.")
			const common = { id: operation, updated: now, title: action.title, life: { pinned: false } }
			state.items.push(
				action.live
					? { ...common, kind: "live", source: item.id }
					: {
							...common,
							kind: "resource",
							history: [latest(item)],
							fixed: true,
							choice: item.choice,
							choiceVersion: item.choice ? 1 : undefined,
						},
			)
			return { open: operation }
		}
		default:
			throw new Denied("Reconnect to perform this action.")
	}
	return {}
}
