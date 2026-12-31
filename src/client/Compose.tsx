import { starterGuidance } from "../designs"
import { currentContexts } from "../request-context"
import { RequestSteps } from "./RequestSteps"
import { useAskContext } from "./AskContext"
import { Audience } from "./AppIcons"
import { OfflineContext, useModelPause } from "./connection"
import { isCloud } from "../providers"
import { ProviderDetails, useAI } from "./RemoteAI"
import { createContext, useContext, useState, type Dispatch, type ReactNode, type Ref, type SetStateAction } from "react"
import {
	ArrowUp, ChevronDown,
	Globe, MessagesSquare, Monitor, Paperclip, PanelsTopLeft, ShieldCheck, X,
} from "lucide-react"
import type { Reference } from "../applications"
import { canBind } from "../bindings"
import { reviewedHistory } from "../conversation"
import type { Application, DataResource, Task, Workspace } from "../shared"
import { readFiles, fileReview, SavedFiles, FileListPreview, type SelectedFile } from "./Attachments"
import { AppInputs, AppReview, type Build } from "./AppCompose"
import { HistoryPreview } from "./HistoryPreview"
import { workspaceKey, type Panel } from "./api"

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
export type DraftContent = {
	text: string
	destination?: string
	attachments?: SelectedFile[]
	loading?: Promise<SelectedFile[]>
	error?: string
}

// The workspace shell keeps the unsent draft through navigation, including provider setup.
// Remember the destination, but resolve it against a fresh catalog. Context,
// provider sessions and approvals stay with the composer.
type DraftContentByItem = Record<string, DraftContent>
export const Drafts = createContext<{
	drafts: DraftContentByItem
	update: Dispatch<SetStateAction<DraftContentByItem>>
} | undefined>(undefined)

const empty: DraftContent = { text: "" }
export const useNewDraft = function (w?: Workspace, itemId?: string) {
	const scope = JSON.stringify([w?.workspaceId ?? w?.desktopId, w?.deviceId, itemId])
	const session = useContext(Drafts)
	const [local, setLocal] = useState({ scope, content: empty })
	if (local.scope !== scope) setLocal({ scope, content: empty })
	const shared = itemId ? session : undefined
	const draft = shared ? shared.drafts[scope] ?? empty : local.scope === scope ? local.content : empty
	const update = function (edit: (previous: DraftContent) => DraftContent) {
		if (!shared) {
			setLocal(current => current.scope === scope ? { scope, content: edit(current.content) } : current)
			return
		}
		shared.update(current => {
			const previous = current[scope] ?? empty
			const next = edit(previous)
			if (previous === next) return current
			if (next !== empty) return { ...current, [scope]: next }
			const { [scope]: removed, ...rest } = current
			return rest
		})
	}
	const change = function (next: Partial<DraftContent>) {
		update(current => ({ ...current, ...next }))
	}
	const attach = async function (files: FileList | null, destination: string) {
		if (!files?.length || draft.loading) return
		const loading = readFiles(files, draft.attachments ?? [])
		change({ loading, destination, error: undefined })
		try {
			const attachments = await loading
			update(current => current.loading === loading ? { ...current, attachments, loading: undefined } : current)
		} catch (error) {
			update(current => current.loading === loading ? { ...current, error: String(error), loading: undefined } : current)
		}
	}
	return {
		...draft,
		change: (text: string, destination = draft.destination) => change({ text, destination }),
		chooseDestination: (destination: string) => change({ destination }),
		setAttachments: (attachments: SelectedFile[]) => change({ attachments, loading: undefined, error: undefined }),
		attach,
		// A late acknowledgement must not clear a newer draft.
		clearSubmitted: () => update(current => current === draft ? empty : current),
	}
}

type Props = Panel & {
	reload: () => Promise<void>
	createApp?: boolean
	newDraft?: ReturnType<typeof useNewDraft>
	app?: Application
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
		content: ReturnType<typeof useNewDraft>
		editor: Ref<HTMLTextAreaElement>
		side: (question: string) => void
	}
}

