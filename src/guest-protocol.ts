import { z } from "zod"
import { fieldsSchema, mutationSchema, programSchema, rowSchema } from "./applications"
import { destinations, embeddedRefs, fieldBases } from "./resource-protocol"
import { imageSchema, imagesSchema, invitationSchema, viewSchema } from "./shared"
import { savedTemplateSchema } from "./templates"

const id = z.uuid()
const title = z.string().trim().min(1).max(200)
const key = z.string().regex(/^(view|records|chat|template):[0-9a-f-]{36}$/i)
const version = z.int().positive()
export const invitationRequest = z.discriminatedUnion("op", [
	z.strictObject({ op: z.literal("list") }),
	z.strictObject({ op: z.enum(["revoke", "downgrade"]), id }),
	invitationSchema.pick({ scope: true, target: true, name: true, access: true, expires: true, conversations: true })
		.extend({ op: z.literal("issue"), revision: z.string().optional() }).strict(),
])
export const invitationList = z.object({
	revision: z.string().optional(),
	targets: z.array(z.object({ scope: z.enum(["resource", "view", "template"]), title: z.string(), id })),
	active: z.array(invitationSchema.omit({ codeHash: true, account: true, claimedBy: true, edits: true, revoked: true })
		.extend({ accepted: z.boolean(), title: z.string() })),
	issued: z.object({ id, code: z.string() }).optional(),
})
export type InvitationList = z.infer<typeof invitationList>
export type InvitationRequest = z.infer<typeof invitationRequest>

const guestWrite = z.strictObject({
	key, version, source: id, operation: id, mutation: mutationSchema,
	definition: id.optional(), destination: id.optional(),
	bases: fieldBases.optional(),
}).refine(({ bases, mutation }) => !bases?.length || (mutation.op === "update" &&
	new Set(bases.map((b) => b.field)).size === bases.length &&
	bases.every((b) => Object.hasOwn(mutation.values, b.field))))
export type GuestWrite = z.infer<typeof guestWrite>
// The workspace editor has a finite operation set. No owner action or
// provider request is accepted through this protocol.
const guestEdit = z.discriminatedUnion("op", [
	savedTemplateSchema.safeExtend({ op: z.literal("editTemplate") }),
	z.strictObject({ op: z.literal("useTemplate"), id, version, stamp: savedTemplateSchema.shape.stamp }),
	z.strictObject({ op: z.literal("create"), title, view: viewSchema }),
	z.strictObject({ op: z.literal("rename"), id, title }),
	z.strictObject({ op: z.literal("newView"), id, title, program: programSchema }),
	z.strictObject({ op: z.literal("changeView"), id, version, program: programSchema }),
])
export type GuestEdit = z.infer<typeof guestEdit>
const editDelivery = z.strictObject({ operation: id, action: guestEdit })
export type EditDelivery = z.infer<typeof editDelivery>
export const visitRequest = z.strictObject({
	device: id,
	invite: id,
	knownAccess: z.array(id).optional(),
	checkpoint: id.optional(),
	code: z.string().trim().min(1).max(64).optional(),
	reads: z.array(z.strictObject({ key, known: z.string().max(64).optional() })).max(64).optional(),
	write: guestWrite.optional(),
	edit: editDelivery.optional(),
})
const access = z.object({ readUntil: z.number(), editUntil: z.number() })
export type GuestAccess = z.infer<typeof access>
const entry = access.extend({
	key,
	id,
	kind: z.enum(["view", "records", "chat", "template"]),
	title: z.string(),
	resource: id,
	version,
	generated: z.boolean().optional(),
	bindings: z.string().optional(),
	aliases: embeddedRefs.optional(),
})
export type GuestEntry = z.infer<typeof entry>
const input = z.object({
	name: z.string(), source: id, writable: z.boolean(), fields: fieldsSchema,
	definition: id.optional(),
	builtin: z.enum(["document", "chart", "list"]).optional(),
	rows: z.array(z.union([rowSchema, rowSchema.extend({ values: z.strictObject({ image: imageSchema }) })])).max(500),
})
const content = z.object({
	template: savedTemplateSchema.optional(),
	key, tag: z.string(), inputs: z.array(input),
	program: programSchema.optional(),
	messages: z.array(z.object({ role: z.string(), text: z.string(), images: imagesSchema.optional() })).optional(),
})
export type GuestContent = z.infer<typeof content>
export const visitResult = z.object({
	checkpoint: id.optional(),
	access: z.array(id),
	associated: z.boolean(),
	account: id.optional(),
	workspace: access,
	catalog: z.array(entry),
	contents: z.array(content),
	selected: key.optional(),
	receipt: z.object({
		operation: id, assigned: id.optional(), version: version.optional(), changed: z.boolean().optional(),
	}).optional(),
	placement: z.object({ operation: id, destinations }).optional(),
})
export type Visit = z.infer<typeof visitResult>
