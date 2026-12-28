export type Life = {
	pinned: boolean
	snoozeUntil?: number
	settledAt?: number
	archiveAt?: number
	deleteDays?: number
	deleteAt?: number
}

export type Policy = { archiveDays?: number; deleteDays?: number }

export type Subject = {
	permanent?: boolean
	id: string
	life: Life
	pending: boolean
	shared: boolean
	requires: string[]
	running: boolean
}

type Review = { life: Life; reasons: string[]; due: boolean }

const day = 86_400_000

export const section = function (life: Life, now: number) {
	if (life.settledAt !== undefined) {
		return life.archiveAt !== undefined && life.archiveAt <= now ? "archive" : "settled"
	}
	return life.snoozeUntil !== undefined && life.snoozeUntil > now ? "snoozed" : "active"
}

export const reopen = function (life: Life): Life {
	return { pinned: life.pinned }
}

const protections = function (subject: Subject, required: boolean) {
	const reasons: string[] = []
	if (subject.life.pinned) reasons.push("Pinned")
	if (subject.running) reasons.push("Work in progress")
	if (subject.pending) reasons.push("Pending decision")
	if (subject.shared) reasons.push("Active share")
	if (required) reasons.push("Needed by other work")
	return reasons
}

const schedule = function (life: Life, protectedNow: boolean, now: number, policy?: Policy): Life {
	const { pinned, settledAt } = life
	if (settledAt === undefined) return life
	if (policy?.archiveDays !== undefined && (!Number.isSafeInteger(policy.archiveDays) || policy.archiveDays < 0)) {
		throw new Error("Choose a whole number of days before archiving.")
	}

	// Applying a new timer can cancel a future archive without moving already
	// archived work back into the settled list.
	const archiveAt = !policy || (life.archiveAt !== undefined && life.archiveAt <= now)
		? life.archiveAt
		: policy.archiveDays === undefined ? undefined : settledAt + policy.archiveDays * day
	const settled = { pinned, settledAt, archiveAt }
	const deleteDays = policy ? policy.deleteDays : life.deleteDays
	if (deleteDays === undefined || archiveAt === undefined) return settled
	if (!Number.isSafeInteger(deleteDays) || deleteDays < 1) {
		throw new Error("Keep archived work for at least one whole day before deletion.")
	}

	// Preserve the opt-in but discard the deadline while protected. This also
	// covers a share expiring while the host is offline. The first refresh
	// after protection ends starts a full period, even for old archives.
	if (protectedNow) return { ...settled, deleteDays }
	const unchanged = life.archiveAt === archiveAt && life.deleteDays === deleteDays
	const deleteAt =
		unchanged && life.deleteAt !== undefined ? life.deleteAt : Math.max(archiveAt, now) + deleteDays * day
	return { ...settled, deleteDays, deleteAt }
}

export const settle = function (subject: Subject, policy: Policy, now: number): Life {
	if (subject.permanent) return subject.life
	if (subject.running) throw new Error("Finish or stop the running action before settling.")
	if (subject.life.settledAt !== undefined) return subject.life
	return schedule(
		{ pinned: subject.life.pinned, settledAt: now },
		protections(subject, false).length > 0,
		now,
		policy,
	)
}

export const archive = function (subject: Subject, policy: Policy, now: number): Life {
	if (subject.permanent) return subject.life
	if (subject.running) throw new Error("Finish or stop the running action before archiving.")
	if (section(subject.life, now) === "archive") return subject.life
	return schedule(
		{ pinned: subject.life.pinned, settledAt: subject.life.settledAt ?? now, archiveAt: now },
		protections(subject, false).length > 0,
		now,
		policy,
	)
}

// Supply all of one owner's work, including hidden and archived items. Preview
// and commit use the same calculation. Persist the returned timers after each
// change to pins, decisions, shares or references and before any cleanup.
export const refresh = function (
	subjects: readonly Subject[],
	now: number,
	applyPolicy?: Policy,
): Record<string, Review> {
	const required = new Set(subjects.flatMap((subject) => subject.requires.filter((id) => id !== subject.id)))
	return Object.fromEntries(
		subjects.map((subject) => {
			// Only conversations participate in retention schedules.
			if (subject.permanent) {
				const { pinned, snoozeUntil } = subject.life
				return [subject.id, { life: { pinned, snoozeUntil }, reasons: [], due: false }]
			}
			const reasons = protections(subject, required.has(subject.id))
			const life = schedule(subject.life, reasons.length > 0, now, applyPolicy)
			const due =
				reasons.length === 0 &&
				section(life, now) === "archive" &&
				life.deleteDays !== undefined &&
				life.deleteAt !== undefined &&
				life.deleteAt <= now
			return [subject.id, { life, reasons, due }]
		}),
	)
}
