import {
	accessSchema,
	connection,
	embeddedRefs,
	endedReason,
	replicaSchema,
	viewRefSchema,
} from "./resource-protocol"
import { clouds, isCloud, modelMenu, providerModels } from "./providers"
import { z } from "zod"
import {
	appFieldsSchema,
	collectionsSchema, definitionSchema, changeSchema, seedsSchema, validRows, validStructure, fieldsFor, type AppRow,
	pathSchema,
	fieldsSchema,
	matches,
	programSchema,
	referenceSchema,
	rowSchema,
} from "./applications"
import { designShape, requestContext, requestStep } from "./request-schema"
import type { Life, Policy } from "./lifecycle"
import { savedTemplateSchema, templateDraftSchema } from "./templates"

export const imageSchema = z
	.string()
	.max(4_500_000)
	.regex(/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/]+=*$/)
export const imagesSchema = z.tuple([imageSchema, imageSchema])
const label = z.string().trim().min(1).max(200)
export const viewSchema = z.discriminatedUnion("kind", [
	z.object({ kind: z.literal("compare"), images: imagesSchema }),
	z.object({
		kind: z.literal("list"),
		rows: z.array(z.object({ label, group: z.string().max(200), done: z.boolean() })).max(500),
	}),
	z.object({ kind: z.literal("chart"), bars: z.array(z.object({ label, value: z.number() })).max(500) }),
	z.object({ kind: z.literal("document"), text: z.string().max(100_000) }),
])
export const choiceSchema = z.object({
	index: z.union([z.literal(0), z.literal(1)]),
	note: z.string().max(1000),
})
export type View = z.infer<typeof viewSchema>
export type Choice = z.infer<typeof choiceSchema>

const id = z.uuid()
const lifeSchema = z.object({
	pinned: z.boolean(),
	snoozeUntil: z.number().optional(),
	settledAt: z.number().optional(),
	archiveAt: z.number().optional(),
	deleteAt: z.number().optional(),
	deleteDays: z.number().optional(),
}) satisfies z.ZodType<Life>
export const policySchema = z.object({
	archiveDays: z.int().min(0).max(36500).optional(),
	deleteDays: z.int().min(1).max(36500).optional(),
}) satisfies z.ZodType<Policy>
const icon = z.string().trim().min(1).max(32)
const common = { id, title: z.string(), icon: icon.optional(), life: lifeSchema, updated: z.number() }
const version = z.int().positive()
const prompt = z.string().trim().min(1).max(8000)
const message = z.object({
	role: z.enum(["you", "assistant", "guest"]),
	text: z.string(),
	contexts: z.array(id).max(6).optional(),
	images: imagesSchema.optional(),
	resource: id.optional(),
	build: z.literal(true).optional(),
	recover: id.optional(),
	appSuggestion: z.object({ requestIndex: z.int().nonnegative(), revise: id.optional() }).optional(),
})
// Parent messages and resource versions are append-only. A side chat can
// refer to a fixed point in both histories without copying their contents.
const sideContext = z.strictObject({ through: version, resourceVersion: version.optional() })
const sideResult = z.union([z.strictObject({ reply: z.string() }), z.strictObject({ error: z.string() })])
const sideChat = z.object({
	id,
	context: sideContext,
	turns: z.array(z.object({ prompt, model: label, result: sideResult.optional(), executionHost: id.optional() })).min(1),
})
export type SideChat = z.infer<typeof sideChat>
export type SideResult = z.infer<typeof sideResult>
export const runningTurn = function (chat: SideChat) {
	const turn = chat.turns.at(-1)
	return turn?.result ? undefined : turn
}
const references = z.array(referenceSchema).max(12)
const taskSchema = z.object({
	previousDraft: templateDraftSchema.optional(),
	templateDraft: templateDraftSchema.optional(),
	...common,
	kind: z.literal("task"),
	steps: z.array(requestStep).optional(),
	apps: z.array(id).optional(),
	unread: z.boolean().optional(),
	fulfilledThrough: z.int().positive().optional(),
	messages: z.array(message),
	sideChats: z.array(sideChat).optional(),
	model: label.optional(),
	activity: z.array(z.string()),
	status: z.enum(["working", "finished", "failed", "interrupted"]),
	source: id.optional(),
	grant: z.string().optional(),
	grantHost: id.optional(),
	executionHost: id.optional(),
	grantIncludesHistory: z.literal(true).optional(),
	buildingWith: z.array(id).optional(),
	proposal: z
		.object({
			id,
			app: id,
			version,
			bindingCount: z.int().nonnegative(),
			step: id.optional(),
			additions: references.optional(),
			program: programSchema,
			fields: appFieldsSchema,
			impact: z.array(z.string()).optional(),
			accessStamp: z.string().optional(),
			plan: z.object({
				title: label, change: changeSchema, collections: seedsSchema.optional(),
				stamp: z.string(), at: version,
			}).optional(),
		})
		.optional(),
})
const receipt = z.object({
	operation: id,
	digest: z.string(),
	row: z.object({ id, version, changed: z.boolean() }).optional(),
})
// Never silently drop an older conversation-only flag and thereby publish
// private work through a whole-workspace invitation on startup or restore.
const appFormat = { error: "Incompatible app format. Keep this workspace or backup for the earlier D3 version and start with a fresh D3_HOME." }
const resourceSchema = z.strictObject({
	...common,
	kind: z.literal("resource"),
	defaultView: id.optional(),
	preferredView: id.optional(),
	history: z.array(viewSchema).min(1),
	task: id.optional(),
	fixed: z.boolean(),
	choice: choiceSchema.optional(),
	choiceVersion: version.optional(),
	decisionShare: id.optional(),
	rowHistory: z.array(z.array(z.object({ id, version }))).optional(),
	receipts: z.array(receipt).optional(),
}, appFormat)
const aliasSchema = z.object({ ...common, kind: z.literal("live"), source: id })
export const applicationSchema = z
	.strictObject({
		...common,
		kind: z.literal("application"),
		defaultView: id.optional(),
		preferredView: id.optional(),
		personalFor: id.optional(),
		received: z.literal(true).optional(),
		upstream: z
			.object({ origin: z.string(), id, viewId: id.optional(), embeds: embeddedRefs.optional() })
			.optional(),
		history: z.array(programSchema),
		schemas: z.array(z.object({ version, name: z.string(), definition: id, at: version })).optional(),
		task: id.optional(),
		data: id.optional(),
		bindings: references,
		disconnected: z.array(z.string()),
	}, appFormat)
	.refine((app) =>
		app.defaultView
			? !app.received && !app.personalFor && app.history.length === 0 && !app.bindings.length
			: app.history.length > 0,
	)
