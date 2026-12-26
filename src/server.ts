import { canImport, initializeHome } from "./starter"
import { restoreOwner, restoreSchema } from "./recovery"
import { serveResource } from "./resource-host"
import { recordPrompt, applyRecordPrompt } from "./record-prompt"
import { synchronize } from "./synchronization"
import { loginLink, openLogin } from "./browser-login"
import { ChatGPTAuthError, onInvalidated } from "./chatgpt-auth"
import { chatgptStatus, clearModels, connectChatGPT, onPlanLimit, refreshModels, selectModel } from "./chatgpt"
import { ChatGPTError } from "./chatgpt-responses"
import { clouds, isCloud, type Cloud } from "./providers"
import { claudeStatus, refreshClaude } from "./claude"
import { install } from "./provider-install"
import { available, login, logout } from "./provider-runtime"
import { randomInt } from "node:crypto"
import { join, dirname } from "node:path"
import { homedir } from "node:os"
import { z } from "zod"
import { isolationHeaders } from "./isolation"
import { changes, notifySubscribers } from "./subscriptions"
import { appRequestSchema } from "./applications"
import { readInputs, RecordConflict, writeRecord } from "./records"
import { catalog } from "./bindings"
import { discover, generateApp } from "./generation"
import { finishBuild } from "./app-domain"
import { answerSide, generate, localModels } from "./agent"
import { finishSide } from "./side-chat"
import { sandboxStatus } from "./sandbox"
import { MissingHistory, saveOwnerChange } from "./owner-host"
import { indexMissingViews } from "./view-edits"
import { digest, storage, type OwnerCommit } from "./storage"
import {
	modelAction,
	submissionSchema,
	actionSchema,
	guestActionSchema,
	runningTurn,
	type State,
	type Task,
	type Workspace,
} from "./shared"
import { guestGrant, change, Denied, finish, maintain, respond, secret, sharedView, type Job } from "./domain"

if (process.platform !== "win32") process.umask(0o077)
const env = process.env
const port = z.coerce
	.number()
	.int()
	.min(1024)
	.max(65535)
	.parse(env.D3_PORT ?? 4783)
const local = "http://127.0.0.1:" + port
const base = env.D3_ORIGIN ?? local
if (base !== local && (!base.startsWith("https://") || new URL(base).origin !== base))
	throw Error("D3_ORIGIN must be an HTTPS origin without a trailing slash.")
