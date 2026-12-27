import { OfflineContext, useModelPause } from "./connection"
import { isCloud } from "../providers"
import { ProviderDetails, useAI } from "./RemoteAI"
import { ConnectAI } from "./Providers"
import { useContext, useState, type ReactNode, type Ref } from "react"
import {
	ArrowUp, ArrowUpRight, Check, ChevronDown, ChevronsLeftRight, ChevronUp, Circle, CircleCheck,
	Globe, ImagePlus, Info, MessagesSquare, Monitor, PanelsTopLeft, Plug, ShieldCheck, X,
} from "lucide-react"
import type { Reference } from "../applications"
import { canBind } from "../bindings"
import { reviewedHistory } from "../conversation"
import {
	imageSchema,
	latest,
	resourceText,
	samplePrompts,
	type Application,
	type DataResource,
	type Resource,
	type Task,
	type Workspace,
} from "../shared"
import { AppInputs, AppReview, type Build } from "./AppCompose"
import { HistoryPreview } from "./HistoryPreview"
import { type Panel } from "./api"
import { sampleImages } from "./samples"
import { itemNoun } from "./item-labels"

export const Modal = function ({
	title,
	children,
	close,
}: {
	title: string
	children: ReactNode
	close: () => void
}) {
	return (
		<div
			className="overlay"
			onClick={(e) => {
				if (e.target === e.currentTarget) close()
			}}
		>
			<section className="modal stack">
				<div className="row between">
					<h2>{title}</h2>
					<button onClick={close}>
						<X />
					</button>
				</div>
				{children}
			</section>
		</div>
	)
}
export const readImages = async function (files: FileList | null): Promise<[string, string]> {
	if (!files || files.length !== 2) throw Error("Choose exactly two images.")
	const read = async function (file: File) {
		if (file.size > 3300000) throw Error("Keep each image under 3.3 MB.")
		const reader = new FileReader()
		const url = await new Promise<string>((resolve, reject) => {
			reader.onload = () => resolve(String(reader.result))
			reader.onerror = () => reject(Error("Cannot read that file."))
			reader.readAsDataURL(file)
		})
		const parsed = imageSchema.safeParse(url)
		if (!parsed.success) throw Error("Use a PNG, JPEG or WebP image.")
		const img = new Image()
		img.src = url
		await img.decode()
		return parsed.data
	}
	const [one, two] = Array.from(files)
	if (!one || !two) throw Error("Choose exactly two images.")
	return [await read(one), await read(two)]
}

type DraftContent = {
	text: string
	images?: [string, string]
	loading?: Promise<[string, string]>
	error?: string
}

// The workspace shell keeps the unsent draft through navigation, including provider setup.
// Only user input belongs here. Context, destination and approvals stay with the composer.
export const useNewDraft = function (w?: Workspace) {
	const scope = JSON.stringify([w?.workspaceId ?? w?.desktopId, w?.deviceId])
	const [draft, setDraft] = useState<DraftContent & { scope: string }>({ scope, text: "" })
	if (draft.scope !== scope) setDraft({ scope, text: "" })
	const change = function (next: Partial<DraftContent>) {
		setDraft((current) => current.scope === scope ? { ...current, ...next } : current)
	}
	const attach = async function (files: FileList | null) {
		const loading = readImages(files)
		change({ loading, error: undefined })
		try {
			const images = await loading
			setDraft(current => current.loading === loading ? { ...current, images, loading: undefined } : current)
		} catch (error) {
			setDraft(current => current.loading === loading ? { ...current, error: String(error), loading: undefined } : current)
		}
	}
	return {
		...draft,
		change: (text: string) => change({ text }),
		setImages: (images?: [string, string]) => change({ images, loading: undefined, error: undefined }),
		attach,
		// The owner may have left the approval screen and started a new
		// draft before the desktop acknowledged the submitted one.
		clearSubmitted: () => setDraft(current => current === draft ? { scope, text: "" } : current),
	}
}

type Props = Panel & {
	reload: () => Promise<void>
	newDraft?: ReturnType<typeof useNewDraft>
	source?: Resource
	app?: Application
	personalFor?: string
	data?: DataResource
	task?: Task
	busy: boolean
	draft?: {
		suggestion?: Task["messages"][number]["appSuggestion"]
		preparing: boolean
		prepare: (active: boolean) => void
		text: string
		change: (text: string) => void
		clearSubmitted: () => void
		editor: Ref<HTMLTextAreaElement>
		side: (question: string) => void
	}
}

