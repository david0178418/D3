import { randomBytes } from "node:crypto"
import { currentProgram, Denied, viewSource } from "./bindings"
import { ChooseDestination, inputFields, originalDefinition, sameSource, structureChanged } from "./delivery"
import { deliverRecord } from "./deliver-record"
import { projectRows } from "./layout-data"
import { builtinProgram } from "./builtin-program"
import { activeInvitations, guestCatalog, sharable } from "./guest-access"
import { invitationRequest, visitRequest, type GuestContent, type GuestEdit, type GuestEntry,
	type InvitationList, type Visit } from "./guest-protocol"
import { guestInputs } from "./grants"
import { isRoot, referenceTo, resolveView, viewChoices } from "./resource-views"
import { latest, type Invitation, type State } from "./shared"
import { digest, type storage } from "./storage"
import { MissingHistory } from "./owner-host"
import { adoptDesign, saveDesign } from "./template-domain"

type Commit = <T>(fn: (draft: State) => T) => T

export const sharedItemIds = function (state: State) {
	const recipients = new Map<string, Invitation[]>()
	for (const grant of activeInvitations(state, Date.now())) {
		const recipient = grant.account ?? grant.claimedBy ?? grant.id
		const group = recipients.get(recipient) ?? []
		group.push(grant)
		recipients.set(recipient, group)
	}
	const ids = new Set<string>()
	for (const grants of recipients.values()) {
		for (const entry of guestCatalog(state.items, grants, state.templates).catalog) ids.add(entry.id)
	}
	return [...ids]
}

export const serveInvitations = function (state: State, body: unknown, commit: Commit, revision?: string): InvitationList {
	const action = invitationRequest.parse(body)
	if (action.op === "issue" && action.revision !== undefined && action.revision !== revision)
		throw new Denied("The workspace changed. Review access again before inviting someone.")
	const now = Date.now()
	const summarize = function (draft: State, issued?: InvitationList["issued"]) {
		const active = activeInvitations(draft, now).map((grant) => ({
			id: grant.id, name: grant.name, scope: grant.scope, target: grant.target, access: grant.access,
			conversations: grant.conversations, expires: grant.expires, accepted: !!(grant.account || grant.claimedBy),
			title: grant.scope === "template" ? draft.templates?.find((t) => t.id === grant.target)?.design.title ?? "Removed" :
				grant.target ? draft.items.find((i) => i.id === grant.target)?.title ?? "Removed" : "Entire workspace",
		}))
		const roots = draft.items.filter(sharable)
		const targets = [
			...(draft.templates ?? []).map(({ id, design }) => ({ id, title: design.title, scope: "template" as const })),
			...roots.map(({ id, title }) => ({ id, title, scope: "resource" as const })),
			...viewChoices(draft.items).filter((c) => roots.some((r) => r.id === c.ref.resourceId))
				.map((c) => ({ id: c.ref.viewId, title: c.title + " · " + c.viewTitle, scope: "view" as const })),
		]
		return { active, issued, targets }
	}
	if (action.op === "list") return summarize(state)
	return commit((draft) => {
		if (action.op !== "issue") {
			const grant = activeInvitations(draft, now).find((g) => g.id === action.id)
			if (!grant) throw new Denied("This invitation is no longer active.")
			if (action.op === "revoke") grant.revoked = true
			else grant.access = "view"
			return summarize(draft)
		}
		const { scope, target, name, conversations, expires, access } = action
		if ((scope === "workspace") !== !target || (scope !== "workspace" && conversations))
			throw new Denied("Choose a scope for this invitation.")
		if (expires && expires <= now) throw new Denied("Choose a time in the future.")
		const item = draft.items.find((i) => i.id === target)
		if (scope === "template" && !draft.templates?.some((template) => template.id === target))
			throw new Denied("Choose an available template.")
		if (scope === "resource" && !sharable(item)) throw new Denied("Choose an app.")
		if (scope === "view" && ((item?.kind !== "application" && item?.kind !== "resource") ||
			!resolveView(draft.items, referenceTo(item)) ||
			!sharable(draft.items.find((i) => i.id === referenceTo(item).resourceId))))
			throw new Denied("Choose an available view.")
		const id = crypto.randomUUID()
		const code = randomBytes(10).toString("hex")
		draft.invitations ??= []
		draft.invitations.push({ id, name, scope, target, conversations, access, expires, codeHash: digest(code) })
		return summarize(draft, { id, code })
	})
}

const inputsFor = function (state: State, entry: GuestEntry) {
	if (entry.kind === "chat" || entry.kind === "template") return []
	const inputs = guestInputs(state.items, entry.id, entry.kind === "view" ? entry.version : undefined)
	return (inputs ?? []).map((input) => ({ ...input, writable: !!entry.editUntil && input.writable }))
}

