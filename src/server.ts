import { planSteps } from "./request-steps"
import { contextData } from "./request-context"
import { finishTemplateBuild } from "./template-domain"
import { validateTemplateDraft } from "./templates"
import { customizeTemplate } from "./template-generation"
import { verifyDesigns } from "./designs"
import { usedApp } from "./app-preferences"
import { createManaged } from "./managed"
import { createPeers, type PeerWorkspace } from "./peers"
import { links, Paused } from "./links"
import { negotiate, supported, updateNeeded } from "./compatibility"
import { ownerDevices, workspaceCommand, workspaces, type Store } from "./workspaces"
import { desktopSettings } from "./update-host"
import { sharedItemIds, serveInvitations, visit } from "./guest-host"
import { markExecution, remoteAI } from "./remote-ai"
import { selectiveWorkspace } from "./selective"
import { viewRefSchema } from "./resource-protocol"
import { canImport, initializeHome } from "./starter"
import { restoreOwner, restoreSchema } from "./recovery"
import { serveResource } from "./resource-host"
import { recordPrompt, applyRecordPrompt } from "./record-prompt"
import { synchronize } from "./synchronization"
import { loginLink, openLogin } from "./browser-login"
import { ChatGPTAuthError, onInvalidated } from "./chatgpt-auth"
import { chatgptStatus, clearModels, connectChatGPT, onPlanLimit, refreshModels, selectModel } from "./chatgpt"
import { ChatGPTError } from "./chatgpt-responses"
import { clouds, effortSchema, isCloud, modelSlug, otherProviders, selectedModel, type Cloud } from "./providers"
import { chooseModel, menusFor } from "./provider-models"
import { claudeStatus, refreshClaude } from "./claude"
import { refreshGrok } from "./grok"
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
import { finishBuild, independentBuild, type BuildJob } from "./app-domain"
import { answerSide, generate, localModels, type ModelProgress } from "./agent"
import { isPicture, parseRecovery, stringifyRecovery } from "./files"
import { selectedFile } from "./attachments"
import { finishSide } from "./side-chat"
import { sandboxStatus } from "./sandbox"
import { MissingHistory, saveOwnerChange } from "./owner-host"
import { digest, type OwnerCommit } from "./storage"
import {
	modelAction,
	resultSchema,
	submissionSchema,
	actionSchema,
	runningTurn,
	type State,
	type Task,
	type Workspace,
} from "./shared"
import { guestGrant, change, Denied, finish, maintain, secret, sharedView, type Job } from "./domain"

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
const root = env.D3_HOME ?? join(homedir(), ".local/share/d3")
const desktopKey = secret()
const shutdown = new AbortController()
let desktopControl: ReturnType<typeof desktopSettings> | undefined
const invalidate = function () {
	for (const workspace of registry.list()) workspace.invalidate()
}
let providerSession = crypto.randomUUID()
const connecting = new Set<Cloud>()
const loginLinks = new Map<string, string>()
let deviceCode: string | undefined
const providerChanged = function () {
	providerSession = crypto.randomUUID()
	invalidate()
}
onInvalidated(() => {
	clearModels()
	providerChanged()
})
onPlanLimit(providerChanged)
const providerAction = z.union([
	z.strictObject({
		provider: z.literal("ChatGPT"), action: z.literal("login"), method: z.literal("browser"),
		clientId: z.string().min(1).max(512).optional(), attempt: z.uuid().optional(),
	}),
	z.strictObject({ provider: z.literal("ChatGPT"), action: z.literal("refresh") }),
	z.strictObject({
		provider: z.enum(clouds), action: z.literal("select"), model: modelSlug,
		effort: effortSchema.optional(), providerSession: z.uuid().optional(),
	}),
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
let localCatalog = await localModels()
const imageModels = function () {
	return selectedModel(chatgptStatus(false))?.vision
		? [...localCatalog.visionModels, "ChatGPT"] : localCatalog.visionModels
}
await refreshGrok()
const updateClaude = async function () {
	if (!connecting.has("Claude") && await refreshClaude(shutdown.signal)) providerChanged()
}
const sandbox = await sandboxStatus()
const csp =
	"default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; form-action 'none'; base-uri 'none'; "
const headers = function () {
	return {
		"Cache-Control": "no-store",
		"Referrer-Policy": "no-referrer",
		"X-Content-Type-Options": "nosniff",
		"Cross-Origin-Opener-Policy": "same-origin",
		"Content-Security-Policy":
			csp + "worker-src 'self'; manifest-src 'self'; frame-src 'self'; connect-src 'self'; frame-ancestors 'none'",
	}
}
const json = function (data: unknown, status = 200) {
	return Response.json(data, { status, headers: headers() })
}
const guestInput = z.object({
	revision: z.string().max(100).optional(),
	id: z.uuid(),
	code: z.string().max(64),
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
type Submission = ReturnType<Store["submissions"]["begin"]>
type Principal = { device: string; desktop: boolean }
type WorkspaceHost = PeerWorkspace & {
	close(): void
	invalidate(): void
	maintain(now: number): void
	api(path: string, body: unknown, key: string, isLocal: boolean, signal: AbortSignal,
		submission?: Submission, includeViews?: boolean, principal?: Principal, hint?: State["home"], checkpoint?: string): Promise<Response>
	ai: ReturnType<typeof remoteAI>
}

const openWorkspace = function (store: Store, name: string, desktopId: string, initial?: State): WorkspaceHost {
	// Live previews are owner-only and never enter SQLite, replication or shared conversations.
	type LiveTurn = { started: number; stages: string[]; preview?: ModelProgress }
	const previews = new Map<string, LiveTurn>()
	const workspaceShared = function (state: State) {
		return state.invitations?.some(g => g.scope === "workspace" && !g.revoked && (!g.expires || g.expires > Date.now()))
	}
	const jobs = new Map<string, AbortController>()
	let revision = crypto.randomUUID()
	const controller = new AbortController()
	let state = initial ?? store.state
	const commit = function <T>(fn: (draft: State) => T, owner?: Pick<OwnerCommit, "operation" | "digest">) {
		if (controller.signal.aborted) throw new Denied("Workspace removed.")
		const copy = structuredClone(state)
		const result = fn(copy)
		maintain(copy, Date.now())
		store.save(copy, owner && { ...owner, result: JSON.stringify(result) })
		store.committed(() => {
			state = copy
			// Revocation may interrupt a view request while keeping its conversation.
			// Stop the old job before the same task accepts another request.
			for (const item of state.items) {
				if (item.kind === "task" && item.status === "interrupted") jobs.get(item.id)?.abort()
			}
			revision = crypto.randomUUID()
			notifySubscribers()
		})
		return result
	}
	commit((draft) => {
		if (!initial) initializeHome(draft, Date.now())
		const error = "The desktop stopped during this action. Send another request to try again."
		for (const item of draft.items) {
			if (item.kind !== "task") continue
			if (item.status === "working" && (!item.executionHost || item.executionHost === desktopId)) {
				item.status = "interrupted"
				item.activity.push(error)
			}
			for (const chat of item.sideChats ?? []) {
				const turn = runningTurn(chat)
				if (turn && (!turn.executionHost || turn.executionHost === desktopId)) turn.result = { error }
			}
		}
	})
	const sync = synchronize(() => state, commit, controller.signal)
	const launch = async function (job: Job) {
		const ctl = new AbortController()
		jobs.set(job.id, ctl)
		const live: LiveTurn = { started: Date.now(), stages: [] }
		previews.set(job.id, live)
		const progress = function (event: ModelProgress) {
			if (!ctl.signal.aborted) live.preview = event
		}
		const update = function (fn: (task: Task, draft: State) => void) {
			if (ctl.signal.aborted || jobs.get(job.id) !== ctl) return
			commit((draft) => {
				const t = draft.items.find((i) => i.id === job.id)
				if (t?.kind === "task" && t.status === "working") fn(t, draft)
			})
		}
		try {
			if ("parent" in job) {
				live.stages.push("Asking " + job.model)
				const result = await answerSide(job, ctl.signal, progress)
				if (!ctl.signal.aborted) commit((draft) => finishSide(draft, job, result))
				return
			}
			const approved = providerSession
			const activity = function (event: string, title?: string) {
				delete live.preview
				live.stages.push(event)
				update(t => {
					if (title && t.messages.length === 1) t.title = title
					t.activity.push(event)
				})
			}
			const build = async function (job: BuildJob, continuation?: { fulfilled?: boolean }) {
				ctl.signal.throwIfAborted()
				if (isCloud(job.model) && approved !== providerSession)
					throw new Denied("Provider sign-in or model changed. Review the request again.")
				const output = await generateApp({
					...job,
					signal: ctl.signal,
					activity, progress,
					checkApproval() {
						verifyDesigns(state, job.designs)
						if (isCloud(job.model) && approved !== providerSession)
							throw new Denied("Provider sign-in or model changed. Review the request again.")
					},
				})
				update((t, draft) => {
					if (continuation && workspaceShared(draft))
						throw new Denied("This workspace is now shared. Review who can see new apps before trying again.")
					verifyDesigns(draft, job.designs)
					if ("template" in output) finishTemplateBuild(draft, t, job, output.template, Date.now())
					else finishBuild(draft, t, job, output, Date.now())
					if (continuation?.fulfilled) t.fulfilledThrough = t.messages.length
				})
			}
			if ("references" in job) {
				await build(job)
			} else if (job.templateDraft) {
				const output = await customizeTemplate(job.templateDraft, { ...job, signal: ctl.signal, activity, progress })
				update((t, draft) => {
					validateTemplateDraft(draft, output.draft)
					if (!t.templateDraft || t.templateDraft.trial !== output.draft.trial || t.templateDraft.published ||
						t.templateDraft.version !== job.templateDraft?.version || t.templateDraft.edit !== job.templateDraft.edit)
						throw new Denied("The private draft changed. Review it again.")
					if (output.changed) t.previousDraft = t.templateDraft
					t.templateDraft = output.draft
					finish(draft, t, { title: output.draft.design.title, reply: output.reply, answer: true }, Date.now())
				})
			} else {
				const output = await generate({ ...job, signal: ctl.signal, activity, progress })
				if (job.autoBuild && !workspaceShared(state) && "suggestions" in output && output.suggestions.length === 1 &&
					output.suggestions[0]?.kind === "create") {
					const request = output.suggestions[0].request
					activity("Preparing an independent app", output.title)
					await build(independentBuild(state, job.id, job.model, request, job.prompt), output)
					return
				}
				update((t, draft) => {
					const now = Date.now()
					const apps = job.apps ?? []
					for (const { ref, input } of apps) {
						if (JSON.stringify(contextData(draft.items, ref)) !== JSON.stringify(input))
							throw new Denied("This app changed during the request. Ask again with its current entries.")
					}
					if ("suggestions" in output) {
						const steps = planSteps(draft.items, apps, output.suggestions, now)
						finish(draft, t, { ...output, steps }, now)
					} else finish(draft, t, output, now)
				})
			}
		} catch (err) {
			const error = err instanceof Error ? err.message : "The request failed."
			if ("parent" in job) {
				if (!ctl.signal.aborted) commit((draft) => finishSide(draft, job, { error }))
				return
			}
			update((t) => {
				t.status = "failed"
				t.unread = true
				t.updated = Date.now()
				t.activity.push(error)
			})
		} finally {
			if (jobs.get(job.id) === ctl) {
				previews.delete(job.id)
				jobs.delete(job.id)
			}
		}
	}

	const api = async function (
		path: string,
		body: unknown,
		key: string,
		isLocal: boolean,
		signal: AbortSignal,
		submission?: Submission,
		includeViews = false,
		principal?: Principal,
		hint?: State["home"],
		checkpoint?: string,
	): Promise<Response> {
		const now = Date.now()
		if (path === "/guest/visit") {
			const account = await managed.identify(key)
			const before = state.invitations
			const result = visit(state, body, commit, account, store)
			if (before !== state.invitations && JSON.stringify(before) !== JSON.stringify(state.invitations)) void managed.refresh()
			return json(result)
		}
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
			const { id, code, revision: seen } = guestInput.strict().parse(body)
			const find = function (s: State) {
				const grant = s.shares.find((g) => g.id === id && g.expires > now && digest(code) === g.codeHash)
				if (!grant) throw new Denied("Wrong code, expired link or access revoked.")
				return grant
			}
			const view = sharedView(state, find(state))
			const version = digest(JSON.stringify([id, view.version, view.frames]))
			if (seen === version) return new Response(null, { status: 204, headers: headers() })
			const result = json(view)
			result.headers.set("x-d3-revision", version)
			return result
		}
		if (path === "/pair") {
			const { invitation, name } = pairing.parse(body)
			const token = secret()
			const code = String(randomInt(100000, 1000000))
			owners.update((draft) => {
				const d = draft.devices.find(
					(d) => d.state === "invited" && d.hash === digest(invitation) && d.expires > now,
				)
				if (!d) throw new Denied("This invitation has expired or already been used.")
				Object.assign(d, { name, state: "requested", hash: digest(token), code })
			})
			return json({ token, code, workspaceId: store.workspaceId })
		}
		if (path === "/cancel-pair") {
			if (owners.devices.some((d) => d.hash === digest(key))) {
				owners.update((draft) => {
					draft.devices = draft.devices.filter((d) => d.hash !== digest(key))
				})
			}
			return json({})
		}
		const desktop = isLocal && key === desktopKey
		const paired = () => owners.devices.find(d => d.state === "active" && d.hash === digest(key))
		const deviceId = desktop ? desktopId : principal?.device ?? paired()?.id
		if (!deviceId) return json({ error: "Open D3 or pair this browser from Settings on the desktop." }, 401)
		if (["/owner-write", "/owner-action", "/action", "/record-apply", "/model", "/ai/model", "/restore-owner"].includes(path))
			desktopControl?.activity()
		if (path === "/progress") {
			const { id } = z.strictObject({ id: z.uuid() }).parse(body)
			const live = previews.get(id)
			if (!live || jobs.get(id)?.signal.aborted) return json({})
			return json({ preview: live.preview, stages: live.stages.slice(-4), elapsed: Math.max(0, now - live.started) })
		}
		if (desktop && path === "/managed") {
			try {
				return json(await managed.handle(body))
			} finally {
				checkManagedAccess()
			}
		}
		if (desktop && path === "/desktop-settings" && desktopControl) return json(desktopControl.request(body))
		if (desktop && path === "/links") return json(await network.settings(body))
		if (desktop && path === "/peers") {
			const before = JSON.stringify(registry.index())
			const status = await replication.settings(body)
			if (before !== JSON.stringify(registry.index())) {
				invalidate()
				void managed.refresh()
			}
			return json(status)
		}
		if (path === "/invitations") {
			const before = state
			const result = serveInvitations(state, body, commit, revision)
			if (state !== before) void managed.refresh()
			return json({ ...result, revision })
		}
		if (path === "/workspaces") {
			const command = workspaceCommand.parse(body)
			if (command.op !== "select" && !desktop) throw new Denied("Manage workspaces on the desktop.")
			if (command.op === "rename") registry.rename(command.id, command.name)
			const id = command.op === "create" ? registry.add(crypto.randomUUID(), command.name).id : command.id
			if (command.op !== "rename") registry.select(deviceId, id)
			invalidate()
			if (command.op === "create") void managed.refresh()
			return json({ id })
		}
		if (path.startsWith("/ai/")) {
			const response = await ai.owner(path, body, deviceId, signal)
			if (!desktop && !principal && !paired()) return json({ error: "Device access revoked." }, 401)
			return response
		}
		// Home is a per-device preference. The initial desktop choice seeds a
		// browser once. A browser switching replicas can supply its own last Home.
		const home = function () {
			if (desktop) return state.home
			return store.home(deviceId, state.home) ?? state.home
		}
		const forDevice: typeof commit = function (fn, owner) {
			if (desktop) return commit(fn, owner)
			return store.transaction(() => commit((draft) => {
				const original = draft.home
				draft.home = home()
				const result = fn(draft)
				if (draft.home) store.setHome(deviceId, draft.home)
				draft.home = original
				return result
			}, owner))
		}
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
					{ operation, digest: digest(stringifyRecovery(request)) },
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
				const response = await api(request.path, request.body, key, isLocal, signal, ticket, includeViews, principal, hint)
				if (request.path !== "/action") ticket.finish("finished")
				return response
			} catch (error) {
				ticket.finish("failed")
				throw error
			}
		}
		if (path === "/owner-write" || path === "/owner-action") {
			if (checkpoint && !store.recognizes(checkpoint))
				throw new MissingHistory("Waiting for the previous change to reach this desktop.")
			const response = json(saveOwnerChange(path, body, store, deviceId, state, now, forDevice))
			response.headers.set("X-D3-Checkpoint", store.checkpoint)
			return response
		}
		if (path === "/record-prompt") return json(await recordPrompt(body, {
			revision, providerSession, signal: AbortSignal.any([signal, shutdown.signal]),
			current: () => {
				if (!desktop && !principal && !paired())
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
				} else if (request.action === "select") {
					if (request.providerSession && request.providerSession !== providerSession)
						throw new Denied("The provider changed. Review your model choice again.")
					if (request.provider === "ChatGPT") selectModel(request.model, request.effort)
					else if (!available().includes(request.provider) || !chooseModel(request.provider, request.model, request.effort))
						throw new Denied("Choose an available model and effort.")
					providerChanged()
				} else {
					const lifetime = AbortSignal.any([signal, shutdown.signal, AbortSignal.timeout(600_000)])
					const onLink = function (url: string) {
						if (lifetime.aborted || loginLinks.has(attempt) || !loginLink(provider, url)) return
						loginLinks.set(attempt, url)
						invalidate()
						openLogin(provider, url)
					}
					if (request.provider === "ChatGPT") {
						if (request.action === "refresh") await refreshModels(lifetime)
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
						invalidate()
					})
				}
			} catch (error) {
				if (error instanceof Denied) throw error
				if (error instanceof ChatGPTError || error instanceof ChatGPTAuthError) throw new Denied(error.message)
				if (action === "select") throw new Denied("Could not save the model choice. Check desktop storage.")
				if (provider === "ChatGPT") throw new Denied("Could not update ChatGPT. Check your connection and desktop storage.")
				throw new Denied(provider + (action === "login" ? " sign-in did not finish. Try again." : " could not sign out."))
			} finally {
				if (provider === "Codex") deviceCode = undefined
				loginLinks.delete(attempt)
				connecting.delete(provider)
				if (action !== "select") providerChanged()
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
				throw new Denied(err instanceof Error ? err.message : "Could not search these items.")
			})
			if (request.revision !== revision) throw new Denied("The workspace changed. Review the catalog again.")
			const ids = request.ids.filter((_, i) => matches.has(i + 1))
			return json(request.suggestOwner ? { ids, owner: request.ids[owner - 1] } : ids)
		}
		if (path === "/changes") {
			return json(
				await changes(body, signal, () => {
					if (!desktop && !principal && !paired())
						throw new Denied("Device access revoked.")
					return { read: (path) => readInputs(state.items, path) }
				}),
			)
		}
		if (path === "/application") {
			const request = appRequestSchema.parse(body)
			if (request.write) commit((draft) => {
				writeRecord(draft.items, request, now)
				usedApp(draft, request.path.at(-1)?.id, now)
			})
			return json(readInputs(state.items, request.path))
		}
		if (path === "/workspace") {
			checkManagedAccess()
			const known = z.object({ knownCheckpoint: z.uuid().optional(), pendingCheckpoints: z.array(z.uuid()).optional() }).parse(body)
			const historyMissing = !!((known.knownCheckpoint && !store.recognizes(known.knownCheckpoint)) ||
				known.pendingCheckpoints?.some(checkpoint => !store.recognizes(checkpoint)))
			if (!hint && !historyMissing && z.object({ revision: z.string() }).safeParse(body).data?.revision === revision)
				return new Response(null, { status: 204, headers: headers() })
			if (!desktop && !historyMissing && hint) store.setHome(deviceId, hint)
			const enrolled = replication.enrolled(store.workspaceId)
			const supportsPlan = z.object({ chatgptPlan: z.literal(true) }).safeParse(body).success
			const supportsClaude = z.object({ claudeCode: z.literal(true) }).safeParse(body).success
			// Older clients label every model as local in their approval dialog.
			const online = z.object({ onlineProviders: z.literal(true) }).safeParse(body).success
				? available().filter(name => (name !== "Claude" || supportsClaude) && (name !== "ChatGPT" || supportsPlan))
				: []
			const { connections, legacyViewIds, endedShares, invitations, ...visible } = state
			const audience = (invitations ?? [])
				.filter((g) => g.scope === "workspace" && !g.revoked && (!g.expires || g.expires > now))
				.map(({ name, access, conversations }) => ({ name, access, conversations }))
			const workspace: Workspace = {
				...visible,
				home: home(),
				desktopId,
				workspaces: registry.index(),
				sharedIds: sharedItemIds(state),
				workspaceGuests: !!audience.length,
				audience,
				companionOrigin: managed.enabled ? managed.origin : undefined,
				canImport: desktop && canImport(state),
				workspaceId: store.workspaceId,
				trackedPrompts: true,
				checkpoint: store.checkpoint,
				historyMissing: !enrolled && historyMissing || undefined,
				replicationPending: enrolled ? historyMissing : undefined,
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
				models: [...online, ...localCatalog.models], visionModels: imageModels(),
				providerModels: menusFor(online, desktop),
				sandbox,
				shares: state.shares.map(({ codeHash, ...s }) => s),
				devices: desktop ? owners.devices.map(({ hash, ...d }) => d) : [],
			}
			return json(!desktop ? selectiveWorkspace(workspace, body) : workspace)
		}
		if (path === "/shutdown" && desktop) {
			setTimeout(stop, 100)
			return json({})
		}
		if (path !== "/action") throw new Denied("Unknown command.")
		const action = actionSchema.parse(body)
		if (action.op === "useTemplate" || action.op === "saveTemplate") {
			// Publish the receipt in the same SQLite transaction as the app.
			// A retry can have a newer workspace revision after a lost reply.
			const operation = "template/" + action.draft.trial
			const fingerprint = digest(JSON.stringify([action.op, action.task, action.draft]))
			const prior = store.receipt(operation)
			if (prior) {
				if (prior.digest !== fingerprint) throw new Denied("This trial was already used. Check Apps or Templates.")
				return json(resultSchema.parse(JSON.parse(prior.result)))
			}
			return json(commit((draft) => change(draft, action, now, desktop, base, revision),
				{ operation, digest: fingerprint }))
		}
		if (action.op === "device" || action.op === "invite") {
			const result = owners.update(draft => {
				const current = { ...state, devices: draft.devices }
				const result = change(current, action, now, desktop, base, revision)
				draft.devices = current.devices
				return result
			})
			if (result.link) result.link += "&workspace=" + store.workspaceId
			return json(result)
		}
		if ((!principal || !principal.desktop) && key && (action.op === "stop" || action.op === "stopSide")) {
			const stopped = await ai.stop(action, signal)
			if (stopped) return stopped
		}
		if (action.op === "receive" || action.op === "sync" || action.op === "resolveSync") {
			if (action.op === "receive" && !desktop) throw new Denied("Open the invitation on the desktop.")
			return json(await sync(action))
		}
		if (action.op === "run" && action.attachments?.some(ref => isPicture(selectedFile(state.items, ref))) &&
			!imageModels().includes(action.request.model))
			throw new Denied("This connection does not report image input support. Choose a vision model.")
		const approval = action.op === "run" && action.request.via === "cloud" ? action.request
			: action.op === "askSide" && isCloud(action.model) ? action : undefined
		if (approval && approval.providerSession !== providerSession)
			throw new Denied("Provider sign-in changed. Review the request again.")
		const { job, ...result } = (action.op === "setHome" ? forDevice : commit)((draft) => {
			const response = change(draft, action, now, desktop, base, revision)
			// A failed status write must not leave a persisted task waiting for a
			// job that never launched. Abort the workspace commit in that case.
			const job = response.job
			if (job) markExecution(draft, job, action, desktopId)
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

	const ai = remoteAI({
		workspaceId: store.workspaceId, desktopId, api, json,
		peers: () => network.peers(),
		peerRequest: (...args) => network.peerRequest(...args),
		sync: () => replication.tick(),
		current: () => {
			const online = available()
			return {
				state, revision, models: [...online, ...localCatalog.models], visionModels: imageModels(), providerSession, sandbox,
				providerModels: menusFor(online, false), chatgpt: chatgptStatus(false), ...claudeStatus(),
			}
		},
	})
	return {
		id: store.workspaceId, name, store, api, ai, commit,
		get busy() { return jobs.size > 0 },
		get state() { return state },
		invalidate() { revision = crypto.randomUUID() },
		maintain(now) {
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
		},
		close() {
			controller.abort()
			for (const job of jobs.values()) job.abort()
			store.close()
		},
	}
}
const registry = workspaces(root, openWorkspace)
const { desktopId } = registry
const owners = ownerDevices(registry.db, invalidate)
void updateClaude()
const claudeTimer = setInterval(updateClaude, 300_000)
const managed = createManaged({
	root, desktopId, local, signal: shutdown.signal,
	inventory: () => registry.list().map(({ id, state }) => ({
		id, invitations: state.invitations?.map(invite => invite.id) ?? [],
		grants: state.invitations?.flatMap(invite => invite.account && !invite.revoked && (!invite.expires || invite.expires > Date.now())
			? [{ invite: invite.id, account: invite.account }] : []),
	})),
})
let lastEnabled = managed.enabled
const checkManagedAccess = function () {
	if (lastEnabled === managed.enabled) return
	lastEnabled = managed.enabled
	invalidate()
}
const network = links(registry.db, desktopId, base, managed.peers, shutdown.signal)
const replication = createPeers({
	desktopId, root, signal: shutdown.signal, peers: network.peers, peerRequest: network.peerRequest,
	list: registry.list, add: registry.add, remove: registry.remove,
})
let nextManagedSync = 0
const replicate = function () {
	// A managed scan authorizes both the connection probe and the catalog
	// request for every peer. Explicit syncs and local-only scans stay prompt.
	if (managed.enabled && Date.now() < nextManagedSync) return
	nextManagedSync = managed.enabled ? Date.now() + 30000 : 0
	const before = JSON.stringify(registry.index())
	void replication.tick().then(() => {
		if (before !== JSON.stringify(registry.index())) {
			invalidate()
			void managed.refresh()
		}
	}).catch(() => console.warn("Could not sync desktops. Local work is preserved."))
}
const peerTimer = setInterval(replicate, 5000)
const maintenance = setInterval(async () => {
	try {
		const now = Date.now()
		if (owners.devices.some(d => d.state !== "active" && d.expires <= now))
			owners.update(draft => {
				draft.devices = draft.devices.filter(d => d.state === "active" || d.expires > now)
			})
		for (const workspace of registry.list()) workspace.maintain(now)
		if (!connecting.has("Grok") && await refreshGrok()) providerChanged()
		const list = await localModels()
		if (JSON.stringify(list) !== JSON.stringify(localCatalog)) {
			localCatalog = list
			invalidate()
		}
	} catch {
		console.warn("Could not refresh the workspace. Check free space and permissions.")
	}
}, 15000)

const files = new Set([
	"index.html",
	"main.js",
	"main.css",
	"isolated.html",
	"manifest.webmanifest",
	"worker.js",
	"icon-192.png",
	"icon-512.png",
	"notices.txt",
])
let activeRequests = 0
const dispatch = async function (req: Request, path: string, isLocal: boolean, body: unknown) {
	const key = req.headers.get("authorization")?.replace(/^Bearer /, "") ?? ""
	const version = req.headers.get("x-d3-protocol")
	const requested = req.headers.get("x-d3-workspace")
	const hello = { desktopId, capabilities: supported }
	const desktop = isLocal && key === desktopKey
	const guestRead = path === "/guest" || path === "/guest/changes"
	const protocol: unknown = version && JSON.parse(version)
	const common = negotiate(protocol)
	if (!common && (version || (!desktop && !guestRead))) throw new Paused(updateNeeded)
	if (path === "/hello") return json(hello)
	const principal = key.startsWith("d3m.") ? await managed.authorize(key) : undefined
	if (path.startsWith("/peer/")) {
		if (!common?.features.includes(path === "/peer/ai" ? "remote-ai" : "replication")) throw new Paused(updateNeeded)
		if (path === "/peer/claim") return json(network.receive(body))
		const peer = principal?.desktop ? principal.device : network.authenticate(key)
		if (!peer) return json({ error: "Desktop pairing unavailable." }, 401)
		if (path === "/peer/hello") return json(hello)
		if (path === "/peer/sync") return json(await replication.receive(peer, body))
		if (path === "/peer/ai" && requested) return registry.find(requested).ai.peer(peer, body, req.signal)
		throw new Denied("Unknown peer request.")
	}
	// Desktop peer credentials are scoped to replication and direct execution.
	if (principal?.desktop) throw new Denied("Use a desktop peer request.")
	const device = principal?.device ?? owners.devices
		.find(d => d.hash === digest(key) && d.state === "active")?.id
	if (path === "/profile") {
		if (!desktop && !device) return json({ error: "Pair this device or renew sign-in." }, 401)
		return json({ ...hello, selected: registry.current(device).id, workspaces: registry.index() })
	}
	let workspace = registry.current(device)
	if (requested) {
		const found = registry.list().find(w => w.id === requested)
		if (!found) return json({ error: "Workspace unavailable here. Reconnect or choose another workspace.", missingWorkspace: true }, 404)
		workspace = found
	} else if (guestRead || path === "/guest/resource" || path === "/guest/application") {
		const { id } = z.object({ id: z.uuid() }).parse(body)
		workspace = registry.list().find(w => w.state.shares.some(s => s.id === id) || w.state.endedShares?.some(s => s.id === id)) ?? workspace
	}
	const hint = req.headers.get("x-d3-home")
	return workspace.api(path, body, key, isLocal, req.signal, undefined, req.headers.get("x-d3-views") === "1",
		principal, hint ? viewRefSchema.parse(JSON.parse(hint)) : undefined,
		req.headers.get("x-d3-checkpoint") ?? undefined)
}

const server = Bun.serve({
	hostname: "127.0.0.1",
	port,
	maxRequestBodySize: 128_000_000,
	async fetch(req, service) {
		const host = req.headers.get("host")
		const origin = req.headers.get("origin")
		const path = new URL(req.url).pathname
		const direct = host === new URL(local).host
		const tunnel = managed.endpoint && host === new URL(managed.endpoint).host
		if (!direct && !tunnel && host !== new URL(base).host) return json({ error: "Unknown host." }, 403)
		const name = ["/", "/pair", "/invite"].includes(path) ? "index.html" : path.slice(1)
		if (req.method === "GET" && !tunnel && files.has(name))
			return new Response(Bun.file(join(assets, name)), {
				headers: name === "isolated.html" ? isolationHeaders : headers(),
			})
		const hosted = !!managed.origin && origin === managed.origin
		const isLocal = direct && origin === local
		if (!hosted && !isLocal && origin !== (tunnel ? managed.endpoint : base))
			return json({ error: "Request blocked." }, 403)
		const cors = function (response: Response) {
			if (hosted && origin) {
				response.headers.set("Access-Control-Allow-Origin", origin)
				response.headers.set("Vary", "Origin")
				response.headers.set("Access-Control-Allow-Methods", "POST")
				response.headers.set("Access-Control-Allow-Headers", "authorization, content-type, x-d3-workspace, x-d3-home, x-d3-protocol, x-d3-checkpoint")
				response.headers.set("Access-Control-Expose-Headers", "X-D3-Checkpoint")
			}
			return response
		}
		if (hosted && req.method === "OPTIONS") return cors(new Response(null, { status: 204 }))
		if (req.method !== "POST" || req.headers.get("content-type") !== "application/json")
			return json({ error: "Request blocked." }, 403)
		const counted = path !== "/desktop-settings" && !path.endsWith("/changes")
		if (counted) activeRequests++
		try {
			const restore = path === "/restore-owner"
			if (restore && (!isLocal || req.headers.get("authorization") !== "Bearer " + desktopKey))
				return json({ error: "Review recovery on the desktop." }, 403)
			const size = Number(req.headers.get("content-length"))
			if (!restore && size > 10_000_000) return json({ error: "Request too large." }, 413)
			let body: unknown
			if (restore) body = parseRecovery(await req.text())
			else if (size > 0) body = await req.json()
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
				path === "/ai/model" || path === "/peer/ai" || path === "/peer/sync" ||
				path === "/model" ||
				path === "/discover" ||
				path === "/provider" ||
				path === "/record-prompt" ||
				path === "/action"
			)
				service.timeout(req, 0)
			if (path.endsWith("/changes")) service.timeout(req, 15)
			return cors(await dispatch(req, path, isLocal, body))
		} catch (err) {
			if (err instanceof Paused) return cors(json({ error: err.message }, 426))
			if (err instanceof RecordConflict) {
				const details = path === "/owner-write" ? { latest: err.latest, fields: err.fields } : {}
				return cors(json({ error: err.message, conflict: true, ...details }, 409))
			}
			if (err instanceof MissingHistory) return cors(json({ error: err.message, historyMissing: true }, 409))
			if (err instanceof Denied) return cors(json({ error: err.message }, 409))
			if (err instanceof z.ZodError || err instanceof SyntaxError)
				return cors(json({ error: "Check the input, length and file size." }, 400))
			return cors(json({ error: "The host could not save that change. Check desktop storage." }, 500))
		} finally {
			if (counted) activeRequests--
		}
	},
})
function stop() {
	shutdown.abort()
	clearInterval(maintenance)
	clearInterval(claudeTimer)
	clearInterval(peerTimer)
	replication.stop()
	server.stop(true)
	registry.close()
	process.exit(0)
}
process.once("SIGINT", stop)
process.once("SIGTERM", stop)
const address = local + "/#desktop=" + desktopKey
if (electron) {
	// The parent owns the write end. EOF also covers an unexpected Electron exit.
	process.stdin.on("end", stop).on("error", stop).resume()
	console.log(address)
	desktopControl = desktopSettings({
		root, managed: () => managed.enabled,
		busy: () => activeRequests > 0 || replication.busy() || connecting.size > 0 || registry.list().some(w => w.busy),
	}, stop)
} else {
	console.log("Private desktop link (keep it secret)\n" + address)
}
