import { decideStep, type ApprovedApp } from "./request-steps"
import { begin, record, resource, requireItem, current } from "./task-run"
import { randomBytes } from "node:crypto"
import { validateTemplateDraft } from "./templates"
import { manageTemplate } from "./template-domain"
import { copyAliases, independentData } from "./app-evolution"
import { beginBuild, manageApp, type BuildJob } from "./app-domain"
import { currentProgram, Denied, viewSource } from "./bindings"
import {
	defaultView,
	deletionSet,
	isDefault,
	isRoot,
	resolveView,
	setHome,
} from "./resource-views"
import { organizeConversation, type History } from "./conversation"
import { organizeApp, usedApp } from "./app-preferences"
import { endShare, grantResource } from "./resource-host"
import { forgetViews, removeReplica } from "./replica"
import { directFrame, currentGrant, guestFrames, reviewGrant } from "./grants"
import { mutate } from "./view-edits"
import { askSide, manageSide, type SideJob } from "./side-chat"
import { digest } from "./storage"
import { reopen, refresh, section, settle, type Policy } from "./lifecycle"
import {
	covers,
	latest,
	pending,
	subjects,
	template,
	type Action,
	type Guest,
	type GuestAction,
	type Item,
	type Resource,
	type Result,
	type Share,
	type State,
	type Task,
	type View,
} from "./shared"

export { Denied }
export const secret = function () {
	return randomBytes(32).toString("base64url")
}
export { requireItem } from "./task-run"
const conflict = "This has changed. Review the latest version and try again."

const removeItems = function (state: State, removed: Set<string>) {
	for (const grant of state.invitations ?? []) if (grant.target && removed.has(grant.target)) grant.revoked = true
	for (const share of state.shares) if (removed.has(share.item)) endShare(state, share, "deleted")
	state.shares = state.shares.filter((s) => !Array.from(removed).some((id) => covers(state.items, s, id)))
	state.items = state.items.filter((item) => !removed.has(item.id))
	forgetViews(state, removed)
}

export const maintain = function (state: State, now: number, policy?: Policy) {
	for (const item of state.items) {
		if (item.kind === "task" && item.status !== "working") delete item.buildingWith
		if (item.kind === "data" && item.replica && item.replica.expires <= now)
			removeReplica(state, item.id, "expired")
	}
	forgetViews(state)
	state.shares = state.shares.filter((s) => {
		if (s.expires <= now) {
			endShare(state, s, "expired")
			return false
		}
		return s.mode !== "application" || currentGrant(state.items, s)
	})
	state.devices = state.devices.filter((d) => d.state === "active" || d.expires > now)
	const all = subjects(state, now)
	const items = new Map(state.items.map((item) => [item.id, item]))
	if (state.appPreferences) {
		for (const id of Object.keys(state.appPreferences))
			if (!isRoot(items.get(id))) delete state.appPreferences[id]
	}
	for (const subject of all) {
		const task = items.get(subject.id)
		if (task?.kind !== "task" || !task.fulfilledThrough) continue
		if (task.fulfilledThrough !== task.messages.length) {
			delete task.fulfilledThrough
			continue
		}
		if (task.status !== "finished" || subject.running || subject.pending ||
			task.steps?.some((s) => s.status !== "done") || section(subject.life, now) !== "active") continue
		subject.life = settle(subject, state.policy, now)
		delete task.fulfilledThrough
	}
	const review = refresh(all, now, policy)
	const removed = new Set<string>()
	for (const item of state.items) {
		const check = review[item.id]
		if (!check) throw Error("Missing retention evaluation")
		item.life = check.life
		if (check.due) for (const id of deletionSet(state.items, item)) removed.add(id)
	}
	if (removed.size) removeItems(state, removed)
}

export { finish } from "./task-run"
export type Job =
	| BuildJob
	| SideJob
	| {
			id: string
			model: string
			prompt: string
			history?: History
			requestIndex: number
			apps?: ApprovedApp[]
			createApp?: boolean
			templateDraft?: Task["templateDraft"]
			revisionTarget?: string
			images?: [string, string]
			source?: View
	  }