export const Compose = function ({ w, send, source, app, personalFor, data, task, busy, draft, newDraft, reload }: Props) {
	const pause = useModelPause()
	const offline = useContext(OfflineContext)
	const suggestion = draft?.suggestion
	const preparing = !!draft?.preparing
	const canPrepare = suggestion && (!suggestion.revise || suggestion.revise === app?.id)
	const [owner, setOwner] = useState(personalFor)
	const [inputs, setInputs] = useState<Reference[]>(() => {
		const initial = data ?? source
		return initial && canBind(initial) ? [{ id: initial.id, name: "source1", access: "read" }] : []
	})
	const [additions, setAdditions] = useState<Reference[]>([])
	const [review, setReview] = useState<string>()
	const revising = preparing && suggestion?.revise ? app : undefined
	const context = source ?? (!task ? app : undefined)
	const appMode = !!data || !!personalFor || preparing
	const localDraft = useNewDraft(w)
	const content = newDraft ?? localDraft
	const { images, setImages, loading, error } = content
	const prompt = draft?.text ?? content.text
	const setPrompt = draft?.change ?? content.change
	const command = draft && prompt.trim().match(/^\/(?:side|btw)(?:\s+(.*))?$/is)
	const [setup, setSetup] = useState(false)
	const { picker, model: selected, provider, available, supported, error: hostError, unavailable } = useAI(
		w, task?.model ?? task?.grant, task?.executionHost ?? task?.grantHost,
		offline ? undefined : () => setSetup(true),
	)
	const canConnect = supported && !!w.desktopId && !offline
	const [approve, setApprove] = useState<string>()
	const [saveResult, setSaveResult] = useState(false)
	const [remember, setRemember] = useState(false)
	const online = isCloud(selected)
	const rememberable = !online && !!provider && !provider.remote
	const remembered = rememberable && !appMode && task?.grantHost === w.desktopId && task?.grant === selected
	const allowed = remembered && task?.grantIncludesHistory
	const historyThrough = task?.messages.length ?? 0
	const history = task && reviewedHistory(task, historyThrough)
	const input = source ? latest(source) : undefined
	const scope = JSON.stringify([
		task?.id,
		historyThrough,
		selected,
		provider?.target,
		w.revision,
		context?.id,
		context?.history.length,
		!!images,
		saveResult,
		prompt,
	])
	const request: Build = {
		op: "build",
		historyThrough,
		prompt,
		model: selected,
		task: task?.id,
		app: revising?.id,
		personalFor: revising ? revising.personalFor : owner,
		revision: w.revision,
		references: revising ? [...revising.bindings, ...additions] : inputs,
	}
	const requestScope = JSON.stringify([request, provider?.target])
	const approveApp = async function (selectSkills: boolean) {
		if (pause || (preparing && !canPrepare) || !provider || review !== requestScope) return
		const result = await send({ ...request, selectSkills }, provider.target)
		setReview(undefined)
		if (result) {
			if (!preparing) content.clearSubmitted()
			setAdditions([])
		}
	}
	const run = async function (permission: "once" | "remember" | "granted") {
		if (pause || busy || loading || appMode || !provider || !prompt.trim()) return
		if (permission === "granted" ? !allowed : approve !== scope) return
		const result = await send({
			op: "run",
			task: task?.id,
			prompt,
			images,
			source: context?.id,
			version: context?.history.length,
			request: online
				? {
						via: "cloud",
						providerSession: provider.target.providerSession,
						historyThrough,
						temporary: !saveResult,
						model: selected,
						permission: "once",
					}
				: { via: "ollama", historyThrough, temporary: !saveResult, model: selected, permission },
		}, provider.target)
		setApprove(undefined)
		if (result) {
			content.clearSubmitted()
			draft?.clearSubmitted()
			setRemember(false)
			setSaveResult(false)
		}
	}
	const ask = function () {
		if (busy || loading || review || approve || !prompt.trim()) return
		if (draft && command) {
			draft.side(command[1] ?? "")
			setPrompt("")
			return
		}
		if (!available && canConnect) return setSetup(true)
		if (pause || !selected) return
		if (appMode) return setReview(requestScope)
		if (allowed) return run("granted")
		setApprove(scope)
	}
	return (
		<div className="stack compose-block">
			<div className="composer">
				{suggestion && draft && (
					<div className="row between">
						{preparing ? (
							<>
								<b>{revising ? "Proposed revision" : "Proposed app"}</b>
								<button onClick={() => draft.prepare(false)}>Back to conversation</button>
							</>
						) : canPrepare ? (
							<>
								<small>Generation requires your approval. You can also continue chatting.</small>
								<button onClick={() => draft.prepare(true)}>
									<PanelsTopLeft /> {suggestion.revise ? "Prepare revision" : "Prepare app"}
								</button>
							</>
						) : <small>The suggested app is no longer available to revise.</small>}
					</div>
				)}
				{revising && (
					<div className="context">
						Revising {revising.title} · v{revising.history.length}
					</div>
				)}
				{!appMode && context && (
					<div className="context">
						Using {context.title}
					</div>
				)}
				{allowed && <HistoryPreview history={history} />}
				<textarea
					ref={draft?.editor}
					readOnly={!!approve || !!review}
					rows={newDraft ? 2 : 3}
					maxLength={8000}
					value={prompt}
					placeholder={
						!revising && owner
							? "Describe a layout, such as a board grouped by category…"
							: revising
								? "What would you like to change?"
								: appMode
									? "Describe an app and how you want to use it…"
									: task
										? "Continue this conversation…"
										: "Ask a question or describe a tool…"
					}
					onChange={(e) => setPrompt(e.target.value)}
					onKeyDown={(e) => {
						if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) void ask()
					}}
				/>
				{appMode && (
					<AppInputs
						reload={reload}
						provider={provider}
						w={w}
						inputs={revising ? additions : inputs}
						change={revising ? setAdditions : setInputs}
						request={request}
						app={revising}
						setOwner={setOwner}
					/>
				)}
				{!appMode && images && (
					<div className="row">
						<img src={images[0]} /> A <img src={images[1]} /> B{" "}
						<button onClick={() => setImages([images[1], images[0]])}>Swap</button>
						<button onClick={() => setImages(undefined)}>
							<X />
						</button>
					</div>
				)}
				{!appMode && error && <p className="danger">{error}</p>}
				<div className="row draft-actions">
					{!appMode && !command && (
						<label className="button attach">
							<ImagePlus /> {loading ? "Reading images…" : images ? "Replace images" : "Attach two images"}
							<input
								type="file"
								hidden
								multiple
								accept="image/jpeg,image/png,image/webp"
								onChange={(e) => {
									void content.attach(e.target.files)
									e.target.value = ""
								}}
							/>
						</label>
					)}
					{canConnect && (setup || (!command && !available)) && (
						<button className={setup ? "" : "primary"} onClick={() => setSetup(!setup)}>
							{setup ? <><ChevronUp /> Close setup</> : <><Plug /> Connect AI</>}
						</button>
					)}
					{!command && available && (
						<div className="model">
							{provider && (
								<>
									{online ? <Globe /> : <Monitor />}
									<span>
										<b>{provider.host}</b>
										{!online && "Ollama · "}{selected}
									</span>
									<ChevronDown />
								</>
							)}
							{picker}
						</div>
					)}
					{(command || available) && (
						<button
							className="primary submit"
							disabled={busy || !!loading || !prompt.trim() || (!command && (!!pause || !selected))}
							onClick={ask}
						>
							{command ? (
								<><MessagesSquare /> Side chat</>
							) : allowed ? (
								<><ArrowUp /> Send</>
							) : (
								<><ShieldCheck /> Review request</>
							)}
						</button>
					)}
				</div>
			</div>
			{!command && <ProviderDetails provider={provider} />}
			{pause && <small>{pause}</small>}
			{!offline && !canConnect && <small>Update the connected desktop to choose an AI provider.</small>}
			{canConnect && !available && unavailable && <small>The selected AI provider is unavailable.</small>}
			{hostError && <small>Couldn’t check other desktops. D3 will check again.</small>}
			{canConnect && setup && <ConnectAI w={w} reload={reload} />}
			{!command && !pause && !setup && canConnect && !available && (
				prompt.trim() || images ? (
					<p className="draft-notice">
						<Info /> Your draft stays here while you connect AI. You’ll review it before sending.
					</p>
				) : (
					<small>Custom requests use AI. You’ll review your first request before sending.</small>
				)
			)}
			{!command && !appMode && selected && (
				<details className="draft-options">
					<summary>Advanced options{saveResult && " · Saving the next result separately"}</summary>
					<label>
						<input type="checkbox" checked={saveResult} onChange={(e) => setSaveResult(e.target.checked)} />{" "}
						Save the next result separately so it stays if you delete this conversation
					</label>
				</details>
			)}
			{!command && allowed && (
				<small>
					Allowed for this conversation · request, recent messages and selected content to local Ollama{" "}
					<button onClick={() => task && send({ op: "forget", id: task.id })}>Revoke</button>
				</small>
			)}
			{!appMode && source && !task && (
				<button
					onClick={() =>
						send({
							op: "run",
							source: source.id,
							version: source.history.length,
							prompt: images ? "Use this comparison with a new pair." : `Open this ${itemNoun(source)} in a new conversation.`,
							images,
							request: { via: "reuse" },
						})
					}
				>
					{input?.kind === "compare" && images
						? "Compare new pair without AI"
						: `Use this ${itemNoun(source)} without AI`}
				</button>
			)}
			{review && (
				<Modal
					title={
						revising ? "Review revision" : request.personalFor ? "Review new layout" : "Review new app"
					}
					close={() => setReview(undefined)}
				>
					{pause && <small>{pause}</small>}
					{appMode && (!preparing || canPrepare) && provider && review === requestScope ? (
						<AppReview
							provider={provider}
							w={w}
							app={revising}
							request={request}
							history={history}
							approve={approveApp}
							busy={busy || !!pause}
						/>
					) : (
						<p className="danger">The request or workspace changed. Close and review again.</p>
					)}
				</Modal>
			)}
			{approve && (
				<Modal
					title="Allow this request?"
					close={() => {
						setRemember(false)
						setApprove(undefined)
					}}
				>
					{pause && <small>{pause}</small>}
					{appMode || !provider || approve !== scope ? (
						<p className="danger">The request or conversation changed. Close and review again.</p>
					) : (
						<>
							{remembered && !allowed && <p>Your previous approval didn’t include conversation history.</p>}
							<p>
								Send this request{history && " with recent messages"} to <b>{provider.description}</b>.
							</p>
							<ProviderDetails provider={provider} />
							<div className="quote">{prompt}</div>
							<HistoryPreview history={history} />
							{app && <small>The model can suggest revising {app.title}. Its code and connected records stay out of this request.</small>}
							{source && input && input.kind !== "compare" && (
								<details>
									<summary>
										Included data · {source.title} v{source.history.length}
									</summary>
									<p style={{ whiteSpace: "pre-wrap" }}>{resourceText(input)}</p>
								</details>
							)}
							<p>
								App generation and revisions require separate approval. Image pixels, side chats and other conversations stay out. The model can request a calculation. {provider.catalog.sandbox}
							</p>
							{saveResult && <p>The next result will stay saved if you delete this conversation.</p>}
							{rememberable && (
								<label>
									<input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />{" "}
									Allow future requests in this conversation for this model, including recent messages, guest
									replies and selected content. Revoke in Settings.
								</label>
							)}
							<button className="primary" disabled={busy || !!pause} onClick={() => run(rememberable && remember ? "remember" : "once")}>
								<ShieldCheck /> {rememberable && remember ? "Allow for this conversation" : "Allow once"}
							</button>
						</>
					)}
				</Modal>
			)}
		</div>
	)
}

