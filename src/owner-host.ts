import { Denied } from "./bindings"
import { usedApp } from "./app-preferences"
import { ownerSource, replay } from "./delivery"
import { ownerWriteSchema, ownerActionSchema, projectOwnerAction } from "./owner-protocol"
import { validateProgram } from "./program-validation"
import { writeSource } from "./records"
import type { State } from "./shared"
import { digest, type OwnerCommit, type storage } from "./storage"

export class MissingHistory extends Denied {}

export const saveOwnerChange = function (
	path: "/owner-write" | "/owner-action",
	body: unknown,
	store: ReturnType<typeof storage>,
	deviceId: string,
	state: State,
	now: number,
	commit: <T>(fn: (draft: State) => T, owner?: Pick<OwnerCommit, "operation" | "digest">) => T,
) {
	const request = path === "/owner-write" ? ownerWriteSchema.parse(body) : ownerActionSchema.parse(body)
	const { workspaceId, deviceId: device, checkpoint, operation, ...intent } = request
	if (workspaceId !== store.workspaceId || device !== deviceId)
		throw new Denied("This change belongs to another workspace or device.")
	if (!store.recognizes(checkpoint))
		throw new MissingHistory("The desktop no longer has this workspace history. Review before restoring changes.")
	// Re-pairing changes credentials but must not invalidate an existing receipt.
	// Re-authorize before returning any record metadata, even for a retry.
	if ("mutation" in request) ownerSource(state.items, request, now)
	const fingerprint = digest(JSON.stringify([path, checkpoint, intent]))
	const prior = store.receipt(operation)
	if (prior) {
		if (prior.digest !== fingerprint)
			throw new Denied("This operation ID already confirmed a different change.")
		const result: unknown = JSON.parse(prior.result)
		return result
	}
	return commit(
		(draft) => {
			if ("action" in request) {
				if (request.action.op === "useTemplate") {
					const { design } = request.action.draft
					for (const { program } of [design, ...design.views]) validateProgram(program)
				}
				return projectOwnerAction(draft, request, now)
			}
			const source = ownerSource(draft.items, request, now)
			const { mutation, bases } = replay(source, request)
			const assigned =
				mutation.op !== "insert"
					? source.replica?.aliases?.find((alias) => alias.local === mutation.id)?.assigned
					: undefined
			const target = mutation.op !== "insert" && assigned ? { ...mutation, id: assigned } : mutation
			const row = writeSource(
				source,
				operation,
				target,
				now,
				request.path,
				bases,
				"workspace",
			)
			const upstream = !!source.replica?.pending.some((p) => p.operation === operation)
			usedApp(draft, request.path.at(-1)?.id ?? request.source, now)
			return { row, upstream }
		},
		{ operation, digest: fingerprint },
	)
}