export const Compose = function ({ w, send, app, personalFor, data, task, busy, draft, newDraft, createApp, reload }: Props) {
	const pause = useModelPause()
	const offline = useContext(OfflineContext)
	const suggestion = draft?.suggestion
	const preparing = !!draft?.preparing
	const canPrepare = suggestion && (!suggestion.revise || suggestion.revise === app?.id)
	const [owner, setOwner] = useState(personalFor)
	const [inputs, setInputs] = useState<Reference[]>(() => {
		const initial = data
		return initial && canBind(initial) ? [{ id: initial.id, name: "source1", access: "read" }] : []
	})
	const [additions, setAdditions] = useState<Reference[]>(draft?.additions ?? [])
	const [review, setReview] = useState<string>()
	const revising = preparing && suggestion?.revise ? app : undefined
	const layout = revising
	const initial = app?.id
	const attached = task ? currentContexts(task) : initial ? [initial] : []
	const appMode = !!data || !!personalFor || preparing
	const localDraft = useNewDraft(w, task || appMode ? undefined : initial)
	const content = newDraft ?? (preparing ? undefined : draft?.content) ?? localDraft
	const { attachments = [], setAttachments, loading, error } = content
	const prompt = draft?.text ?? content.text
	const command = draft && prompt.trim().match(/^\/(?:side|btw)(?:\s+(.*))?$/is)
	const {
		picker, settings, connection, destination, model: selected, provider, available, canConnect, error: hostError, unavailable,
	} = useAI(w, reload, task?.model ?? task?.grant, task?.executionHost ?? task?.grantHost, appMode ? undefined : content)
	const setPrompt = draft?.change ?? ((text: string) => content.change(text, destination))
	const newConversation = !!newDraft && !createApp
	const { controls, appPicker, preview, contexts, apps, blocked } = useAskContext(w, prompt, attached, reload, newConversation)
	const advanced = newConversation && available && !!provider
	const [reviewAsk, setReviewAsk] = useState("")
	const askScope = JSON.stringify([w.revision, contexts, provider?.target, prompt, attachments.map(file => file.key)])
	const historyThrough = task?.messages.length ?? 0
	const history = task && reviewedHistory(task, historyThrough)
	const { files, error: unsupported } = fileReview(w.items, attachments, provider, {
		prompt: prompt.trim(), apps, history, createApp, revisionTarget: contexts[0]?.id,
	})
	const sameProvider = !task || (selected === (task.model ?? task.grant) &&
		provider?.target.desktopId === (task.executionHost ?? task.grantHost ?? w.desktopId))
	const needsReview = !!contexts.length || !!attachments.length || !sameProvider
	const guidanceKey = workspaceKey("review-design-guidance")
	const [reviewGuidance, setReviewGuidance] = useState(() => localStorage.getItem(guidanceKey) === "yes")
	const autoBuild = w.features?.includes("live-build") && provider?.target.desktopId === w.desktopId &&
		!reviewGuidance && !needsReview && !task?.templateDraft && !w.workspaceGuests && !w.audience?.length &&
		!history?.messages.some(m => m.role === "guest")
	const providerSettings = <>
		{settings}
		<ProviderDetails provider={provider} editing={!!settings} />
		{provider && <details>
			<summary>App generation</summary>
			<div className="stack">
				<small>D3 can use the selected provider to choose built-in guidance and build your app.
					These extra calls may incur charges. Ask to start from scratch to skip guidance.</small>
				<label>
					<input type="checkbox" checked={reviewGuidance} onChange={event => {
						setReviewGuidance(event.target.checked)
						localStorage.setItem(guidanceKey, event.target.checked ? "yes" : "no")
					}} /> Review design guidance before building
				</label>
				<small>Review lets you include designs from this workspace. This preference stays on this device.</small>
			</div>
		</details>}
	</>
	const save = async function () {
		const uploads = attachments.flatMap(({ ref }) => "url" in ref ? [ref] : [])
		if (uploads.length && await send({ op: "saveFiles", files: uploads, revision: w.revision }))
			setAttachments(attachments.filter(({ ref }) => "data" in ref))
	}
	const invalid = error || (attachments.length && (appMode || command)
		? "Remove the attachments or send them in the main conversation first." : unsupported)
	const online = isCloud(selected)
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
	const reviewBuild = reviewGuidance || !!request.app || !!request.personalFor || !!request.references.length || !sameProvider
	const approveApp = async function (selectSkills: boolean, designs: string[]) {
		if (pause || busy || (preparing && !canPrepare) || !provider || (reviewBuild && review !== requestScope)) return
		const result = await send({ ...request, selectSkills, designs }, provider.target)
		setReview(undefined)
		if (result) {
			if (!preparing) content.clearSubmitted()
			setAdditions([])
		}
	}
	const run = async function () {
		if (pause || busy || blocked || loading || invalid || appMode || !provider || !prompt.trim()) return
		if (needsReview && reviewAsk !== askScope) return setReviewAsk(askScope)
		const result = await send({
			op: "run",
			autoBuild: autoBuild || undefined,
			task: task?.id,
			prompt,
			attachments: attachments.length ? attachments.map(file => file.ref) : undefined,
			createApp,
			contexts: contexts.length ? contexts : undefined,
			revision: needsReview ? w.revision : undefined,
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
			setReviewAsk("")
		}
	}
	const ask = function () {
		if (busy || loading || invalid || review || !prompt.trim()) return
		if (draft && command) {
			draft.side(command[1] ?? "")
			setPrompt("")
			return
		}
		if (pause || !selected) return
		if (appMode) {
			if (reviewBuild) return setReview(requestScope)
			const { selectSkills, designs } = starterGuidance(prompt)
			return approveApp(selectSkills, designs)
		}
		return run()
	}
	return (
		<div className="stack compose-block">
			{task && <RequestSteps w={w} send={send} reload={reload} task={task} provider={provider}
				reviewBuild={reviewGuidance || !sameProvider} busy={busy} paused={!!pause} />}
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
								<small>You can adjust the request or continue chatting.</small>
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
				{!command && <HistoryPreview history={history} />}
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
				{!!attachments.length && <div className="stack attached-files">
					<FileListPreview files={files} remove={!loading && !busy
						? index => setAttachments(attachments.filter((_, i) => i !== index)) : undefined} />
					<div className="row between">
						{attachments.some(({ ref }) => "url" in ref) && <button disabled={offline || busy || !!loading} onClick={save}>
							Save uploads to Apps without AI
						</button>}
						<button className="plain" disabled={busy || !!loading} onClick={() => setAttachments([])}>Clear files</button>
					</div>
				</div>}
				{invalid && <div className="row">
					<small className="danger">{invalid}</small>
					{error && <button onClick={() => setAttachments(attachments)}>Dismiss</button>}
				</div>}
				<div className="row draft-actions">
					{!appMode && !command && <>
						<label className="button attach" title="Attach files · 12 files, 7 MB total">
							<Paperclip /> {loading ? "Reading…" : "Attach"}
							<input type="file" hidden multiple disabled={busy || !!loading} onChange={e => {
								void content.attach(e.target.files, destination)
								e.target.value = ""
							}} />
						</label>
						{!loading && !busy && <SavedFiles items={w.items} selected={attachments} change={setAttachments} />}
					</>}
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
							disabled={busy || !!loading || !!invalid || !prompt.trim() || (!command && (!!pause || !selected || (!appMode && blocked)))}
							onClick={ask}
						>
							{command ? (
								<><MessagesSquare /> Side chat</>
							) : appMode ? (
								reviewBuild ? <><ShieldCheck /> Review request</> : <><ArrowUp /> Build app</>
							) : (
								<><ArrowUp /> {needsReview ? "Review request" : "Send"}</>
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
				{!sameProvider && <p>The provider or desktop has changed. Check the destination and previous messages.</p>}
				<p>Send this request and its context to <b>{provider?.description}</b>.
					{!!contexts.length && " Included entries can contain hidden information. Changes need separate approval."}</p>
				<div className="quote">{prompt}</div>
				<ProviderDetails provider={provider} />
				<HistoryPreview history={history} />
				{preview}
				{!!files.length && <>
					<FileListPreview files={files} />
					<p>Send the full contents of these files once. New files are saved in Apps and can be seen by workspace guests.
						Future requests include conversation text only unless you attach files again.</p>
				</>}
				<Audience w={w} />
				{askScope !== reviewAsk && <p className="danger">This request changed. Close and review again.</p>}
				<button className="primary" disabled={busy || !!pause || !!invalid || askScope !== reviewAsk} onClick={run}>Send request</button>
			</Modal>}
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