export const dataSchema = z
	.object({
		...common,
		kind: z.literal("data"),
		replica: replicaSchema.optional(),
		fields: fieldsSchema,
		collections: collectionsSchema.optional(),
		definitions: z.array(definitionSchema).min(1).optional(),
		convertedFrom: id.optional(),
		history: z.array(z.object({
			rows: z.array(rowSchema).max(500), removed: id.optional(), reset: z.literal(true).optional(),
		})).min(1),
		receipts: z.array(receipt),
	})
	.refine((data) => {
		const versions = data.definitions ?? []
		const current = versions.at(-1)
		if (current && (versions[0]?.from !== 1 || current.from > data.history.length ||
			JSON.stringify([current.fields, current.collections]) !== JSON.stringify([data.fields, data.collections]) ||
			new Set(versions.map((d) => d.id)).size !== versions.length ||
			versions.some((v, i) => !validStructure(v) || (i > 0 &&
				(v.from <= (versions[i - 1]?.from ?? 0) || !data.history[v.from - 1]?.reset))))) return false
		const rows = new Map<string, AppRow>()
		let index = 0
		for (const [i, change] of data.history.entries()) {
			if (versions[index + 1]?.from === i + 1) index++
			const schema = versions[index] ?? data
			if (change.reset) rows.clear()
			if (change.removed) rows.delete(change.removed)
			if (new Set(change.rows.map((r) => r.id)).size !== change.rows.length) return false
			for (const row of change.rows) {
				const fields = fieldsFor(schema, row.collection)
				if (!fields || !matches(fields, row.values)) return false
				rows.set(row.id, row)
			}
		}
		return validRows(data, [...rows.values()])
	})