const electron = process.argv.includes("--electron")
const compiled = Bun.isStandaloneExecutable
const assets = compiled ? join(dirname(process.execPath), "public") : join(import.meta.dir, "../dist/public")
const store = storage(env.D3_HOME ?? join(homedir(), ".local/share/d3"))
const desktopKey = secret()
const jobs = new Map<string, AbortController>()
let revision = crypto.randomUUID()
let state = store.state
const commit = function <T>(fn: (draft: State) => T, owner?: Pick<OwnerCommit, "operation" | "digest">) {
	const copy = structuredClone(state)
	const result = fn(copy)
	maintain(copy, Date.now())
	indexMissingViews(copy)
	store.save(copy, owner && { ...owner, result: JSON.stringify(result) })
	state = copy
	// Revocation may interrupt a view request while keeping its conversation.
	// Stop the old job before the same task accepts another request.
	for (const item of state.items) {
		if (item.kind === "task" && item.status === "interrupted") jobs.get(item.id)?.abort()
	}
	revision = crypto.randomUUID()
	notifySubscribers()
	return result
}
commit((draft) => {
	initializeHome(draft, Date.now())
	const error = "The desktop stopped during this action. Send another request to try again."
	for (const item of draft.items) {
		if (item.kind !== "task") continue
		if (item.status === "working") {
			item.status = "interrupted"
			item.activity.push(error)
		}
		for (const chat of item.sideChats ?? []) {
			const turn = runningTurn(chat)
			if (turn) turn.result = { error }
		}
	}
})
const shutdown = new AbortController()
const sync = synchronize(() => state, commit, shutdown.signal)
let providerSession = crypto.randomUUID()
const connecting = new Set<Cloud>()
const loginLinks = new Map<string, string>()
let deviceCode: string | undefined
const providerChanged = function () {
	providerSession = crypto.randomUUID()
	revision = crypto.randomUUID()
}
onInvalidated(() => {
	clearModels()
	providerChanged()
})
onPlanLimit(providerChanged)
const otherProviders = z.enum(clouds).exclude(["ChatGPT"])
const providerAction = z.union([
	z.strictObject({
		provider: z.literal("ChatGPT"), action: z.literal("login"), method: z.literal("browser"),
		clientId: z.string().min(1).max(512).optional(), attempt: z.uuid().optional(),
	}),
	z.strictObject({ provider: z.literal("ChatGPT"), action: z.literal("refresh") }),
	z.strictObject({ provider: z.literal("ChatGPT"), action: z.literal("select"), model: z.string().min(1).max(200) }),
	z.strictObject({ provider: z.enum(clouds), action: z.literal("logout") }),
	z.strictObject({
		provider: otherProviders,
		action: z.literal("login"),
		method: z.literal("browser").default("browser"), attempt: z.uuid().optional(),
	}),
	z.strictObject({ provider: z.literal("Claude"), action: z.literal("login"), method: z.literal("console"), attempt: z.uuid().optional() }),
	z.strictObject({ provider: z.literal("Codex"), action: z.literal("login"), method: z.literal("device") }),
	z.strictObject({
		provider: otherProviders,
		action: z.literal("login"),
		method: z.literal("key"),
		apiKey: z.string().trim().min(1).max(4096).regex(/^\S+$/),
	}),
])
let models = await localModels()
const updateClaude = async function () {
	if (!connecting.has("Claude") && await refreshClaude(shutdown.signal)) providerChanged()
}
void updateClaude()
const claudeTimer = setInterval(updateClaude, 300_000)
const sandbox = await sandboxStatus()
const maintenance = setInterval(async () => {
	const now = Date.now()
	try {
		if (
			state.shares.some((s) => s.expires <= now) ||
			state.devices.some((d) => d.state !== "active" && d.expires <= now) ||
			state.items.some(
				(i) =>
					(i.life.deleteAt !== undefined && i.life.deleteAt <= now) ||
					(i.kind === "data" && i.replica && i.replica.expires <= now),
			)
		)
			commit(() => {})
		const list = await localModels()
		if (list.join() !== models.join()) {
			models = list
			revision = crypto.randomUUID()
		}
	} catch {
		console.warn("Could not refresh the workspace. Check free space and permissions.")
	}
}, 15000)

const launch = async function (job: Job) {
	const ctl = new AbortController()
	jobs.set(job.id, ctl)
	const update = function (fn: (task: Task, draft: State) => void) {
		if (ctl.signal.aborted || jobs.get(job.id) !== ctl) return
		commit((draft) => {
			const t = draft.items.find((i) => i.id === job.id)
			if (t?.kind === "task" && t.status === "working") fn(t, draft)
		})
	}
	try {
		if ("parent" in job) {
			const result = await answerSide(job, ctl.signal)
			if (!ctl.signal.aborted) commit((draft) => finishSide(draft, job, result))
			return
		}
		const activity = function (event: string) {
			update((t) => t.activity.push(event))
		}
		if ("references" in job) {
			const approved = providerSession
			const output = await generateApp({
				...job,
				signal: ctl.signal,
				activity,
				checkApproval() {
					if (isCloud(job.model) && approved !== providerSession)
						throw new Denied("Provider sign-in or model changed. Review the request again.")
				},
			})
			update((t, draft) => finishBuild(draft, t, job, output, Date.now()))
		} else {
			const output = await generate({ ...job, signal: ctl.signal, activity })
			update((t, draft) => finish(draft, t, output, Date.now(), job.temporary))
		}
	} catch (err) {
		const error = err instanceof Error ? err.message : "The request failed."
		if ("parent" in job) {
			if (!ctl.signal.aborted) commit((draft) => finishSide(draft, job, { error }))
			return
		}
		update((t) => {
			t.status = "failed"
			t.activity.push(error)
		})
	} finally {
		if (jobs.get(job.id) === ctl) jobs.delete(job.id)
	}
}

const csp =
	"default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; form-action 'none'; base-uri 'none'; "
