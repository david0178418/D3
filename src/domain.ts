import { begin, record, resource, requireItem, current } from "./task-run"
import { randomBytes } from "node:crypto"
import { beginBuild, manageApp, type BuildJob } from "./app-domain"
import { Denied } from "./bindings"
import type { History } from "./conversation"
import { endShare, grantResource } from "./resource-host"
import { forgetViews } from "./replica"
import { directFrame, currentGrant, guestFrames, reviewGrant } from "./grants"
import { mutate } from "./view-edits"
import { askSide, manageSide, type SideJob } from "./side-chat"
import { digest } from "./storage"
import { refresh, reopen, settle, type Policy } from "./lifecycle"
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

export const maintain = function (state: State, now: number, policy?: Policy) {
	for (const item of state.items) {
		if (item.kind === "task" && item.status !== "working") delete item.buildingWith
	}
	forgetViews(state)
	state.shares = state.shares.filter(s => {
		if (s.expires <= now) {
			endShare(state, s, "expired")
			return false
		}
		return s.mode !== "application" || currentGrant(state.items, s)
	})
	state.devices = state.devices.filter((d) => d.state === "active" || d.expires > now)
	const count = state.items.length
	const review = refresh(subjects(state, now), now, policy)
	state.items = state.items.filter((i) => {
		const check = review[i.id]
		if (!check) throw Error("Missing retention evaluation")
		i.life = check.life
		return !check.due
	})
	// Task-only replies have no lifecycle outside their conversation.
	const tasks = new Set(state.items.filter((i) => i.kind === "task").map((i) => i.id))
	state.items = state.items.filter(
		(i) => i.kind !== "resource" || !i.temporary || (!!i.task && tasks.has(i.task)),
	)
	if (state.items.length < count) maintain(state, now)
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
			temporary?: boolean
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
		if (item.kind !== "application") throw new Denied("Application unavailable.")
		return { ...base, title: item.title, frames: guestFrames(state.items, item, share) }
	}
	if (mode === "conversation") return { ...base, title: "Selected messages", snapshot }
	if (item.kind !== "resource") throw new Denied("Resource unavailable.")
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
		share.recipient = a.recipient
		share.access = a.access
		grantResource(state, share)
	} else if (mode === "application") {
		if (item.kind !== "application" || version !== item.history.length || !a.recipient || !a.permissions)
			throw new Denied("Review the current application, recipient and permissions.")
		share.recipient = a.recipient
		share.permissions = a.permissions
		share.views = reviewGrant(state.items, item, a.permissions).views
	} else if (mode === "conversation") {
		if (item.kind !== "task" || !a.selected.length || item.messages.length !== version)
			throw new Denied(conflict)
		share.snapshot = item.messages
			.filter((_, i) => a.selected.includes(i))
			.map(({ role, text }) => ({ role, text }))
		if (!share.snapshot.length) throw new Denied("Select messages to include.")
	} else {
		const r = current(item, version)
		if (
			mode === "decision" &&
			(!pending(state.items, r) || !r.task || !state.items.some((i) => i.id === r.task))
		)
			throw new Denied("Choose a pending comparison with its original task.")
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
	if ("revision" in a && a.revision !== revision) throw new Denied(conflict)
	if ("id" in a && ["share", "life", "copy"].includes(a.op)) {
		const target = requireItem(state, a.id)
		if (target.kind === "resource" && target.temporary)
			throw new Denied("Keep the reply as a resource first.")
	}
	switch (a.op) {
		case "askSide":
		case "stopSide":
		case "deleteSide": {
			const task = requireItem(state, a.task)
			if (task.kind !== "task") throw new Denied("Choose a task.")
			if (a.op === "askSide") return askSide(state.items, task, a)
			manageSide(task, a)
			break
		}
		case "build":
			return beginBuild(state, a, now)
		case "preferView":
		case "restore":
		case "unbind":
		case "review":
			manageApp(state, a, now)
			break
		case "keep":
			current(requireItem(state, a.id), a.version).temporary = false
			break
		case "run":
			return begin(state, a, now)
		case "stop":
		case "forget": {
			const task = requireItem(state, a.id)
			if (task.kind !== "task") throw new Denied("Choose a task.")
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
			break
		case "undo": {
			const r = current(requireItem(state, a.id), a.version)
			const previous = r.history.at(-2)
			if (!previous) throw new Denied("No earlier version.")
			mutate(state, r, { op: "edit", view: previous, version: a.version }, now)
			break
		}
		case "copy": {
			const r = current(requireItem(state, a.id), a.version)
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
					item.life.pinned = !item.life.pinned
					break
				case "settle":
					if (subject.running) throw new Denied("Stop the running action first.")
					item.life = settle(subject, state.policy, now)
					break
				case "reopen":
					item.life = reopen(item.life)
					break
				case "snooze":
					if (!a.until || a.until <= now || item.life.settledAt !== undefined)
						throw new Denied("Pick a future time on active work.")
					item.life.snoozeUntil = a.until
					break
				case "delete":
					if (a.revision !== revision || subject.running || all.some((s) => s.requires.includes(a.id)))
						throw new Denied("Stop work and remove dependent tasks or views first.")
					for (const share of state.shares) if (share.item === item.id) endShare(state, share, "deleted")
					state.items = state.items.filter((i) => i.id !== item.id)
					state.shares = state.shares.filter((s) => !covers(state.items, s, a.id))
					break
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
			if (!share) throw new Denied("This resource link is unavailable.")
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