const readContent = function (state: State, entry: GuestEntry): GuestContent {
	if (entry.kind === "template") {
		const template = state.templates?.find((t) => t.id === entry.id && t.version === entry.version)
		if (!template) throw new Denied("This template is unavailable.")
		return { key: entry.key, inputs: [], template, tag: digest(JSON.stringify(template)) }
	}
	const item = state.items.find((i) => i.id === entry.id)
	if (!item) throw new Denied("This item is unavailable.")
	const inputs = inputsFor(state, entry).map(({ name, source, writable, definition }) => {
		const kind = source.kind === "resource" ? latest(source).kind : undefined
		return {
			name, source: source.id, writable, fields: inputFields(source, name, definition),
			rows: projectRows(source, name, definition),
			definition: definition?.id ?? (source.kind === "data" ? source.definitions?.at(-1)?.id : undefined),
			builtin: kind === "compare" ? undefined : kind,
		}
	})
	const messages = entry.kind === "chat" && item.kind === "task"
		? item.messages.map(({ role, text, images }) => ({ role, text, ...(images && { images }) })) : undefined
	const program = entry.kind !== "view" ? undefined :
		item.kind === "application" ? currentProgram(item) :
		item.kind === "resource" ? builtinProgram(item, !!inputs[0]?.writable) : undefined
	const content = { key: entry.key, inputs, program, messages }
	return { ...content, tag: digest(JSON.stringify(content)) }
}

const editWorkspace = function (state: State, edit: GuestEdit, now: number, operation: string) {
	if (state.items.some((item) => item.id === operation))
		throw new Denied("This operation ID has already been used.")
	const common = { id: operation, updated: now, life: { pinned: false } }
	if (edit.op === "editTemplate") {
		saveDesign(state, edit.design, edit.examples, edit.id, edit.version, edit.stamp)
		return
	}
	if (edit.op === "useTemplate") {
		const template = state.templates?.find((t) => t.id === edit.id && t.version === edit.version && t.stamp === edit.stamp)
		if (!template) throw new Denied("Reopen the latest template before creating an app.")
		adoptDesign(state, template.design, [], now, operation)
		return
	}
	if (edit.op === "create") {
		state.items.push({ ...common, title: edit.title, kind: "resource", fixed: false, history: [edit.view] })
		return
	}
	const item = state.items.find((i) => i.id === edit.id)
	if ((item?.kind !== "application" && item?.kind !== "resource") ||
		!sharable(state.items.find((i) => i.id === referenceTo(item).resourceId)))
		throw new Denied("Choose an available shared item.")
	switch (edit.op) {
		case "rename":
			item.title = edit.title
			item.updated = now
			return
		case "changeView":
			if (item.kind !== "application" || item.defaultView || item.history.length !== edit.version)
				throw new Denied("The view changed. Reopen it first.")
			item.history.push(edit.program)
			item.updated = now
			return
		case "newView":
			if (!isRoot(item)) throw new Denied("Choose an app for the new view.")
			state.items.push({
				...common, kind: "application", title: edit.title, personalFor: item.id,
				data: viewSource(state.items, item.id)?.id, bindings: [], disconnected: [], history: [edit.program],
			})
	}
}