const headers = function (frame = false) {
	return {
		"Cache-Control": "no-store",
		"Referrer-Policy": "no-referrer",
		"X-Content-Type-Options": "nosniff",
		"Cross-Origin-Opener-Policy": "same-origin",
		"Content-Security-Policy":
			csp +
			(frame
				? "sandbox allow-scripts; frame-ancestors 'self'"
				: "worker-src 'self'; manifest-src 'self'; frame-src 'self'; connect-src 'self'; frame-ancestors 'none'"),
	}
}
const json = function (data: unknown, status = 200) {
	return Response.json(data, { status, headers: headers() })
}
const guestInput = z.object({
	revision: z.string().max(100).optional(),
	id: z.uuid(),
	code: z.string().max(64),
	action: guestActionSchema.optional(),
})
const pairing = z.object({ invitation: z.string().max(100), name: z.string().trim().min(1).max(60) })
const search = z.strictObject({
	model: z.string().min(1).max(200),
	prompt: z.string().trim().min(1).max(8000),
	revision: z.string(),
	ids: z.array(z.uuid()).min(1).max(50),
	suggestOwner: z.boolean().optional(),
})
const tracked = submissionSchema.extend({
	path: z.enum(["/action", "/record-prompt", "/discover"]),
	body: z.unknown(),
})
const modelRequest = z.union([tracked, submissionSchema])
type Submission = ReturnType<typeof store.submissions.begin>
const api = async function (
	path: string,
	body: unknown,
	key: string,
	isLocal: boolean,
	signal: AbortSignal,
	submission?: Submission,
	includeViews = false,
): Promise<Response> {
	const now = Date.now()
	if (path === "/guest/resource") return json(serveResource(state, body, now, commit, includeViews))
	if (path === "/guest/application" || path === "/guest/changes") {
		const { id, code } = guestInput.parse(body)
		const grant = function (s: State) {
			return guestGrant(s, id, code, Date.now())
		}
		if (path === "/guest/changes") {
			const { watches } = z.object({ watches: z.unknown() }).parse(body)
			return json(
				await changes(watches, signal, () => {
					const share = grant(state)
					return { expires: share.expires, read: (path) => readInputs(state.items, path, share) }
				}),
			)
		}
		grant(state)
		const request = appRequestSchema.extend({ id: z.uuid(), code: z.string() }).parse(body)
		if (request.write) commit((draft) => writeRecord(draft.items, request, now, grant(draft)))
		return json(readInputs(state.items, request.path, grant(state)))
	}
	if (path === "/guest") {
		const { id, code, action, revision: seen } = guestInput.parse(body)
		const find = function (s: State) {
			const grant = s.shares.find((g) => g.id === id && g.expires > now && digest(code) === g.codeHash)
			if (!grant) throw new Denied("Wrong code, expired link or access revoked.")
			return grant
		}
		find(state)
		if (action) commit((draft) => respond(draft, find(draft), action, now))
		const view = sharedView(state, find(state))
		const version = digest(JSON.stringify([id, view.version, view.stale, view.choice, view.frames]))
		if (!action && seen === version) return new Response(null, { status: 204, headers: headers() })
		const result = json(view)
		result.headers.set("x-d3-revision", version)
		return result
	}
	if (path === "/pair") {
		const { invitation, name } = pairing.parse(body)
		if (!state.devices.some((d) => d.state === "invited" && d.hash === digest(invitation) && d.expires > now))
			throw new Denied("This invitation has expired or already been used.")
		const token = secret()
		const code = String(randomInt(100000, 1000000))
		commit((draft) => {
			const d = draft.devices.find(
				(d) => d.state === "invited" && d.hash === digest(invitation) && d.expires > now,
			)
			if (!d) throw new Denied("This invitation has expired or already been used.")
			Object.assign(d, { name, state: "requested", hash: digest(token), code })
		})
		return json({ token, code })
	}
	if (path === "/cancel-pair") {
		if (state.devices.some((d) => d.hash === digest(key))) {
			commit((draft) => {
				draft.devices = draft.devices.filter((d) => d.hash !== digest(key))
			})
		}
		return json({})
	}
	const desktop = isLocal && key === desktopKey
	const device = state.devices.find((d) => d.state === "active" && d.hash === digest(key))
	if (!desktop && !device)
		return json({ error: "Open D3 or pair this browser from Settings on the desktop." }, 401)
	const deviceId = desktop ? store.workspaceId : device?.id
	if (!deviceId) throw new Denied("Pair this browser again.")
	if (path === "/restore-owner") {
		if (!desktop) throw new Denied("Review recovery on the desktop.")
		const request = restoreSchema.parse(body)
		if (request.workspaceId !== store.workspaceId && !canImport(state))
			throw new Denied("Use the original workspace or a new empty desktop.")
		const operation = "restore/" + request.workspaceId + "/" + request.checkpoint
		if (store.receipt(operation)) throw new Denied("This snapshot was already recovered.")
		if (request.revision !== revision) throw new Denied("Workspace changed. Review the file again.")
		return json(
			commit(
				(draft) => {
					const result = restoreOwner(draft, request)
					initializeHome(draft, now)
					return result
				},
				{ operation, digest: digest(JSON.stringify(request)) },
			),
		)
	}
	if (path === "/model" || path === "/model-status") {
		const request = modelRequest.parse(body)
		if (request.workspaceId !== store.workspaceId || request.deviceId !== deviceId)
			throw new Denied("Workspace or device changed. Review the request again.")
		if (path === "/model-status") return json(store.submissions.check(request.id, deviceId))
		if (!("path" in request)) throw new Denied("Missing model request.")
		if (request.path === "/action" && !modelAction(actionSchema.parse(request.body)))
			throw new Denied("Choose a model request.")
		const ticket = store.submissions.begin(request.id, deviceId)
		try {
			const response = await api(request.path, request.body, key, isLocal, signal, ticket)
			if (request.path !== "/action") ticket.finish("finished")
			return response
		} catch (error) {
			ticket.finish("failed")
			throw error
		}
	}
	if (path === "/owner-write" || path === "/owner-action")
		return json(saveOwnerChange(path, body, store, deviceId, state, now, commit))
	if (path === "/record-prompt") return json(await recordPrompt(body, {
		revision, providerSession, commit, signal: AbortSignal.any([signal, shutdown.signal]),
		current: () => {
			if (!desktop && !state.devices.some(d => d.state === "active" && d.hash === digest(key)))
				throw new Denied("Device access revoked.")
			return state
		},
	}))
	if (path === "/record-apply") return json(commit(draft => applyRecordPrompt(draft, body, now)))
	if (path === "/provider") {
		if (!desktop) throw new Denied("Manage provider sign-ins on the desktop.")
		const request = providerAction.parse(body)
		const { provider, action } = request
		if (connecting.has(provider)) throw new Denied("A provider change is already in progress.")
		const attempt = ("attempt" in request ? request.attempt : undefined) ?? crypto.randomUUID()
		connecting.add(provider)
		try {
			if (request.action === "logout") {
				await logout(provider)
			} else {
				const lifetime = AbortSignal.any([signal, shutdown.signal, AbortSignal.timeout(600_000)])
				const onLink = function (url: string) {
					if (lifetime.aborted || loginLinks.has(attempt) || !loginLink(provider, url)) return
					loginLinks.set(attempt, url)
					revision = crypto.randomUUID()
					openLogin(provider, url)
				}
				if (request.provider === "ChatGPT") {
					if (request.action === "select") selectModel(request.model)
					else if (request.action === "refresh") await refreshModels(lifetime)
					else return json(await connectChatGPT(request.clientId, lifetime, onLink))
					return json({})
				}
				if (request.provider !== "Grok") {
					await install(request.provider, lifetime).catch(() => {
						throw new Denied("Could not install " + provider + ". Check your connection or install the official CLI and retry.")
					})
				}
				await login(request.provider, lifetime, onLink, request.method, request.method === "key" ? request.apiKey : undefined, (code) => {
					deviceCode = code
					revision = crypto.randomUUID()
				})
			}
		} catch (error) {
			if (error instanceof Denied) throw error
			if (error instanceof ChatGPTError || error instanceof ChatGPTAuthError) throw new Denied(error.message)
			if (provider === "ChatGPT") throw new Denied("Could not update ChatGPT. Check your connection and desktop storage.")
			throw new Denied(provider + (action === "login" ? " sign-in did not finish. Try again." : " could not sign out."))
		} finally {
			if (provider === "Codex") deviceCode = undefined
			loginLinks.delete(attempt)
			connecting.delete(provider)
			providerChanged()
		}
		return json({})
	}
	if (path === "/discover") {
		const request = search.parse(body)
		if (request.revision !== revision) throw new Denied("The workspace changed. Review the catalog again.")
		const entries = catalog(state.items, request.ids)
		const { matches, owner } = await discover(
			request.model,
			request.prompt,
			entries,
			AbortSignal.any([signal, shutdown.signal]),
			request.suggestOwner,
		).catch((err) => {
			throw new Denied(err instanceof Error ? err.message : "Could not search these resources.")
		})
		if (request.revision !== revision) throw new Denied("The workspace changed. Review the catalog again.")
		const ids = request.ids.filter((_, i) => matches.has(i + 1))
		return json(request.suggestOwner ? { ids, owner: request.ids[owner - 1] } : ids)
	}
	if (path === "/changes") {
		return json(
			await changes(body, signal, () => {
				if (!desktop && !state.devices.some((d) => d.state === "active" && d.hash === digest(key)))
					throw new Denied("Device access revoked.")
				return { read: (path) => readInputs(state.items, path) }
			}),
		)
	}
	if (path === "/application") {
		const request = appRequestSchema.parse(body)
		if (request.write) commit((draft) => writeRecord(draft.items, request, now))
		return json(readInputs(state.items, request.path))
	}
	if (path === "/workspace") {
		const known = z.object({ knownCheckpoint: z.uuid() }).safeParse(body)
		const historyMissing = known.success && !store.recognizes(known.data.knownCheckpoint)
		if (!historyMissing && z.object({ revision: z.string() }).safeParse(body).data?.revision === revision)
			return new Response(null, { status: 204, headers: headers() })
		const supportsPlan = z.object({ chatgptPlan: z.literal(true) }).safeParse(body).success
		const supportsClaude = z.object({ claudeCode: z.literal(true) }).safeParse(body).success
		const { connections, legacyViewIds, endedShares, ...visible } = state
		const workspace: Workspace = {
			...visible,
			canImport: desktop && canImport(state),
			workspaceId: store.workspaceId,
			trackedPrompts: true,
			checkpoint: store.checkpoint,
			historyMissing: historyMissing || undefined,
			deviceId,
			base,
			revision,
			desktop,
			background: desktop && electron,
			providerSession,
			chatgpt: chatgptStatus(desktop),
			...(supportsClaude && claudeStatus()),
			loginLinks: desktop ? Object.fromEntries(loginLinks) : undefined,
			deviceCode: desktop ? deviceCode : undefined,
			// Older clients label every model as local in their approval dialog.
			models: z.object({ onlineProviders: z.literal(true) }).safeParse(body).success
				? [...models, ...available().filter((name) => (name !== "Claude" || supportsClaude) && (name !== "ChatGPT" || supportsPlan))]
				: models,
			sandbox,
			shares: state.shares.map(({ codeHash, ...s }) => s),
			devices: desktop ? state.devices.map(({ hash, ...d }) => d) : [],
		}
		return json(workspace)
	}
	if (path === "/shutdown" && desktop) {
		setTimeout(stop, 100)
		return json({})
	}
	if (path !== "/action") throw new Denied("Unknown command.")
	const action = actionSchema.parse(body)
	if (action.op === "receive" || action.op === "sync" || action.op === "resolveSync") {
		if (action.op === "receive" && !desktop) throw new Denied("Open the invitation on the desktop.")
		return json(await sync(action))
	}
	const approval = action.op === "run" && action.request.via === "cloud" ? action.request
		: action.op === "askSide" && isCloud(action.model) ? action : undefined
	if (approval && approval.providerSession !== providerSession)
		throw new Denied("Provider sign-in changed. Review the request again.")
	const { job, ...result } = commit((draft) => {
		const response = change(draft, action, now, desktop, base, revision)
		// A failed status write must not leave a persisted task waiting for a
		// job that never launched. Abort the workspace commit in that case.
		const job = response.job
		if (job) submission?.attach("parent" in job ? job.parent : job.id)
		return response
	})
	if (action.op === "stopSide") jobs.get(action.chat)?.abort()
	if (job) {
		const parent = "parent" in job ? job.parent : job.id
		void launch(job)
			.then(
				() => {
					if (!submission) return
					const task = state.items.find((item) => item.id === parent)
					if (task?.kind !== "task") return submission.finish("interrupted")
					if ("parent" in job) {
						const turn = task.sideChats?.find((chat) => chat.id === job.id)?.turns[job.version - 1]
						return submission.finish(
							!turn?.result ? "interrupted" : "reply" in turn.result ? "finished" : "failed",
						)
					}
					submission.finish(task.status === "working" ? "interrupted" : task.status)
				},
				() => {
					submission?.finish("interrupted")
					console.warn("Could not persist a task update. Restart D3 and check storage.")
				},
			)
			.catch(() => console.warn("Could not persist model status. Restart D3 and check storage."))
	}
	return json(result)
}