const itemSchema = z.discriminatedUnion("kind", [
	taskSchema,
	resourceSchema,
	aliasSchema,
	applicationSchema,
	dataSchema,
])
export type Application = z.infer<typeof applicationSchema>
export type DataResource = z.infer<typeof dataSchema>
export type Task = z.infer<typeof taskSchema>
export type Resource = z.infer<typeof resourceSchema>
export type Item = z.infer<typeof itemSchema>
export const latest = function (resource: Resource): View {
	const view = resource.history.at(-1)
	if (!view) throw Error("Missing version")
	return view
}

export const resourceText = function (view: Exclude<View, { kind: "compare" }>) {
	switch (view.kind) {
		case "list":
			return view.rows.map((r) => (r.done ? "✓ " : "○ ") + r.label + " · " + r.group).join("\n")
		case "chart":
			return view.bars.map((bar) => bar.label + " · " + bar.value).join("\n")
		case "document":
			return view.text
	}
}

const permission = z.strictObject({ id, access: z.enum(["read", "edit", "view"]) })
export type Permission = z.infer<typeof permission>
const applicationAccess = {
	recipient: label.optional(),
	permissions: z.array(permission).max(13).optional(),
}
const guestFrame = z.object({
	resourceId: id.optional(),
	embeds: embeddedRefs.optional(),
	path: pathSchema,
	title: z.string(),
	program: programSchema,
	missing: z.array(z.string()),
	editable: z.array(z.string()),
})
export type GuestFrame = z.infer<typeof guestFrame>
const shareKind = z.enum(["resource", "application", "decision", "read", "edit", "template", "conversation"])
export type ShareKind = z.infer<typeof shareKind>
const shareSchema = z.object({
	access: accessSchema.optional(),
	...applicationAccess,
	views: z.array(z.object({ id, version })).optional(),
	id,
	item: id,
	mode: shareKind,
	expires: z.number(),
	version,
	codeHash: z.string(),
	snapshot: z.array(message.pick({ role: true, text: true })).optional(),
})
export type Share = z.infer<typeof shareSchema>
const deviceSchema = z.object({
	id,
	hash: z.string(),
	name: z.string(),
	state: z.enum(["active", "invited", "requested"]),
	expires: z.number(),
	code: z.string(),
})
const preset = z.int().min(1).max(525600)
export const invitationSchema = z.object({
	id,
	scope: z.enum(["workspace", "resource", "view", "template"]),
	target: id.optional(),
	name: label,
	access: z.enum(["view", "edit"]),
	conversations: z.boolean(),
	expires: z.int().positive().optional(),
	codeHash: z.string(),
	claimedBy: z.string().optional(),
	edits: z.array(z.strictObject({ operation: id, digest: z.string() })).optional(),
	account: id.optional(),
	revoked: z.literal(true).optional(),
})
export type Invitation = z.infer<typeof invitationSchema>
export const appPreferenceSchema = z.object({
	favorite: z.boolean().optional(),
	starredAt: z.number().optional(),
	recent: z.number().optional(),
})
export const stateSchema = z.object({
	templates: z.array(savedTemplateSchema).optional(),
	appPreferences: z.record(id, appPreferenceSchema).optional(),
	invitations: z.array(invitationSchema).optional(),
	home: viewRefSchema.optional(),
	connections: z.array(connection).optional(),
	legacyViewIds: z.record(id, id).optional(),
	endedShares: z.array(z.object({ id, codeHash: z.string(), reason: endedReason })).optional(),
	notices: z.array(z.object({ id, title: z.string(), reason: endedReason })).optional(),
	items: z.array(itemSchema),
	policy: policySchema,
	detailed: z.boolean(),
	presets: z.array(preset).max(8),
	shares: z.array(shareSchema),
	devices: z.array(deviceSchema),
})
export type State = z.infer<typeof stateSchema>

