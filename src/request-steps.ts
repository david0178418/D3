import type { z } from "zod"
import { fieldsFor, type Mutation, type Values } from "./applications"
import { recordStamp } from "./revision-review"
import { usedApp } from "./app-preferences"
import { canBind, canEdit, Denied, resourceSource, sourceFields, sourceRows } from "./bindings"
import { indexView, writeSource } from "./records"
import { referenceTo } from "./resource-views"
import { requestView, type AppContext } from "./request-context"
import type { recordChange, RequestContext, RequestStep, suggestedStep } from "./request-schema"
import type { Item, State, Task } from "./shared"

export type ApprovedApp = {
	ref: RequestContext
	input: AppContext
}

// Convert numbers in the reviewed snapshot to real identities only on the
// desktop. A parent inserted earlier in this same proposal can be referenced
// by the next number after the existing rows. No model-supplied data IDs.
const prepareEdits = function (
	items: Item[], step: RequestStep, changes: z.infer<typeof recordChange>[], now: number,
) {
	if (changes.length > 500) throw new Denied("Review at most 500 changes at a time.")
	if (!step.target || !changes.length) throw new Denied("No edits proposed. Ask again with the entries to change.")
	const source = resourceSource(items, step.target)
	if (!canBind(source) || !canEdit(source)) throw new Denied("This app is read-only.")
	if (source.kind === "resource" && !source.rowHistory) indexView(source)
	const snapshot = sourceRows(source)
	const links = snapshot.map(row => ({ id: row.id, collection: row.collection ?? "self" }))
	const used = new Set<number>()
	const preview = structuredClone(source)
	const root = items.find(i => i.id === step.target)
	if (root?.kind !== "application" && root?.kind !== "resource") throw new Denied("App unavailable.")
	step.recordVersion = source.history.length
	step.recordStamp = recordStamp({ items }, root)
	step.edits = changes.map(({ op: proposed, record, collection, cells }) => {
		// Zero denotes a new entry. A provider may express it as an update
		// of row zero. Never resolve it to an existing row or infer a deletion.
		const op = proposed === "update" && record === 0 ? "insert" : proposed
		const row = record ? snapshot[record - 1] : undefined
		if (op !== "insert" && (!record || !row || used.has(record))) throw new Denied("Check the proposed entry numbers.")
		if (op !== "insert" && record) used.add(record)
		const name = collection ?? row?.collection ?? "self"
		const fields = source.kind === "data" ? fieldsFor(source, name) : name === "self" ? sourceFields(source) : undefined
		if (!fields || /^source[0-9]+$/.test(name)) throw new Denied("Choose a collection in this app.")
		const values: Values = {}
		for (const { field, value } of cells) {
			const info = fields.find(f => f.name === field)
			if (!info || Object.hasOwn(values, field)) throw new Denied("Check the proposed fields.")
			if (info.references) {
				if (typeof value !== "number" || !Number.isInteger(value)) throw new Denied("Use entry numbers for links.")
				let link = links[value - 1]
				// Some providers count a new parent within its own collection.
				// Allow that spelling only for a new link to a new parent in
				// this proposal, never for a link to another existing record.
				if (op === "insert" && link?.collection !== info.references) {
					const parent = links.filter(entry => entry.collection === info.references)[value - 1]
					if (parent && links.indexOf(parent) >= snapshot.length) link = parent
				}
				if (!link || link.collection !== info.references) throw new Denied("Check the proposed links between entries.")
				values[field] = link.id
			} else values[field] = value
		}
		const operation = crypto.randomUUID()
		let mutation: Mutation
		if (op === "insert") {
			mutation = { op, name, values }
			links.push({ id: operation, collection: name })
		} else {
			if (!row) throw new Denied("Entry unavailable.")
			const identity = { name, id: row.id, version: row.version }
			mutation = op === "update" ? { ...identity, op, values } : { ...identity, op }
		}
		writeSource(preview, operation, mutation, now, "ask")
		return { operation, mutation, record: op === "insert" ? undefined : record }
	})
}

export const planSteps = function (
	items: Item[], approved: ApprovedApp[], suggestions: z.infer<typeof suggestedStep>[], now: number,
) {
	// Edits of one snapshot form one approval. Splitting a parent and its
	// children into separate writes would invalidate the second proposal.
	const groups: typeof suggestions = []
	for (const part of suggestions) {
		const group = part.kind === "records" && groups.find(g => g.kind === "records" && g.target === part.target)
		if (!group) groups.push({ ...part })
		else {
			group.changes = [...group.changes ?? [], ...part.changes ?? []]
			group.request = (group.request + " · " + part.request).slice(0, 8000)
		}
	}
	return groups.map(({ kind, target, request, changes }): RequestStep => {
		const step: RequestStep = { id: crypto.randomUUID(), kind, request, status: "pending" }
		try {
			if (kind === "create") return step
			const app = approved[target - 1]
			const view = requestView(items, app?.ref.id)
			if (!app || !view) throw new Denied("Choose an available app for this change.")
			const root = referenceTo(view).resourceId
			step.target = kind === "revise" ? view.id : root
			if (kind === "records") {
				if (!app.ref.records) throw new Denied("Include the app’s entries to propose changes.")
				prepareEdits(items, step, changes ?? [], now)
			}
			return step
		} catch (error) {
			return { ...step, status: "failed", error: error instanceof Denied ? error.message : "Check this part of the request." }
		}
	})
}

export const completeStep = function (task: Task, step: RequestStep, accepted: boolean, now: number) {
	step.status = accepted ? "done" : "declined"
	delete step.edits
	task.updated = now
	task.activity.push((accepted ? "Completed · " : "Declined · ") + step.request)
}

export const decideStep = function (state: State, taskId: string, stepId: string, apply: boolean, now: number) {
	const task = state.items.find(i => i.id === taskId)
	if (task?.kind !== "task" || task.status === "working" || task.proposal) throw new Denied("Finish the current request first.")
	const step = task.steps?.find(s => s.id === stepId)
	if (step?.status !== "pending") throw new Denied("This part is no longer pending.")
	if (apply) {
		if (step.kind !== "records" || !step.target || !step.edits?.length) throw new Denied("Review this action first.")
		const source = resourceSource(state.items, step.target)
		const root = state.items.find(i => i.id === step.target)
		if (!canBind(source) || !canEdit(source) || source.history.length !== step.recordVersion ||
			(root?.kind !== "application" && root?.kind !== "resource") || recordStamp(state, root) !== step.recordStamp)
			throw new Denied("The entries or access changed. Ask again using the latest data.")
		for (const { operation, mutation } of step.edits) writeSource(source, operation, mutation, now, "ask")
		usedApp(state, step.target, now)
	}
	completeStep(task, step, apply, now)
}