export const guestGrant = function (state: State, id: string, code: string, now: number) {
	const share = state.shares.find((s) => s.id === id && s.expires > now && s.codeHash === digest(code))
	if (!share || !currentGrant(state.items, share))
		throw new Denied("Wrong code, expired link or access revoked.")
	return share
}

export const sharedView = function (state: State, share: Share): Guest {
	const item = requireItem(state, share.item)
	const { mode, expires, version, snapshot } = share
	const base = { mode, expires, version, stale: false }
	if (mode === "resource") return { ...base, title: item.title, frames: [directFrame(state.items, share)] }
	if (mode === "application") {
		if (item.kind !== "application") throw new Denied("App unavailable.")
		return { ...base, title: item.title, frames: guestFrames(state.items, item, share) }
	}
	if (mode === "conversation") return { ...base, title: "Selected messages", snapshot }
	if (item.kind !== "resource") throw new Denied("This item is unavailable.")
	if (mode === "template")
		return { ...base, title: "Reusable " + latest(item).kind, view: template(latest(item)) }
	if (mode === "decision")
		return {
			...base,
			title: item.title,
			view: item.history[version - 1],
			stale: version !== item.history.length || (!!item.choice && item.decisionShare !== share.id),
			choice: item.decisionShare === share.id && item.choiceVersion === version ? item.choice : undefined,
		}
	return { ...base, title: item.title, view: latest(item), version: item.history.length }
}

export const respond = function (state: State, share: Share, a: GuestAction, now: number) {
	if (share.expires <= now || !state.shares.includes(share)) throw new Denied("Link expired or revoked.")
	if (a.op === "choose" ? share.mode !== "decision" || a.version !== share.version : share.mode !== "edit")
		throw new Denied("This action is outside the invitation.")
	mutate(state, current(requireItem(state, share.item), a.version), a, now, share.id)
}

const createShare = function (state: State, a: Extract<Action, { op: "share" }>, now: number, base: string) {
	const item = requireItem(state, a.id)
	const { mode, version } = a
	const code = randomBytes(10).toString("hex")
	const share: Share = {
		id: crypto.randomUUID(),
		item: a.id,
		mode,
		version,
		expires: now + a.hours * 3600000,
		codeHash: digest(code),
	}
	if (mode === "resource") {
		// Older clients only preview the original view. A matching version
		// number on a different view is never evidence that it was reviewed.
		if (!isRoot(item) || (a.reviewedView ?? item.id) !== (item.defaultView ?? item.id))
			throw new Denied("Review the current default view before sharing.")
		share.recipient = a.recipient
		share.access = a.access
		grantResource(state, share)
	} else if (mode === "application") {
		if (item.kind !== "application" || version !== item.history.length || !a.recipient || !a.permissions)
			throw new Denied("Review the current app, recipient and permissions.")
		share.recipient = a.recipient
		share.permissions = a.permissions
		share.views = reviewGrant(state.items, item, a.permissions).views
	} else if (mode === "conversation") {
		if (item.kind === "task" && item.templateDraft) throw new Denied("Template drafts stay private.")
		if (item.kind !== "task" || !a.selected.length || item.messages.length !== version)
			throw new Denied(conflict)
		share.snapshot = item.messages
			.filter((_, i) => a.selected.includes(i))
			.map(({ role, text }) => ({ role, text }))
		if (!share.snapshot.length) throw new Denied("Select messages to include.")
	} else {
		const r = current(item, version)
		if (r.defaultView) throw new Denied("The original view is no longer available.")
		if (
			mode === "decision" &&
			(!pending(state.items, r) || !r.task || !state.items.some((i) => i.id === r.task))
		)
			throw new Denied("Choose an undecided comparison in its original conversation.")
		if (mode === "edit" && (r.fixed || latest(r).kind !== "list"))
			throw new Denied("This view cannot be edited.")
	}
	state.shares.push(share)
	return { link: base + "/#guest=" + share.id, code }
}