const files = new Set([
	"index.html",
	"main.js",
	"main.css",
	"frame.html",
	"isolated.html",
	"frame.css",
	"frame.js",
	"manifest.webmanifest",
	"worker.js",
	"icon-192.png",
	"icon-512.png",
	"notices.txt",
])
const server = Bun.serve({
	hostname: "127.0.0.1",
	port,
	maxRequestBodySize: 128_000_000,
	async fetch(req, service) {
		const host = req.headers.get("host")
		const origin = req.headers.get("origin")
		const path = new URL(req.url).pathname
		const isLocal = host === new URL(local).host
		if (!isLocal && host !== new URL(base).host) return json({ error: "Unknown host." }, 403)
		const name = path === "/" ? "index.html" : path.slice(1)
		if (req.method === "GET" && files.has(name))
			return new Response(Bun.file(join(assets, name)), {
				headers: name === "isolated.html" ? isolationHeaders : headers(name === "frame.html"),
			})
		if (
			req.method !== "POST" ||
			origin !== (isLocal ? local : base) ||
			req.headers.get("content-type") !== "application/json"
		)
			return json({ error: "Request blocked." }, 403)
		try {
			const restore = path === "/restore-owner"
			if (restore && (!isLocal || req.headers.get("authorization") !== "Bearer " + desktopKey))
				return json({ error: "Review recovery on the desktop." }, 403)
			const size = Number(req.headers.get("content-length"))
			if (!restore && size > 10_000_000) return json({ error: "Request too large." }, 413)
			let body: unknown
			if (restore || size > 0) body = await req.json()
			else {
				// Preserve the ordinary request limit for chunked transfers.
				const reader = req.body?.getReader()
				if (!reader) return json({ error: "Missing input." }, 400)
				let bytes = 0
				const chunks: Uint8Array<ArrayBuffer>[] = []
				while (true) {
					const part = await reader.read()
					if (part.done) break
					bytes += part.value.byteLength
					if (bytes > 10_000_000) {
						await reader.cancel()
						return json({ error: "Request too large." }, 413)
					}
					chunks.push(new Uint8Array(part.value))
				}
				body = JSON.parse(await new Blob(chunks).text())
			}
			if (
				path === "/model" ||
				path === "/discover" ||
				path === "/provider" ||
				path === "/record-prompt" ||
				path === "/action"
			)
				service.timeout(req, 0)
			if (path.endsWith("/changes")) service.timeout(req, 15)
			return await api(
				path,
				body,
				req.headers.get("authorization")?.replace(/^Bearer /, "") ?? "",
				isLocal,
				req.signal,
				undefined,
				req.headers.get("x-d3-views") === "1",
			)
		} catch (err) {
			if (err instanceof RecordConflict) {
				const details = path === "/owner-write" ? { latest: err.latest, fields: err.fields } : {}
				return json({ error: err.message, conflict: true, ...details }, 409)
			}
			if (err instanceof MissingHistory) return json({ error: err.message, historyMissing: true }, 409)
			if (err instanceof Denied) return json({ error: err.message }, 409)
			if (err instanceof z.ZodError || err instanceof SyntaxError)
				return json({ error: "Check the input, length and file size." }, 400)
			return json({ error: "The host could not save that change. Check desktop storage." }, 500)
		}
	},
})
function stop() {
	shutdown.abort()
	clearInterval(maintenance)
	clearInterval(claudeTimer)
	for (const job of jobs.values()) job.abort()
	server.stop(true)
	store.close()
	process.exit(0)
}
process.once("SIGINT", stop)
process.once("SIGTERM", stop)
const address = local + "/#desktop=" + desktopKey
if (electron) {
	// The parent owns the write end. EOF also covers an unexpected Electron exit.
	process.stdin.on("end", stop).on("error", stop).resume()
	console.log(address)
} else {
	console.log("Private desktop link (keep it secret)\n" + address)
}