export const Examples = function ({ send, busy }: Pick<Panel, "send"> & { busy: boolean }) {
	const [images] = useState(sampleImages)
	const run = function (example: keyof typeof samplePrompts) {
		return send({
			op: "run",
			prompt: samplePrompts[example],
			request: { via: "sample", example },
			images: example === "compare" ? images : undefined,
		})
	}
	return (
		<div className="stack example-block">
			<div className="row between">
				<h2>Try an example</h2>
				<small><CircleCheck /> No sign-in or AI needed</small>
			</div>
			<div className="examples">
				<button disabled={busy} onClick={() => run("list")}>
					<div className="art paper">
						<div>
							<span><Check /><i /></span>
							<span><Circle /><i /></span>
							<span><Circle /><i /></span>
							<span><Circle /><i /></span>
						</div>
					</div>
					<div className="example-copy">
						<b>Organize a list <ArrowUpRight /></b>
						<small>Group groceries by aisle and check off items as you shop.</small>
					</div>
				</button>
				<button disabled={busy} onClick={() => run("compare")}>
					<div className="art split">
						<img src={images[1]} />
						<img src={images[0]} />
						<span><ChevronsLeftRight /></span>
					</div>
					<div className="example-copy">
						<b>Compare images <ArrowUpRight /></b>
						<small>Slide between two pictures and choose your favorite.</small>
					</div>
				</button>
				<button disabled={busy} onClick={() => run("chart")}>
					<div className="art bars">
						{[47, 79, 40, 100, 65].map((v) => (
							<i key={v} style={{ height: v + "%" }} />
						))}
					</div>
					<div className="example-copy">
						<b>Chart a budget <ArrowUpRight /></b>
						<small>Edit monthly expenses and see the chart change.</small>
					</div>
				</button>
			</div>
		</div>
	)
}