export const change = function (
	state: State,
	a: Action,
	now: number,
	desktop: boolean,
	base: string,
	revision: string,
): Result & { job?: Job } {
	if ("revision" in a && a.revision !== undefined && a.revision !== revision) throw new Denied(conflict)
	switch (a.op) {
		case "undoTemplate": {
			const task = requireItem(state, a.task)
			if (task.kind !== "task" || !task.previousDraft || task.status === "working" ||
				!task.templateDraft || task.templateDraft.published || task.previousDraft.trial !== task.templateDraft.trial)
				throw new Denied("This revision can no longer be discarded.")
			validateTemplateDraft(state, task.previousDraft)
			task.templateDraft = { ...task.previousDraft, version: task.templateDraft.version + 1 }
			delete task.previousDraft
			task.life = reopen(task.life)
			task.messages.push({ role: "assistant", text: "Restored the previous private draft." })
			task.updated = now
			break
		}
		case "useTemplate":
		case "saveTemplate":
		case "updateTemplateDraft":
		case "removeTemplate":
			return manageTemplate(state, a, now)
		case "favorite":
		case "visit":
		case "identify":
			organizeApp(state, a, now)
			break
		case "read": {
			const task = requireItem(state, a.id)
			if (task.kind !== "task") throw new Denied("Choose a conversation.")
			if (task.updated === a.updated) delete task.unread
			break
		}
		case "askSide":
		case "stopSide":
		case "deleteSide": {
			const task = requireItem(state, a.task)
			if (task.kind !== "task") throw new Denied("Choose a conversation.")
			if (a.op === "askSide") return askSide(state.items, task, a)
			manageSide(task, a)
			break
		}
		case "decideStep":
			decideStep(state, a.task, a.step, a.apply, now)
			break
		case "build":
			return beginBuild(state, a, now)
		case "preferView":
		case "restore":
		case "unbind":
		case "review":
			return { open: manageApp(state, a, now) }
		case "replaceDefault": {
			const root = requireItem(state, a.id)
			if (!isRoot(root) || (root.kind === "application" && root.received))
				throw new Denied("Only the owner can replace an app’s original view.")
			const current = defaultView(state.items, root)
			const next = resolveView(state.items, { resourceId: root.id, viewId: a.replacement })
			if (next?.kind !== "application" || next.personalFor !== root.id || next.id === current.id)
				throw new Denied("Choose a different view for this app first.")
			if (state.items.some((item) => item.kind === "task" && item.buildingWith?.includes(current.id)))
				throw new Denied("Finish the active request first.")
			// Individual view invitations end with their interface. A Phase 3
			// resource grant continues to cover all independently authorized views.
			for (const grant of state.invitations ?? [])
				if (grant.scope === "view" && grant.target === current.id) grant.revoked = true
			state.shares = state.shares.filter((s) => {
				if (s.item !== root.id && !s.views?.some((view) => view.id === current.id)) return true
				endShare(state, s, "revoked")
				return false
			})
			if (current.id === root.id) {
				// The original resource ID still owns the data. Retire the code
				// and aliases, without assigning the old view ID to its successor.
				if (root.kind === "application") {
					root.history = []
					root.bindings = []
					root.disconnected = []
				}
			} else removeItems(state, new Set([current.id]))
			root.defaultView = next.id
			if (root.preferredView === next.id) delete root.preferredView
			root.updated = now
			return { open: root.id }
		}
		case "setHome":
			setHome(state, a.id, a.view)
			break
		case "run":
			return begin(state, a, now)
		case "stop":
		case "forget": {
			const task = requireItem(state, a.id)
			if (task.kind !== "task") throw new Denied("Choose a conversation.")
			if (a.op === "forget") {
				delete task.grant
				delete task.grantIncludesHistory
			} else if (task.status === "working") {
				task.status = "interrupted"
				task.activity.push("Stopped by you")
			}
			break
		}
		case "choose":
		case "edit":
			mutate(state, current(requireItem(state, a.id), a.version), a, now)
			usedApp(state, a.id, now)
			break
		case "undo": {
			const r = current(requireItem(state, a.id), a.version)
			const previous = r.history.at(-2)
			if (!previous) throw new Denied("No earlier version.")
			mutate(state, r, { op: "edit", view: previous, version: a.version }, now)
			usedApp(state, a.id, now)
			break
		}
		case "copy": {
			const original = requireItem(state, a.id)
			if (original.kind === "application" && !original.received && !a.live) {
				if (original.history.length !== a.version || original.personalFor || original.defaultView)
					throw new Denied(conflict)
				const data = viewSource(state.items, original.id)
				if (data && data.kind !== "data") throw new Denied(conflict)
				const dataset = data && independentData(data, a.title, now)
				const copy: Item = {
					...record(a.title, now), kind: "application", data: dataset?.id,
					history: [currentProgram(original)], bindings: structuredClone(original.bindings),
					disconnected: [...original.disconnected],
				}
				copyAliases(original, data, copy, dataset)
				if (dataset) state.items.push(dataset)
				state.items.push(copy)
				return { open: copy.id }
			}
			const r = current(original, a.version)
			const copy: Item = a.live
				? { ...record(a.title, now), kind: "live", source: r.id }
				: {
						...resource(a.title, latest(r), now),
						fixed: true,
						choice: r.choice,
						choiceVersion: r.choice ? 1 : undefined,
					}
			state.items.push(copy)
			return { open: copy.id }
		}
		case "life": {
			const item = requireItem(state, a.id)
			const all = subjects(state, now)
			const subject = all.find((s) => s.id === a.id)
			if (!subject) throw new Denied(conflict)
			switch (a.action) {
				case "pin":
					if (item.kind !== "task")
						throw new Denied("Use the star to favorite an app.")
					item.life.pinned = !item.life.pinned
					break
				case "settle":
				case "archive":
				case "reopen":
					organizeConversation(item, subject, a.action, state.policy, now)
					break
				case "snooze":
					if (!a.until || a.until <= now || item.life.settledAt !== undefined)
						throw new Denied("Pick a future time on active work.")
					item.life.snoozeUntil = a.until
					break
				case "delete": {
					if (item.kind === "application" && item.personalFor && isDefault(state.items, item))
						throw new Denied("Choose a replacement before deleting the default view.")
					const removed = deletionSet(state.items, item)
					const blocked = all.some(
						(s) =>
							!removed.has(s.id) &&
							(item.kind !== "task" || s.running) &&
							s.requires.some((id) => removed.has(id)),
					)
					if (a.revision !== revision || subject.running || blocked)
						throw new Denied("Stop work and remove dependent conversations or views first.")
					removeItems(state, removed)
					if (item.kind === "application" && item.personalFor) return { open: item.personalFor }
					break
				}
			}
			break
		}
		case "policy":
			state.policy = a.policy
			if (a.existing) maintain(state, now, a.policy)
			break
		case "options":
			if (a.detailed !== undefined) state.detailed = a.detailed
			if (a.presets) state.presets = [...new Set(a.presets)]
			break
		case "share":
			return createShare(state, a, now, base)
		case "receive":
		case "sync":
		case "resolveSync":
			throw new Denied("Connect to the owner first.")
		case "dismissNotice":
			state.notices = state.notices?.filter(n => n.id !== a.id)
			break
		case "downgrade": {
			const share = state.shares.find(s => s.id === a.id && s.mode === "resource")
			if (!share) throw new Denied("This sharing link is unavailable.")
			share.access = "read"
			break
		}
		case "revoke":
			for (const share of state.shares) if (share.id === a.id) endShare(state, share, "revoked")
			state.shares = state.shares.filter((s) => s.id !== a.id)
			break
		case "invite": {
			if (!desktop) throw new Denied("Pair from the desktop.")
			const token = secret()
			state.devices.push({
				id: crypto.randomUUID(),
				state: "invited",
				hash: digest(token),
				name: "Waiting for phone",
				code: "",
				expires: now + 300000,
			})
			return { link: base + "/#pair=" + token }
		}
		case "device": {
			if (!desktop) throw new Denied("Manage devices from the desktop.")
			const device = state.devices.find((d) => d.id === a.id)
			if (!a.approve) state.devices = state.devices.filter((d) => d.id !== a.id)
			else if (device && device.expires > now && device.state === "requested") {
				device.state = "active"
				device.code = ""
			} else throw new Denied("This device request is unavailable.")
		}
	}
	return {}
}