export const visit = function (
	state: State,
	body: unknown,
	commit: Commit,
	account?: string,
	store?: Pick<ReturnType<typeof storage>, "checkpoint" | "recognizes">,
): Visit {
	const request = visitRequest.parse(body)
	const now = Date.now()
	const device = digest(request.device)
	const owned = function (g: Invitation) {
		return g.account ? g.account === account : g.claimedBy === device
	}
	// A newly reached replica may still be waiting for the invitation or
	// claim. Its absence is not proof of loss and must not erase pending work.
	const previous = state.invitations?.find((g) => g.id === request.invite)
	if (!previous) throw new MissingHistory("Waiting for the invitation to synchronize with this desktop.")
	const active = activeInvitations(state, now)
	for (const id of request.knownAccess ?? []) {
		const grant = state.invitations?.find((g) => g.id === id)
		if (!grant || (active.includes(grant) && !owned(grant)))
			throw new MissingHistory("Waiting for this desktop to confirm the previous access.")
	}
	// A replica can know the grant before it has seen a newly shared item.
	// Replacing the last catalog from that peer would discard cached views,
	// pins and pending mutations. Checkpoints travel atomically with replicas.
	// A confirmed end to all known access still clears the copy immediately.
	if (request.checkpoint && !store?.recognizes(request.checkpoint) &&
		active.some((grant) => owned(grant) && request.knownAccess?.includes(grant.id)))
		throw new MissingHistory("Waiting for this desktop to synchronize the last shared changes.")
	const associate = !!account && active.some((g) => g.claimedBy === device && !g.account)
	const claim = !!request.code && !owned(previous)
	if (claim && (previous.codeHash !== digest(request.code ?? "") || !active.includes(previous) ||
		previous.account || previous.claimedBy))
		throw new Denied("This code is invalid or the invitation has already been used or revoked.")
	if (request.edit && request.write) throw new Denied("Send one change at a time.")

	const process = function (draft: State): Visit {
		const grants = activeInvitations(draft, now)
		if (claim) {
			const invitation = grants.find((g) => g.id === request.invite)
			if (!invitation || invitation.claimedBy || invitation.account) throw new Denied("Invitation already used.")
			invitation.claimedBy = device
		}
		// Exchange the anonymous capability for the verified account. The old
		// device secret cannot be used again after sign-out.
		if (account) for (const grant of grants) {
			if (grant.claimedBy !== device || grant.account) continue
			grant.account = account
			delete grant.claimedBy
		}
		const accepted = grants.filter(owned)
		const { workspace, catalog } = guestCatalog(draft.items, accepted, draft.templates)
		const invite = accepted.find((g) => g.id === request.invite)
		const root = draft.items.find((item) => item.id === invite?.target)
		const target = invite?.scope === "resource" && isRoot(root) ? root.defaultView ?? root.id : invite?.target
		const selected = catalog.find((entry) => entry.kind === (invite?.scope === "template" ? "template" : "view") &&
			(!target || entry.id === target))
			?? catalog.find((entry) => entry.resource === invite?.target)
		const result: Visit = {
			workspace, catalog, contents: [], access: accepted.map((g) => g.id), associated: associate, account,
			selected: selected ? selected.key : undefined,
		}
		if (request.edit) {
			const { operation, action } = request.edit
			const permission = accepted.find((grant) => grant.access === "edit" &&
				(grant.scope === "workspace" ||
					(action.op === "editTemplate" && grant.scope === "template" && grant.target === action.id)))
			if (!permission) throw new Denied("Workspace editing requires a workspace Edit invitation.")
			// A lost response can be retried on another replica. Copy only the
			// receipt with the grant, never an additional snapshot of its data.
			const prior = (draft.invitations ?? []).flatMap((grant) => grant.edits ?? [])
				.find((receipt) => receipt.operation === operation)
			const fingerprint = digest(JSON.stringify(action))
			if (prior && prior.digest !== fingerprint) throw new Denied("This edit ID is already in use.")
			if (!prior) {
				editWorkspace(draft, action, now, operation)
				permission.edits ??= []
				permission.edits.push({ operation, digest: fingerprint })
			}
			result.receipt = { operation }
			return result
		}
		const { write } = request
		if (write) {
			const entry = catalog.find((e) => e.key === write.key)
			if (!entry || entry.version < write.version) throw new Denied("Reopen this view before editing.")
			const input = inputsFor(draft, entry).find((i) => i.name === write.mutation.name)
			if (!input?.writable || !sameSource(input.source, write.source))
				throw new Denied("The binding changed or access is now read-only.")
			if ((entry.version !== write.version && !structureChanged(input.source, write.definition)) ||
				(input.definition && input.definition.id !== originalDefinition(input.source, write.definition)?.id))
				throw new Denied("Reopen this view before editing.")
			// Older guest queues could send an optimistic version as their
			// update base. It cannot describe a row newer than the definition
			// that the guest used. Keep a prior receipt valid for exact retries.
			const { mutation } = write
			if (!write.bases && mutation.op !== "insert" && input.source.kind === "data" &&
				!input.source.receipts.some((r) => r.operation === write.operation) &&
				structureChanged(input.source, write.definition) && !input.definition) {
				const previous = originalDefinition(input.source, write.definition)
				const next = input.source.definitions?.find((d) => previous && d.from > previous.from)
				if (next && !input.source.history.slice(0, next.from - 1).some((change) =>
					change.rows.some((row) => row.id === mutation.id && row.version === mutation.version)))
					throw new Denied("This edit has no confirmed version before the app changed. Review it again.")
			}
			try {
				const row = deliverRecord(input.source, { ...write, bases: write.bases ?? [] }, now, entry.key)
				result.receipt = { operation: write.operation, assigned: row?.id, version: row?.version, changed: row?.changed }
			} catch (error) {
				if (!(error instanceof ChooseDestination)) throw error
				if (input.definition || /^source[0-9]+$/.test(input.name))
					throw new Denied("Ask the owner to update this view before adding the entry.")
				result.placement = { operation: write.operation, destinations: error.destinations }
			}
		}
		for (const { key, known } of request.reads ?? []) {
			const entry = catalog.find((e) => e.key === key)
			if (!entry) continue
			const content = readContent(draft, entry)
			if (content.tag !== known) result.contents.push(content)
		}
		return result
	}
	const result = claim || associate || request.write || request.edit ? commit(process) : process(state)
	// A claim or edit can publish its own checkpoint. Capture it after commit.
	if (store && result.access.length) result.checkpoint = store.checkpoint
	return result
}