const historyThrough = z.int().nonnegative().optional()
const request = z.discriminatedUnion("via", [
	z.object({ via: z.literal("sample"), example: z.enum(["compare", "list", "chart"]) }),
	z.object({ via: z.literal("reuse") }),
	z.object({
		via: z.literal("ollama"),
		historyThrough,
		model: label.refine((model) => !isCloud(model)),
		permission: z.enum(["once", "remember", "granted"]),
	}),
	z.object({
		via: z.literal("cloud"),
		providerSession: z.uuid(),
		historyThrough,
		model: z.enum(clouds),
		permission: z.literal("once"),
	}),
])
const expected = z.object({ id, version })
const existingChat = z.strictObject({ chat: id, version })
export const actionSchema = z.discriminatedUnion("op", [
	z.strictObject({ op: z.literal("undoTemplate"), task: id, revision: z.string() }),
	z.strictObject({ op: z.literal("useTemplate"), draft: templateDraftSchema, task: id.optional(), revision: z.string() }),
	z.strictObject({ op: z.literal("saveTemplate"), draft: templateDraftSchema, task: id.optional(), revision: z.string() }),
	z.strictObject({ op: z.literal("updateTemplateDraft"), draft: templateDraftSchema, task: id, edit: id }),
	z.strictObject({ op: z.literal("removeTemplate"), id, version, stamp: savedTemplateSchema.shape.stamp, revision: z.string() }),
	z.strictObject({ op: z.literal("favorite"), id, favorite: z.boolean() }),
	z.strictObject({ op: z.literal("visit"), id }),
	z.strictObject({ op: z.literal("identify"), id, title: label, icon: icon.optional() }),
	z.strictObject({ op: z.literal("read"), id, updated: z.number() }),
	z.strictObject({ op: z.literal("setHome"), id, view: id }),
	z.strictObject({ op: z.literal("replaceDefault"), id, replacement: id, revision: z.string() }),
	z.strictObject({ op: z.literal("preferView"), id, view: id.optional() }),
	z.strictObject({
		op: z.literal("receive"),
		link: z.string().trim().max(2048),
		code: z.string().trim().max(64),
	}),
	z.strictObject({ op: z.literal("downgrade"), id }),
	z.strictObject({ op: z.literal("sync"), id }),
	z.strictObject({
		op: z.literal("resolveSync"),
		destination: id.optional(),
		id,
		operation: id,
		version: version.optional(),
		apply: z.boolean(),
	}),
	z.strictObject({ op: z.literal("dismissNotice"), id }),
	z.strictObject({
		op: z.literal("askSide"),
		providerSession: z.uuid().optional(),
		task: id,
		prompt,
		model: label,
		target: z.union([z.strictObject({ context: sideContext }), existingChat]),
	}),
	existingChat.extend({ op: z.literal("stopSide"), task: id }),
	existingChat.extend({ op: z.literal("deleteSide"), task: id }),
	z.strictObject({
		op: z.literal("build"),
		destination: z.enum(["create", "view", "revise", "import"]).optional(),
		step: id.optional(),
		designs: z.array(id).max(4).optional(),
		selectSkills: z.boolean().optional(),
		personalFor: id.optional(),
		historyThrough,
		prompt,
		model: label,
		task: id.optional(),
		app: id.optional(),
		revision: z.string(),
		references,
	}),
	z.strictObject({
		op: z.literal("review"),
		task: id,
		proposal: id,
		confirmRetire: z.boolean().optional(),
		apply: z.boolean(),
		revision: z.string().optional(),
	}),
	expected.extend({ op: z.literal("restore"), from: version, snapshot: z.boolean().optional(), revision: z.string().optional() }),
	expected.extend({ op: z.literal("unbind"), name: z.string(), target: id }),
	z.object({
		op: z.literal("run"),
		contexts: z.array(requestContext).max(6).optional(),
		templateDraft: templateDraftSchema.optional(),
		createApp: z.boolean().optional(),
		revision: z.string().optional(),
		task: id.optional(),
		source: id.optional(),
		version: version.optional(),
		prompt,
		images: imagesSchema.optional(),
		request,
	}),
	z.strictObject({ op: z.literal("decideStep"), task: id, step: id, apply: z.boolean(), revision: z.string() }),
	z.object({ op: z.literal("stop"), id }),
	z.object({ op: z.literal("forget"), id }),
	z.object({
		op: z.literal("life"),
		id,
		action: z.enum(["pin", "settle", "archive", "reopen", "snooze", "delete"]),
		until: z.number().optional(),
		revision: z.string().optional(),
	}),
	z.object({
		op: z.literal("options"),
		detailed: z.boolean().optional(),
		presets: z.array(preset).max(8).optional(),
	}),
	z.object({ op: z.literal("policy"), policy: policySchema, existing: z.boolean(), revision: z.string() }),
	expected.extend({ op: z.literal("edit"), view: viewSchema }),
	expected.extend({ op: z.literal("undo") }),
	expected.extend({ op: z.literal("choose"), choice: choiceSchema }),
	expected.extend({ op: z.literal("copy"), live: z.boolean(), title: label }),
	expected.extend({
		op: z.literal("share"),
		reviewedView: id.optional(),
		access: accessSchema.optional(),
		...applicationAccess,
		mode: shareKind,
		hours: z.int().min(1).max(720),
		selected: z.array(z.int().nonnegative()).max(100),
		revision: z.string(),
	}),
	z.object({ op: z.literal("revoke"), id }),
	z.object({ op: z.literal("invite") }),
	z.object({ op: z.literal("device"), id, approve: z.boolean() }),
])
export type Action = z.infer<typeof actionSchema>
export const modelAction = function (action: Action) {
	return action.op === "askSide" || action.op === "build" ||
		(action.op === "run" && (action.request.via === "cloud" || action.request.via === "ollama"))
}
export const submissionSchema = z.strictObject({ workspaceId: id, deviceId: id, id })
export const submissionStatusSchema = z.object({
	status: z.enum(["working", "finished", "failed", "interrupted", "not received"]),
	task: id.nullable(),
})
export const guestActionSchema = z.discriminatedUnion("op", [
	z.object({ op: z.literal("edit"), version, view: viewSchema }),
	z.object({ op: z.literal("choose"), version, choice: choiceSchema }),
])
export type GuestAction = z.infer<typeof guestActionSchema>
export const guestSchema = z.object({
	frames: z.array(guestFrame).optional(),
	mode: shareKind,
	version,
	expires: z.number(),
	title: z.string(),
	view: viewSchema.optional(),
	snapshot: shareSchema.shape.snapshot,
	choice: choiceSchema.optional(),
	stale: z.boolean(),
})
export type Guest = z.infer<typeof guestSchema>
export const workspaceSchema = stateSchema
	.omit({ connections: true, legacyViewIds: true, endedShares: true, invitations: true })
	.extend({
		canImport: z.boolean().optional(),
		companionOrigin: z.string().optional(),
		sharedIds: z.array(id).optional(),
		workspaceGuests: z.boolean().optional(),
		audience: z.array(invitationSchema.pick({ name: true, access: true, conversations: true })).optional(),
		workspaceId: id.optional(),
		workspaces: z.array(z.object({ id, name: label })).optional(),
		desktopId: id.optional(),
		index: z.array(z.object({
			design: z.strictObject({ version, shape: designShape }).optional(),
			...common, kind: z.enum(["resource", "data", "live", "application", "task"]),
			apps: z.array(id).optional(),
			unread: z.boolean().optional(),
			contentKind: z.enum(["compare", "list", "chart", "document"]).optional(),
			retention: z.object({
				pending: z.boolean(), shared: z.boolean(), running: z.boolean(), requires: z.array(id),
			}).optional(),
			hidden: z.boolean(), personalFor: id.optional(), dependencies: z.array(id), expires: z.number().optional(), received: z.boolean().optional(),
		})).optional(),
		deviceId: id.optional(),
		checkpoint: id.optional(),
		historyMissing: z.boolean().optional(),
		replicationPending: z.boolean().optional(),
		features: z.array(z.string()).optional(),
		trackedPrompts: z.boolean().optional(),
		devices: z.array(deviceSchema.omit({ hash: true })),
		shares: z.array(shareSchema.omit({ codeHash: true })),
		revision: z.string(),
		base: z.string(),
		desktop: z.boolean(),
		background: z.boolean().optional(),
		models: z.array(z.string()),
		providerModels: providerModels.optional(),
		chatgpt: modelMenu.extend({
			account: z.string().optional(),
			paused: z.boolean().optional(),
			registrations: z.array(z.object({ clientId: z.string(), label: z.string() })),
		}),
		claudeBilling: z.string().optional(),
		claudeProfile: z.boolean().optional(),
		loginLinks: z.record(z.uuid(), z.string()).optional(),
		deviceCode: z.string().optional(),
		providerSession: z.uuid(),
		sandbox: z.string(),
	})
