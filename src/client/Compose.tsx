import { currentContexts } from "../request-context"
import { RequestSteps } from "./RequestSteps"
import { useAskContext } from "./AskContext"
import { Audience } from "./AppIcons"
import { OfflineContext, useModelPause } from "./connection"
import { isCloud } from "../providers"
import { ProviderDetails, useAI } from "./RemoteAI"
import { useContext, useState, type ReactNode, type Ref } from "react"
import {
	ArrowUp, ArrowUpRight, Check, ChevronDown, ChevronsLeftRight, Circle, CircleCheck,
	Globe, ImagePlus, MessagesSquare, Monitor, Paperclip, PanelsTopLeft, ShieldCheck, X,
} from "lucide-react"
import type { Reference } from "../applications"
import { canBind } from "../bindings"
import { reviewedHistory } from "../conversation"
import {
	imageSchema,
	latest,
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
	destination?: string
	images?: [string, string]
	loading?: Promise<[string, string]>
	error?: string
}

// The workspace shell keeps the unsent draft through navigation, including provider setup.
// Remember the destination, but resolve it against a fresh catalog. Context,
// provider sessions and approvals stay with the composer.
const appDrafts = new Map<string, DraftContent>()
export const useNewDraft = function (w?: Workspace, viewId?: string) {
	const scope = JSON.stringify([w?.workspaceId ?? w?.desktopId, w?.deviceId, viewId])
	const [draft, setDraft] = useState<DraftContent & { scope: string }>(() => ({ scope, text: "", ...viewId ? appDrafts.get(scope) : {} }))
	if (draft.scope !== scope) setDraft({ scope, text: "", ...viewId ? appDrafts.get(scope) : {} })
	const change = function (next: Partial<DraftContent>) {
		if (viewId) appDrafts.set(scope, { ...appDrafts.get(scope) ?? draft, ...next })
		setDraft((current) => current.scope === scope ? { ...current, ...next } : current)
	}
	const attach = async function (files: FileList | null, destination: string) {
		const loading = readImages(files)
		change({ loading, destination, error: undefined })
		try {
			const images = await loading
			const saved = appDrafts.get(scope)
			if (saved?.loading === loading) appDrafts.set(scope, { ...saved, images, loading: undefined })
			setDraft(current => current.loading === loading ? { ...current, images, loading: undefined } : current)
		} catch (error) {
			const saved = appDrafts.get(scope)
			if (saved?.loading === loading) appDrafts.set(scope, { ...saved, loading: undefined, error: String(error) })
			setDraft(current => current.loading === loading ? { ...current, error: String(error), loading: undefined } : current)
		}
	}
	return {
		...draft,
		change: (text: string, destination: string) => change({ text, destination }),
		chooseDestination: (destination: string) => change({ destination }),
		setImages: (images?: [string, string]) => change({ images, loading: undefined, error: undefined }),
		attach,
		// The owner may have started a new draft before the desktop acknowledged the submitted one.
		clearSubmitted: () => {
			if (viewId && appDrafts.get(scope)?.text === draft.text) appDrafts.delete(scope)
			setDraft(current => current === draft ? { scope, text: "" } : current)
		},
	}
}

type Props = Panel & {
	reload: () => Promise<void>
	createApp?: boolean
	newDraft?: ReturnType<typeof useNewDraft>
	source?: Resource
	app?: Application | Resource
	personalFor?: string
	data?: DataResource
	task?: Task
	busy: boolean
	draft?: {
		suggestion?: Task["messages"][number]["appSuggestion"]
		additions?: Reference[]
		preparing: boolean
		prepare: (active: boolean) => void
		text: string
		change: (text: string) => void
		clearSubmitted: () => void
		editor: Ref<HTMLTextAreaElement>
		side: (question: string) => void
	}
}

