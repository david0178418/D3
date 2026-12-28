import { z } from "zod"
import { Denied } from "./bindings"
import type { Job } from "./domain"
import { checksum, project } from "./peer-state"
import { aiCatalog, aiTarget } from "./remote-ai-protocol"
import { selectionSchema } from "./record-selection"
import {
	actionSchema, runningTurn, submissionSchema, type Action, type State, type Workspace,
} from "./shared"

type Local = Pick<Workspace, "models" | "visionModels" | "providerModels" | "providerSession" | "sandbox" | "chatgpt" | "claudeBilling" | "revision"> & {
	state: State
}
type Options = {
	workspaceId: string
	desktopId: string
	current: () => Local
	peers: () => Promise<{ id: string; name: string }[]>
	peerRequest: (peerId: string, path: string, body: unknown, workspaceId?: string, signal?: AbortSignal) => Promise<unknown>
	sync: () => Promise<unknown>
	json: (data: unknown, status?: number) => Response
	api: (path: string, body: unknown, key: string, local: boolean, signal: AbortSignal,
		submission: undefined, views: boolean, principal: { device: string; desktop: boolean }) => Promise<Response>
}

const model = submissionSchema.extend({
	target: aiTarget,
	revision: z.string(),
	path: z.enum(["/action", "/discover", "/record-prompt"]),
	body: z.unknown(),
})
const queryHeader = z.looseObject({ model: z.string(), revision: z.string() })
const rejection = z.object({ denied: z.string() })
const status = submissionSchema.extend({ desktopId: z.uuid() })
const apply = z.strictObject({ desktopId: z.uuid(), selection: selectionSchema })
const stop = z.strictObject({
	op: z.literal("stop"), desktopId: z.uuid(), action: actionSchema, through: z.int().nonnegative(),
})
const command = z.discriminatedUnion("op", [
	z.strictObject({ op: z.literal("list"), desktopId: z.uuid() }),
	z.strictObject({ op: z.literal("submit"), request: model, content: z.string() }),
	status.extend({ op: z.literal("status") }),
	apply.extend({ op: z.literal("apply") }),
	stop,
])
type Command = z.infer<typeof command>
type Stop = Extract<Action, { op: "stop" | "stopSide" }>

const changed = "The workspace changed. Finish syncing both desktops and review the request again."
const unavailable = "The selected provider changed or disconnected. Review the host and model again."
const unreachable = "This desktop can’t reach the selected host directly. D3 won’t try another host."

// Revisions are local to a replica. Compare the actual workspace, excluding
// per-desktop settings and remembered Ollama approvals, before rebasing one
// reviewed request onto the executor's revision.
const contentOf = function (state: State) {
	return checksum(Object.fromEntries(project(state)))
}

const approvedBody = function (request: z.infer<typeof model>, local: Local, remote: boolean) {
	const { target, body, path } = request
	if (!local.models.includes(target.model) || target.providerSession !== local.providerSession)
		throw new Denied(unavailable)
	if (path === "/action") {
		const action = actionSchema.parse(body)
		if (action.op === "run") {
			const choice = action.request
			if ((choice.via !== "cloud" && choice.via !== "ollama") || choice.model !== target.model ||
				(remote && choice.permission !== "once")) throw new Denied(unavailable)
			if (action.revision && action.revision !== request.revision) throw new Denied(changed)
			return action.revision ? { ...action, revision: local.revision } : action
		}
		if ((action.op !== "askSide" && action.op !== "build") || action.model !== target.model)
			throw new Denied(unavailable)
		if (action.op === "askSide") return action
		if (action.revision !== request.revision) throw new Denied(changed)
		return { ...action, revision: local.revision }
	}
	const query = queryHeader.parse(body)
	if (query.model !== target.model) throw new Denied(unavailable)
	if (query.revision !== request.revision) throw new Denied(changed)
	return { ...query, revision: local.revision }
}

export const markExecution = function (draft: State, job: Job, action: Action, desktopId: string) {
	const id = "parent" in job ? job.parent : job.id
	const task = draft.items.find((item) => item.id === id)
	if (task?.kind !== "task") throw new Denied(changed)
	if ("parent" in job) {
		const turn = task.sideChats?.find((chat) => chat.id === job.id)?.turns[job.version - 1]
		if (!turn) throw new Denied(changed)
		turn.executionHost = desktopId
		return
	}
	if (action.op === "run" && action.request.via === "ollama") {
		if (action.request.permission === "granted" && task.grantHost !== desktopId)
			throw new Denied("Review the request on this desktop first.")
		if (action.request.permission === "remember") task.grantHost = desktopId
	}
	task.executionHost = desktopId
}

const execution = function (state: State, action: Stop) {
	const id = action.op === "stop" ? action.id : action.task
	const task = state.items.find((item) => item.id === id)
	if (task?.kind !== "task") throw new Denied(changed)
	if (action.op === "stop") return { host: task.executionHost, through: task.messages.length }
	const chat = task.sideChats?.find((chat) => chat.id === action.chat)
	if (!chat || chat.turns.length !== action.version) throw new Denied(changed)
	return { host: runningTurn(chat)?.executionHost, through: chat.turns.length }
}

