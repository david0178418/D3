import { z } from "zod"

export const secureOrigin = z.url({ protocol: /^https$/ }).refine((value) => URL.canParse(value) && new URL(value).origin === value)
export const inventorySchema = z.array(z.strictObject({
	id: z.uuid(),
	invitations: z.array(z.uuid()),
	grants: z.array(z.strictObject({ invite: z.uuid(), account: z.uuid() })).optional(),
}))
export const registration = z.strictObject({
	id: z.uuid(), name: z.string().trim().min(1).max(80),
	// This random proof binds re-registration to this installation, independently of the public ID.
	proof: z.string().regex(/^[a-f0-9]{64}$/),
})
export const challenge = z.string().regex(/^[a-f0-9]{64}$/)
const device = z.strictObject({
	id: z.uuid(), name: z.string(), desktop: z.boolean(), approved: z.boolean(), online: z.boolean(),
})
export const accountSchema = z.object({
	account: z.uuid(), device: z.uuid(), approved: z.boolean(), review: z.boolean(), devices: z.array(device),
})
export const sessionSchema = z.object({
	account: z.uuid(), device: z.uuid(), credential: z.string().startsWith("d3s."),
	key: z.string().startsWith("d3g."), expires: z.number(),
})
export type ManagedSession = z.infer<typeof sessionSchema>
export const peersSchema = z.array(z.object({
	id: z.uuid(), name: z.string(), endpoint: secureOrigin, direct: secureOrigin.optional(),
	workspaces: z.array(z.uuid()), key: z.string().startsWith("d3m."),
}))
export type ManagedPeer = z.infer<typeof peersSchema>[number]
export const managedIdentity = z.object({ account: z.uuid(), device: z.uuid(), desktop: z.boolean() })
export const leaseSchema = z.union([
	z.object({ status: z.enum(["waiting", "approval", "provisioning"]) }),
	z.object({ status: z.literal("allocated"), id: z.uuid(), endpoint: secureOrigin, token: z.string().optional() }),
])
export const managedCommand = z.discriminatedUnion("op", [
	z.strictObject({ op: z.literal("status") }),
	z.strictObject({ op: z.literal("start") }),
	z.strictObject({ op: z.literal("cancel") }),
	z.strictObject({ op: z.literal("enable"), enabled: z.boolean() }),
	z.strictObject({ op: z.literal("policy"), review: z.boolean() }),
	z.strictObject({ op: z.literal("decide"), device: z.uuid(), approve: z.boolean() }),
	z.strictObject({ op: z.literal("unregister") }),
	z.strictObject({ op: z.literal("signout") }),
])
export const settingsSchema = z.object({
	configured: z.boolean(), enabled: z.boolean(), status: z.string(),
	link: z.string().optional(), user: accountSchema.optional(), identity: z.string().optional(),
})
export class ManagedFailure extends Error {
	constructor(message: string, readonly status: number) { super(message) }
}

export const coordinate = async function (origin: string, command: unknown, token?: string, signal?: AbortSignal) {
	const response = await fetch(origin + "/coord", {
		method: "POST", credentials: "omit", redirect: "error", cache: "no-store",
		headers: { "Content-Type": "application/json", ...(token && { Authorization: "Bearer " + token }) },
		body: JSON.stringify(command),
		signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(20000)]) : AbortSignal.timeout(20000),
	})
	const body: unknown = await response.json()
	if (!response.ok) {
		const failure = z.object({ error: z.string() }).safeParse(body)
		throw new ManagedFailure(failure.success ? failure.data.error : "D3 remote access unavailable.", response.status)
	}
	return body
}
