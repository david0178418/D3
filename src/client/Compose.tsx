import { useModelPause } from "./connection"
import { isCloud } from "../providers"
import { ProviderDetails, useAI } from "./RemoteAI"
import { useState, type ReactNode, type Ref } from "react"
import { ArrowUp, Bot, ImagePlus, MessagesSquare, PanelsTopLeft, ShieldCheck, X } from "lucide-react"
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
} from "../shared"
import { AppInputs, AppReview, type Build } from "./AppCompose"
import { HistoryPreview } from "./HistoryPreview"
import { type Panel } from "./api"
import { sampleImages } from "./samples"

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

type Props = Panel & {
	reload: () => Promise<void>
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
		editor: Ref<HTMLTextAreaElement>
		side: (question: string) => void
	}
}

export const Compose = function ({ w, send, source, app, personalFor, data, task, busy, draft, reload }: Props) {
	const pause = useModelPause()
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
	const [localPrompt, setLocalPrompt] = useState("")
	const prompt = draft?.text ?? localPrompt
	const setPrompt = draft?.change ?? setLocalPrompt
	const command = draft && prompt.trim().match(/^\/(?:side|btw)(?:\s+(.*))?$/is)
	const { picker, model: selected, provider, available } = useAI(
		w, task?.model ?? task?.grant, task?.executionHost ?? task?.grantHost,
	)
	const [images, setImages] = useState<[string, string]>()
	const [error, setError] = useState("")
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
			if (!preparing) setPrompt("")
			setAdditions([])
		}
	}
	const run = async function (permission: "once" | "remember" | "granted") {
		if (pause || busy || appMode || !provider || !prompt.trim()) return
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
			setImages(undefined)
			setPrompt("")
			setRemember(false)
			setSaveResult(false)
		}
	}
	const ask = function () {
		if (busy || review || approve || !prompt.trim()) return
		if (draft && command) {
			draft.side(command[1] ?? "")
			setPrompt("")
			return
		}
		if (pause || !selected) return
		if (appMode) return setReview(requestScope)
		if (allowed) return run("granted")
		setApprove(scope)
	}
	return (
		<div className="stack">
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
						Using {context.title} · v{context.history.length}
					</div>
				)}
				{allowed && <HistoryPreview history={history} />}
				<textarea
					ref={draft?.editor}
					readOnly={!!approve || !!review}
					rows={3}
					maxLength={8000}
					value={prompt}
					placeholder={
						!revising && owner
							? "Describe a view, such as a board grouped by category…"
							: revising
								? "What would you like to change about this view?"
								: appMode
									? "Describe an app and how you want to use it…"
									: task
										? "Continue this task…"
										: "What would you like to work on?"
					}
					onChange={(e) => setPrompt(e.target.value)}
					onKeyDown={(e) => {
						if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) void ask()
					}}
				/>
				<ProviderDetails provider={provider} />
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
				<div className="row">
					{!appMode && (
						<label className="button">
							<ImagePlus /> Two images
							<input
								type="file"
								hidden
								multiple
								accept="image/jpeg,image/png,image/webp"
								onChange={async (e) => {
									const input = e.target
									try {
										setError("")
										setImages(await readImages(input.files))
									} catch (e) {
										setError(String(e))
									} finally {
										input.value = ""
									}
								}}
							/>
						</label>
					)}
					<div className="row model">
						<Bot />
						{picker}
					</div>
					<button
						className="primary submit"
						disabled={busy || (!!pause && !command) || !prompt.trim() || (!selected && !command)}
						onClick={ask}
					>
						{command ? (
							<>
								<MessagesSquare /> Side chat
							</>
						) : appMode ? (
							<>
								<ShieldCheck /> Review request
							</>
						) : (
							<>
								<ArrowUp /> Send
							</>
						)}
					</button>
				</div>
			</div>
			{!appMode && selected && (
				<label className="muted">
					<input type="checkbox" checked={saveResult} onChange={(e) => setSaveResult(e.target.checked)} />{" "}
					Save the next result to Resources
				</label>
			)}
			{pause && <small>{pause}</small>}
			{!pause && !available && (
				<small>
					Try the examples without a model. For custom requests, open Settings → Providers.
				</small>
			)}
			{allowed && (
				<small>
					Allowed for this task · request, recent messages and selected content to local Ollama{" "}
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
							prompt: images ? "Use this comparison with a new pair." : "Open this resource in a new task.",
							images,
							request: { via: "reuse" },
						})
					}
				>
					{input?.kind === "compare" && images
						? "Compare new pair without AI"
						: "Start with this resource without AI"}
				</button>
			)}
			{review && (
				<Modal
					title={
						revising ? "Review revision" : request.personalFor ? "Review new view" : "Review new resource"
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
								App generation and revisions require separate approval. Image pixels, side chats and other tasks stay out. The model can request a calculation. {provider.catalog.sandbox}
							</p>
							{rememberable && (
								<label>
									<input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />{" "}
									Allow future conversation requests in this task for this model, including recent messages, guest
									replies and selected content. Revoke in Settings.
								</label>
							)}
							<button className="primary" disabled={busy || !!pause} onClick={() => run(rememberable && remember ? "remember" : "once")}>
								<ShieldCheck /> {rememberable && remember ? "Allow for this task" : "Allow once"}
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
		<div className="stack">
			<div className="row between">
				<h2>Try an example</h2>
				<small>No model needed</small>
			</div>
			<div className="examples">
				<button disabled={busy} onClick={() => run("compare")}>
					<div className="art">
						<img src={images[1]} />
						<img src={images[0]} />
						<i />
					</div>
					<b>Compare images</b>
					<small>Slide, choose and share</small>
				</button>
				<button disabled={busy} onClick={() => run("list")}>
					<div className="art paper">
						<div>
							✓　
							<span /> <br />
							○　
							<span />
							<br />
							○　
							<span />
						</div>
					</div>
					<b>Organize a list</b>
					<small>Correct a group and keep it</small>
				</button>
				<button disabled={busy} onClick={() => run("chart")}>
					<div className="art bars">
						{[48, 72, 38, 92, 61].map((v) => (
							<i key={v} style={{ height: v + "%" }} />
						))}
					</div>
					<b>Chart a budget</b>
					<small>Review monthly spending</small>
				</button>
			</div>
		</div>
	)
}