export const remoteAI = function ({ workspaceId, desktopId, current, peers, peerRequest, api, json, sync }: Options) {
	const send = function (id: string, request: Command, signal: AbortSignal) {
		return peerRequest(id, "/peer/ai", request, workspaceId, signal)
	}
	const hosts = async function (signal: AbortSignal) {
		return Promise.all((await peers()).map(async ({ id, name }) => {
			try {
				const deadline = AbortSignal.any([signal, AbortSignal.timeout(5000)])
				const catalog = aiCatalog.parse(await send(id, { op: "list", desktopId: id }, deadline))
				if (catalog.desktopId === id) return { id, name, catalog }
			} catch {
				// An offline peer must not hide other usable providers.
			}
			return { id, name }
		}))
	}
	const execute = function (cmd: Command, device: string, signal: AbortSignal, remote: boolean) {
		signal.throwIfAborted()
		const local = current()
		const call = function (path: string, body: unknown) {
			return api(path, body, "", false, signal, undefined, false, { device, desktop: false })
		}
		if (cmd.op === "submit") {
			const { request } = cmd
			if (request.workspaceId !== workspaceId || request.target.desktopId !== desktopId)
				throw new Denied(unreachable)
			if (remote && cmd.content !== contentOf(local.state)) throw new Denied(changed)
			const body = approvedBody(request, local, remote)
			return call("/model", { workspaceId, deviceId: device, id: request.id, path: request.path, body })
		}
		if (cmd.desktopId !== desktopId) throw new Denied(unreachable)
		switch (cmd.op) {
			case "list":
				return json(aiCatalog.parse({ ...local, desktopId }))
			case "status":
				if (cmd.workspaceId !== workspaceId) throw new Denied(changed)
				return call("/model-status", { workspaceId, deviceId: device, id: cmd.id })
			case "apply":
				return call("/record-apply", cmd.selection)
			case "stop": {
				const { action, through } = cmd
				if (action.op !== "stop" && action.op !== "stopSide") throw new Denied(changed)
				const job = execution(local.state, action)
				if (job.host !== desktopId || job.through !== through) throw new Denied(changed)
				return call("/action", action)
			}
		}
	}

	// Peer input terminates here. Only a verified owner session can select a
	// destination, and the peer API has no forwarding or credential operations.
	const peer = async function (peerId: string, body: unknown, signal: AbortSignal) {
		if (!(await peers()).some(({ id }) => id === peerId)) throw new Denied(unreachable)
		try {
			const cmd = command.parse(body)
			// The owner endpoint verified the originating device. Retain it in
			// the executor’s ledger so status survives a browser route change.
			const origin = cmd.op === "submit" ? cmd.request.deviceId : cmd.op === "status" ? cmd.deviceId : peerId
			return await execute(cmd, origin, signal, true)
		} catch (error) {
			// Preserve explicit rejections across a transport that throws on
			// non-2xx. A broken connection instead leaves a status-only marker.
			if (error instanceof Denied) return json({ denied: error.message })
			if (error instanceof z.ZodError) return json({ denied: "Review the model request again." })
			throw error
		}
	}
	const forward = async function (id: string, cmd: Command, signal: AbortSignal) {
		if (!(await peers()).some((peer) => peer.id === id)) throw new Denied(unreachable)
		if (cmd.op === "submit" && current().revision !== cmd.request.revision) throw new Denied(changed)
		signal.throwIfAborted()
		let result: unknown
		try {
			result = await send(id, cmd, signal)
		} catch {
			return json({ error: "Connection to the selected host was lost. Check its status before retrying." }, 503)
		}
		const rejected = rejection.safeParse(result)
		if (rejected.success) throw new Denied(rejected.data.denied)
		if (cmd.op === "stop" || cmd.op === "apply" || (cmd.op === "submit" && cmd.request.path === "/action")) {
			// The executor already accepted this operation. A missed sync must
			// never suggest resubmitting the prompt or saving a second time.
			await sync().catch(() => {})
		}
		return json(result)
	}
	const owner = async function (path: string, body: unknown, device: string, signal: AbortSignal) {
		if (path === "/ai/hosts") return json(await hosts(signal))
		if (path === "/ai/apply") {
			const request = apply.parse(body)
			const cmd = { op: "apply", ...request } as const
			return request.desktopId === desktopId
				? execute(cmd, device, signal, false)
				: forward(request.desktopId, cmd, signal)
		}
		if (path === "/ai/status") {
			const request = status.parse(body)
			if (request.deviceId !== device || request.workspaceId !== workspaceId) throw new Denied(changed)
			const cmd = { op: "status", ...request } as const
			return request.desktopId === desktopId
				? execute(cmd, device, signal, false)
				: forward(request.desktopId, cmd, signal)
		}
		if (path !== "/ai/model") throw new Denied("Unknown provider command.")
		const request = model.parse(body)
		const local = current()
		if (request.deviceId !== device || request.workspaceId !== workspaceId || request.revision !== local.revision)
			throw new Denied(changed)
		const host = request.target.desktopId
		if (host === desktopId) return execute({ op: "submit", request, content: "" }, device, signal, false)
		return forward(host, { op: "submit", request, content: contentOf(local.state) }, signal)
	}
	return {
		owner, peer,
		async stop(action: Stop, signal: AbortSignal) {
			const { host, through } = execution(current().state, action)
			if (host && host !== desktopId)
				return forward(host, { op: "stop", desktopId: host, action, through }, signal)
		},
	}
}
