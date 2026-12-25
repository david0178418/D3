import { canEdit, Denied, sourceFields } from "./bindings"
import { resolvePath } from "./grants"
import { type OwnerWrite, ownerWriteSchema, ownerActionSchema, projectOwnerAction } from "./owner-protocol"
import { writeSource } from "./records"
import type { State } from "./shared"
import { digest, type OwnerCommit, type storage } from "./storage"

export class MissingHistory extends Denied {}

const writable = function (items: State["items"], request: OwnerWrite, now: number) {
	const { path, source, mutation, fields } = request
	const item = items.find((i) => i.id === source)
	if ((item?.kind !== "resource" && item?.kind !== "data") || !canEdit(item))
		throw new Denied("The resource is missing or no longer editable.")
	if (path) {
		const binding = resolvePath(items, path).find((b) => b.name === mutation.name)
		if (!binding?.writable || binding.source !== item)
			throw new Denied("The view's access or binding changed. Reopen it.")
	} else if (item.kind !== "resource" || mutation.name !== "self") {
		throw new Denied("Open this record through its application.")
	}
	if (item.kind === "data" && item.replica && item.replica.expires <= now)
		throw new Denied("This resource invitation has expired.")
	if (JSON.stringify(sourceFields(item)) !== JSON.stringify(fields))
		throw new Denied("The field definitions changed. Review the latest records.")
	return item
}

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
	if ("mutation" in request) writable(state.items, request, now)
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
			if ("action" in request) return projectOwnerAction(draft, request, now)
			const source = writable(draft.items, request, now)
			const mutation = request.mutation
			const assigned =
				mutation.op !== "insert" && source.kind === "data"
					? source.replica?.aliases?.find((alias) => alias.local === mutation.id)?.assigned
					: undefined
			const target = mutation.op !== "insert" && assigned ? { ...mutation, id: assigned } : mutation
			const row = writeSource(
				source,
				operation,
				target,
				now,
				request.path ?? source.id,
				request.bases,
				"workspace",
			)
			const upstream =
				source.kind === "data" && !!source.replica?.pending.some((p) => p.operation === operation)
			return { row, upstream }
		},
		{ operation, digest: fingerprint },
	)
}
