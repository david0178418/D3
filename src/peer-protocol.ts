import { z } from "zod"

const id = z.uuid()
const digest = z.string().length(64)
const count = z.int().nonnegative()
export const workspaceSummary = z.object({
	id,
	name: z.string(),
	revision: digest,
	resources: count,
	conversations: count,
	records: count,
	grants: count,
	empty: z.boolean(),
})
export type WorkspaceSummary = z.infer<typeof workspaceSummary>
export const catalogSchema = z.object({
	workspaces: z.array(workspaceSummary),
	holds: z.array(z.object({ id, token: id })),
})
export const peerStatus = z.object({
	local: z.array(workspaceSummary.extend({
		conflicts: z.array(z.object({
			key: z.string(), revision: digest, choices: z.array(z.string()), recoverable: z.array(count),
		})),
	})),
	peers: z.array(z.object({
		id, name: z.string(), status: z.string(),
		workspaces: z.array(workspaceSummary),
	})),
})
export type PeerStatus = z.infer<typeof peerStatus>
export const peerAction = z.discriminatedUnion("op", [
	z.strictObject({ op: z.literal("status") }),
	z.strictObject({ op: z.literal("refresh") }),
	z.strictObject({
		op: z.literal("join"), peer: id, id, revision: digest,
		merge: z.strictObject({ id, revision: digest }).optional(),
	}),
	z.strictObject({ op: z.literal("remove"), id, revision: digest, detach: z.boolean() }),
	z.strictObject({ op: z.literal("recover"), id, key: z.string(), revision: digest, choice: count }),
	z.strictObject({ op: z.literal("resolve"), id, key: z.string(), revision: digest, choice: count }),
])
export type PeerAction = z.infer<typeof peerAction>