export const Compose = function ({ w, send, source, app, personalFor, data, task, busy, draft, newDraft, createApp, reload }: Props) {
	const pause = useModelPause()
	const offline = useContext(OfflineContext)
	const suggestion = draft?.suggestion
	const preparing = !!draft?.preparing
	const canPrepare = suggestion && (!suggestion.revise || suggestion.revise === app?.id)
	const [owner, setOwner] = useState(personalFor)
	const [inputs, setInputs] = useState<Reference[]>(() => {
		const initial = data ?? (personalFor || task ? undefined : source)
		return initial && canBind(initial) ? [{ id: initial.id, name: "source1", access: "read" }] : []
	})
	const [additions, setAdditions] = useState<Reference[]>(draft?.additions ?? [])
	const [review, setReview] = useState<string>()
	const revising = preparing && suggestion?.revise ? app : undefined
	const layout = revising?.kind === "application" ? revising : undefined
	const initial = (app ?? source)?.id
	const attached = task ? currentContexts(task) : initial ? [initial] : []
	const appMode = !!data || !!personalFor || preparing
	const localDraft = useNewDraft(w, task || appMode ? undefined : initial)
	const content = newDraft ?? localDraft
	const { images, setImages, loading, error } = content
	const prompt = draft?.text ?? content.text
	const command = draft && prompt.trim().match(/^\/(?:side|btw)(?:\s+(.*))?$/is)
	const {
		picker, settings, connection, destination, model: selected, provider, available, canConnect, error: hostError, unavailable,
	} = useAI(w, reload, task?.model ?? task?.grant, task?.executionHost ?? task?.grantHost, newDraft ?? (!task && !appMode ? localDraft : undefined))
	const setPrompt = draft?.change ?? ((text: string) => content.change(text, destination))
	const newConversation = !!newDraft && !createApp
	const { controls, appPicker, preview, contexts, blocked } = useAskContext(w, prompt, attached, reload, newConversation)
	const advanced = newConversation && available && !!provider
	const providerSettings = <>
		{settings}
		<ProviderDetails provider={provider} editing={!!settings} />
	</>
	const [reviewAsk, setReviewAsk] = useState("")
	const askScope = JSON.stringify([w.revision, contexts, provider?.target, prompt, images])
	const online = isCloud(selected)
	const historyThrough = task?.messages.length ?? 0
	const history = task && reviewedHistory(task, historyThrough)
	const input = source ? latest(source) : undefined
	const request: Build = {
		op: "build",
		historyThrough,
		prompt,
		model: selected,
		task: task?.id,
		app: revising?.id,
		personalFor: revising ? layout?.personalFor : owner,
		revision: w.revision,
		references: revising ? [...(layout?.bindings ?? []), ...additions] : inputs,
	}
	const requestScope = JSON.stringify([request, provider?.target])
	const approveApp = async function (selectSkills: boolean, designs: string[]) {
		if (pause || (preparing && !canPrepare) || !provider || review !== requestScope) return
		const result = await send({ ...request, selectSkills, designs }, provider.target)
		setReview(undefined)
		if (result) {
			if (!preparing) content.clearSubmitted()
			setAdditions([])
		}
	}
	const run = async function () {
		if (pause || busy || blocked || loading || appMode || !provider || !prompt.trim()) return
		if (contexts.length && reviewAsk !== askScope) return setReviewAsk(askScope)
		const result = await send({
			op: "run",
			task: task?.id,
			prompt,
			images,
			createApp,
			contexts: contexts.length ? contexts : undefined,
			revision: contexts.length ? w.revision : undefined,
			request: online
				? {
						via: "cloud",
						providerSession: provider.target.providerSession,
						historyThrough,
						model: selected,
						permission: "once",
					}
				: { via: "ollama", historyThrough, model: selected, permission: "once" },
		}, provider.target)
		if (result) {
			content.clearSubmitted()
			draft?.clearSubmitted()
			setReviewAsk("")
		}
	}
	const ask = function () {
		if (busy || loading || review || !prompt.trim()) return
		if (draft && command) {
			draft.side(command[1] ?? "")
			setPrompt("")
			return
		}
		if (pause || !selected) return
		if (appMode) return setReview(requestScope)
		return run()
	}
	return (
		<div className="stack compose-block">
			{task && <RequestSteps w={w} send={send} reload={reload} task={task} provider={provider} busy={busy} paused={!!pause} />}
			{!command && <Audience w={w} />}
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
				{!appMode && !command && controls}
				{!appMode && !command && <HistoryPreview history={history} />}
				<textarea
					ref={draft?.editor}
					readOnly={!!review}
					rows={newDraft ? 2 : 3}
					maxLength={8000}
					value={prompt}
					placeholder={createApp ? "Describe the app you want…" :
						!revising && owner
							? "Describe a view, such as a board grouped by category…"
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
						<label className="button attach" title="Choose exactly two images to compare">
							{newConversation ? <Paperclip /> : <ImagePlus />}
							{loading ? "Reading images…" : images ? "Replace images" : newConversation ? "Attach" : "Attach two images"}
							<input
								type="file"
								hidden
								multiple
								accept="image/jpeg,image/png,image/webp"
								onChange={(e) => {
									void content.attach(e.target.files, destination)
									e.target.value = ""
								}}
							/>
						</label>
					)}
					{newConversation && appPicker}
					{!command && available && !advanced && (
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
							disabled={busy || !!loading || !prompt.trim() || (!command && (!!pause || !selected || (!appMode && blocked)))}
							onClick={ask}
						>
							{command ? (
								<><MessagesSquare /> Side chat</>
							) : appMode ? (
								<><ShieldCheck /> Review request</>
							) : (
								<><ArrowUp /> {contexts.length ? "Review request" : "Send"}</>
							)}
						</button>
					)}
				</div>
			</div>
			{!command && (advanced ? (
				<details className="conversation-advanced">
					<summary>Advanced</summary>
					<div className="stack">
						{picker}
						{providerSettings}
					</div>
				</details>
			) : providerSettings)}
			{pause && <small>{pause}</small>}
			{!offline && !canConnect && <small>Update the connected desktop to choose an AI provider.</small>}
			{canConnect && !available && unavailable && <small>The selected AI provider is unavailable.</small>}
			{hostError && <small>Couldn’t check other desktops. D3 will check again.</small>}
			{!command && connection}
			{reviewAsk && <Modal title="Review request" close={() => setReviewAsk("")}>
				<p>Send this request and the selected app context to <b>{provider?.description}</b>.
					Included entries can contain hidden information. Changes need separate approval.</p>
				<div className="quote">{prompt}</div>
				<ProviderDetails provider={provider} />
				<HistoryPreview history={history} />
				{preview}
				<Audience w={w} />
				{askScope !== reviewAsk && <p className="danger">This request changed. Close and review again.</p>}
				<button className="primary" disabled={busy || !!pause || askScope !== reviewAsk} onClick={run}>Allow once</button>
			</Modal>}
			{!appMode && source && !task && input?.kind === "compare" && images && (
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
						revising ? "Review revision" : request.personalFor ? "Review new view" : "Review new app"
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