export type Workspace = z.infer<typeof workspaceSchema>
export const resultSchema = z.object({
	open: id.optional(),
	chat: id.optional(),
	link: z.string().optional(),
	code: z.string().optional(),
})
export type Result = z.infer<typeof resultSchema>

export const resolveResource = function (items: Item[], item?: Item) {
	const target = item?.kind === "live" ? items.find((other) => other.id === item.source) : item
	return target?.kind === "resource" ? target : undefined
}
export const awaitingReview = function (task: Task) {
	return !!task.proposal || !!task.steps?.some((s) => s.status === "pending" || s.status === "review")
}
export const pending = function (items: Item[], item: Item): boolean {
	if (item.kind === "task")
		return (
			awaitingReview(item) || items.some((i) => i.kind === "resource" && i.task === item.id && pending(items, i))
		)
	const resource = resolveResource(items, item)
	return !!resource && !resource.fixed && latest(resource).kind === "compare" && !resource.choice
}
export const covers = function (
	items: Item[],
	share: Pick<Share, "item" | "mode" | "permissions">,
	id: string,
) {
	return (
		share.item === id ||
		!!share.permissions?.some((p) => p.id === id) ||
		(share.mode === "decision" &&
			items.some((i) => i.id === share.item && i.kind === "resource" && i.task === id))
	)
}
export const subjects = function (state: Pick<Workspace, "items" | "shares" | "sharedIds"> & Pick<State, "invitations">, now: number) {
	return state.items.map((item) => ({
		id: item.id,
		life: item.life,
		permanent: item.kind !== "task",
		pending:
			pending(state.items, item) ||
			(item.kind === "application" &&
				!!item.received &&
				state.items.some((i) => i.kind === "data" && i.id === item.data && !!i.replica?.pending.length)),
		shared: state.shares.some((s) => covers(state.items, s, item.id) && s.expires > now) ||
			!!state.sharedIds?.includes(item.id) ||
			!!state.invitations?.some((grant) => !grant.revoked && (!grant.expires || grant.expires > now) &&
				(grant.target === item.id || (grant.scope === "workspace" && (item.kind !== "task" || (!item.templateDraft && grant.conversations))))),
		requires:
			item.kind === "live"
				? [item.source]
				: item.kind === "task"
					? item.buildingWith ?? []
					: item.kind === "application"
						? [
								...(item.data ? [item.data] : []),
								...item.bindings.filter((b) => b.access !== "view").map((b) => b.id),
							]
						: [],
		running: item.kind === "task" && (item.status === "working" || !!item.sideChats?.some(runningTurn)),
	}))
}
export const samplePrompts = {
	compare: "Compare these two versions with a sliding divider and let me pick a favorite.",
	list: "Group my shopping list by aisle. Milk and butter are in Dairy, pears are in Produce. Add coffee too.",
	chart: "Chart my monthly budget of $950 for rent, $320 for food, $120 for transit and $200 for savings.",
}
export const sampleView = function (example: keyof typeof samplePrompts, images?: [string, string]): View {
	if (example === "compare") {
		if (!images) throw Error("Add two images.")
		return { kind: "compare", images }
	}
	if (example === "list")
		return {
			kind: "list",
			rows: [
				{ label: "Milk", group: "Dairy", done: false },
				{ label: "Butter", group: "Dairy", done: false },
				{ label: "Pears", group: "Produce", done: false },
				{ label: "Coffee", group: "", done: false },
			],
		}
	return {
		kind: "chart",
		bars: [
			{ label: "Rent", value: 950 },
			{ label: "Food", value: 320 },
			{ label: "Transit", value: 120 },
			{ label: "Savings", value: 200 },
		],
	}
}
export const template = function (view: View): View {
	switch (view.kind) {
		case "compare":
			return { kind: "compare", images: [placeholder("#195849"), placeholder("#fec576")] }
		case "list":
			return { kind: "list", rows: [] }
		case "chart":
			return sampleView("chart")
		case "document":
			return { kind: "document", text: "Write your own notes here." }
	}
}
// A tiny, public example pair. The originals are never used in a shared template.
const placeholder = function (color: string) {
	return (
		"data:image/png;base64," +
		(color === "#195849"
			? "iVBORw0KGgoAAAANSUhEUgAAAAUAAAADCAIAAADUVFKvAAAAFElEQVQI12OUjPBkQAJMDKgAnQ8AIfwAwM2ziuQAAAAASUVORK5CYII="
			: "iVBORw0KGgoAAAANSUhEUgAAAAUAAAADCAIAAADUVFKvAAAAFElEQVQI12P8d7SMAQkwMaACdD4AZ4YCP90EV5oAAAAASUVORK5CYII=")
	)
}
