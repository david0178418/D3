import { expect, test } from "bun:test"
import { refresh, reopen, section, settle, type Subject } from "../src/lifecycle"

const day = 86_400_000
const now = Date.UTC(2026, 0, 1)
const list: Subject = {
	id: "list",
	life: { pinned: false },
	requires: [],
	running: false,
	pending: false,
	shared: false,
}

const reviewList = function (subjects: Subject[], time: number) {
	const result = refresh(subjects, time).list
	if (!result) throw new Error("Missing list")
	return result
}

test("settlement requires an explicit stop and archive delay alone never enables deletion", () => {
	expect(() => settle({ ...list, running: true }, { archiveDays: 0 }, now)).toThrow()
	for (const archiveDays of [0, 7]) {
		const life = settle(list, { archiveDays }, now)
		expect(section(life, now)).toBe(archiveDays === 0 ? "archive" : "settled")
		const yearsLater = now + 3650 * day
		expect(section(life, yearsLater)).toBe("archive")
		expect(reviewList([{ ...list, life }], yearsLater).due).toBe(false)
	}
})

test("deletion counts from archival and reopening just before the deadline cancels cleanup", () => {
	const life = settle(list, { archiveDays: 7, deleteDays: 90 }, now)
	const due = now + 97 * day
	expect(reviewList([{ ...list, life }], due - 1).due).toBe(false)
	expect(reviewList([{ ...list, life }], due).due).toBe(true)
	const current = reopen(life)
	expect(section(current, due)).toBe("active")
	expect(reviewList([{ ...list, life: current }], due).due).toBe(false)
})

test("applying a policy to existing archives allows the full period and can be disabled", () => {
	const old = { ...list, life: settle(list, { archiveDays: 0 }, now - 90 * day) }
	const preview = refresh([old], now, { archiveDays: 0, deleteDays: 7 }).list
	if (!preview) throw new Error("Missing preview")
	expect(preview.life.deleteAt).toBe(now + 7 * day)
	expect(reviewList([old], now + 8 * day).due).toBe(false)
	const planned = { ...list, life: preview.life }
	const disabled = refresh([planned], now + day, { archiveDays: 0 }).list
	if (!disabled) throw new Error("Missing preview")
	expect(reviewList([{ ...list, life: disabled.life }], now + 8 * day).due).toBe(false)
})

test("live views protect their data without retaining the originating conversation", () => {
	const life = settle(list, { archiveDays: 0, deleteDays: 1 }, now)
	const trip = { ...list, id: "trip", life, requires: [list.id] }
	const view = {
		...list,
		id: "view",
		requires: [list.id],
		life: { pinned: true, snoozeUntil: now + 2 * day },
	}
	const result = refresh([{ ...list, life }, trip, view], now + day)
	expect(result.trip?.due).toBe(true)
	const saved = reviewList([{ ...list, life }, view], now + day)
	expect(saved.due).toBe(false)
	expect(saved.reasons.length).toBeGreaterThan(0)
	expect(section(view.life, now + day)).toBe("snoozed")
	expect(section(view.life, now + 2 * day)).toBe("active")
	expect(reopen(view.life).pinned).toBe(true)
})

test("overdue work gets a fresh period after the last share, pin or decision clears", () => {
	const life = settle(list, { archiveDays: 0, deleteDays: 1 }, now)
	const expired = now + 2 * day
	for (const protectedItem of [
		{ ...list, life, shared: true },
		{ ...list, life, pending: true },
		{ ...list, life: { ...life, pinned: true } },
	]) {
		const held = reviewList([protectedItem], expired)
		expect(held.due).toBe(false)
		const restored = { ...list, life: { ...held.life, pinned: false } }
		const reconnect = expired + 10 * day
		const released = reviewList([restored], reconnect)
		expect(released.due).toBe(false)
		const saved = { ...list, life: released.life }
		expect(reviewList([saved], reconnect + day - 1).due).toBe(false)
		expect(reviewList([saved], reconnect + day).due).toBe(true)
	}
})
