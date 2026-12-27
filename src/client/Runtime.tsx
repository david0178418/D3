import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react"
import { flushSync } from "react-dom"
import type { AppInput, AppRow, Mutation, Program, ViewPath } from "../applications"
import { AuthError, call, RecordConflict, RequestDenied } from "./api"
import { readInputs } from "../grants"
import type { Item, Workspace } from "../shared"
import type { ViewRef } from "../resource-views"
import { enqueueMutation, hasCopy, isLocal } from "./offline"
import { pruneExpired } from "./expiration"
import { Isolated, type EmbedOptions } from "./Isolated"
import { childFrame, ResourcePicker } from "./Composition"
import { inputsSchema, subscribe, type Invitation } from "./subscriptions"

type FrameProps = EmbedOptions & {
	workspace?: Workspace
	path: ViewPath
	guest?: Invitation
	preview?: boolean
	previewItems?: Item[]
	onClosed?: (closed: boolean) => void
	reload?: () => Promise<void>
} & (
	| { program: Program }
	| { render: (inputs: AppInput[], mutate: (mutation: Mutation) => Promise<void>) => ReactNode }
)
type Decision = {
	mutation: Mutation
	latest?: AppRow
	conflict: boolean
	resolve: (retry: boolean) => void
}

const Ancestors = createContext<string[]>([])
const Content = function ({
	frame,
	inputs,
	mutate,
	onClosed = frame.onClosed,
}: {
	frame: FrameProps
	inputs: AppInput[]
	mutate: (mutation: Mutation) => Promise<void>
	onClosed?: (closed: boolean) => void
}) {
	const chain = useContext(Ancestors)
	if ("render" in frame) return frame.render(inputs, mutate)
	const { program, embedded, renderEmbed, legacy, workspace, path, preview, previewItems, reload } = frame
	const props = { inputs, mutate, onClosed, program, embedded, renderEmbed, legacy, picker: frame.picker }
	const parent = workspace?.items.find((item) => item.id === path.at(-1)?.id)
	if (!workspace || frame.guest || parent?.kind !== "application") return <Isolated {...props} />

	const context = { parent, items: workspace.items }
	const embed = function (target: ViewRef | string, stacked = false) {
		const child = childFrame(context, path, target, stacked)
		if (!child) return <p className="danger">This item is unavailable</p>
		return (
			<section className={stacked ? "nested-app stack" : "embed-view"}>
				<small className="embed-title" title={child.title}>
					{child.title}
				</small>
				{child.offline && <small className="danger">Connection error · using local copy</small>}
				<Runtime
					key={child.key}
					workspace={workspace}
					path={child.path}
					preview={preview}
					previewItems={previewItems}
					program={child.program}
					reload={reload}
					embedded={!stacked}
				/>
			</section>
		)
	}
	return (
		<Isolated
			{...props}
			picker={
				preview ? undefined : (choose) => (
					<ResourcePicker
						{...context}
						ancestors={chain}
						choose={choose}
						index={workspace.index}
						reload={reload}
					/>
				)
			}
			legacy={parent.bindings.filter((b) => b.access === "view").map((b) => b.name)}
			renderEmbed={embed}
		/>
	)
}

// Project every local view from the same workspace transaction. A live
// /changes response would overwrite optimistic rows until acknowledgement.
const LocalRuntime = function (props: FrameProps & { workspace: Workspace }) {
	const { workspace, path, preview } = props
	const [failure, setFailure] = useState("")
	const queue = useRef(Promise.resolve())
	let inputs: AppInput[]
	try {
		inputs = readInputs(pruneExpired(workspace).items, path)
		if (preview) inputs = inputs.map(input => ({ ...input, writable: false }))
	} catch (error) {
		return <p className="danger">{error instanceof Error ? error.message : "View unavailable."}</p>
	}
	const missing = inputs.filter(input => input.error)
	if (missing.length) return (
		<p className="danger">
			{missing.map(input => input.name).join(", ")} unavailable · reconnect to check access.
		</p>
	)
	const mutate = function (mutation: Mutation) {
		const result = queue.current.then(async () => {
			if (preview || !inputs.some(i => i.name === mutation.name && i.writable))
				throw Error("This input is read-only.")
			await enqueueMutation(workspace, path, mutation)
			setFailure("")
		})
		queue.current = result.catch(error => {
			setFailure(error instanceof Error ? error.message : "Change not saved.")
		})
		return result
	}
	return (
		<>
			<Content
				key={JSON.stringify(inputs.map((input) => [input.name, input.writable]))}
				frame={props}
				inputs={inputs}
				mutate={mutate}
			/>
			{failure && <p className="danger">{failure}</p>}
		</>
	)
}

export const Runtime = function (props: FrameProps) {
	const { workspace } = props
	const chain = useContext(Ancestors)
	const id = props.path.at(-1)?.id
	if (!id || chain.includes(id) || chain.length >= 6)
		return <p className="danger">This item is unavailable · circular or too deeply nested</p>
	// A proposed revision can include bindings that are not live yet.
	// Project them locally and retain read-only mode through every embed.
	const owner = !props.guest && workspace
	const local =
		owner && !owner.desktop && hasCopy(owner) && (isLocal(owner) || navigator.serviceWorker?.controller)
	const projection =
		owner && props.preview && props.previewItems ? { ...owner, items: props.previewItems } : local && owner
	return (
		<Ancestors.Provider value={[...chain, id]}>
			{projection ? <LocalRuntime {...props} workspace={projection} /> : <ConnectedRuntime {...props} />}
		</Ancestors.Provider>
	)
}

const ConnectedRuntime = function (props: FrameProps) {
	// Parent keys include invitation, code version and binding scope.
	const [{ path, guest, preview }] = useState(props)
	const [inputs, setInputs] = useState<AppInput[]>()
	const [error, setError] = useState("")
	const [offline, setOffline] = useState(false)
	const [closed, setClosed] = useState(false)
	const [status, setStatus] = useState("")
	const [decision, setDecision] = useState<Decision>()
	const active = useRef<ReturnType<typeof subscribe> | undefined>(undefined)
	const pending = useRef<Decision | undefined>(undefined)
	const deliveries = useRef(0)
	const queue = useRef(Promise.resolve())

	useEffect(() => {
		if (closed) return
		const channel = subscribe(guest, {
			path,
			seen: "",
			connection: setOffline,
			receive(data, failure) {
				deliveries.current++
				setError(failure ?? "")
				setInputs(preview ? data?.map((input) => ({ ...input, writable: false })) : data)
				if (failure) pending.current?.resolve(false)
			},
		})
		active.current = channel
		return () => {
			active.current = undefined
			channel.close()
			pending.current?.resolve(false)
		}
	}, [path, guest, preview, closed])

	const endpoint = guest ? "/guest/application" : "/application"
	const submit = async function (initial: Mutation, channel: ReturnType<typeof subscribe>) {
		let mutation = initial
		let operation = crypto.randomUUID()
		let retried = false
		while (active.current === channel) {
			setStatus("Saving…")
			let latest: AppRow | undefined
			let conflict = false
			try {
				let before = deliveries.current
				let response: unknown
				try {
					response = await call(endpoint, { ...guest, path, write: { operation, mutation } })
				} catch (error) {
					if (!(error instanceof RecordConflict)) throw error
					conflict = true
				}
				// A later commit may already have arrived through the subscription
				// while our reply was in transit. Never publish that older snapshot.
				while (active.current === channel && (response === undefined || before !== deliveries.current)) {
					before = deliveries.current
					response = await call(endpoint, { ...guest, path })
					if (response === undefined) throw Error("Missing application data.")
				}
				if (active.current !== channel) return
				const data = inputsSchema.parse(response)
				channel.refresh()
				flushSync(() => setInputs(data))
				if (!conflict) {
					setStatus("Saved")
					void props.reload?.()
					return
				}
				if (mutation.op !== "insert") {
					const { id, name } = mutation
					latest = data.find((i) => i.name === name)?.rows.find((r) => r.id === id)
				}
			} catch (e) {
				if (active.current !== channel) return
				if (e instanceof RequestDenied || e instanceof AuthError) throw e
				// The host may already have committed. Preserve both the intent
				// and its operation ID through automatic and manual retries.
				if (!retried) {
					retried = true
					continue
				}
				conflict = false
			}
			setStatus("")
			const retry = await new Promise<boolean>((resolve) => {
				pending.current = { mutation, latest, conflict, resolve }
				setDecision(pending.current)
			})
			pending.current = undefined
			setDecision(undefined)
			if (!retry)
				throw Error(conflict ? "Latest version kept." : "Change unconfirmed. Check before submitting again.")
			if (latest && mutation.op !== "insert") {
				mutation = { ...mutation, version: latest.version }
				operation = crypto.randomUUID()
			}
		}
	}
	const mutate = async function (mutation: Mutation) {
		const channel = active.current
		if (!channel || preview) throw Error("Saving unavailable.")
		const result = queue.current.then(() => submit(mutation, channel))
		queue.current = result.catch((e) => {
			if (active.current === channel) setStatus(e instanceof Error ? e.message : "Change failed.")
		})
		return result
	}
	const changeClosed = function (value: boolean) {
		if (!value) setInputs(undefined)
		setClosed(value)
		props.onClosed?.(value)
	}
	if (error) return <p className="danger">{props.embedded ? "This item is unavailable" : error}</p>
	const connection = offline && (
		<p className="danger">{props.embedded ? "Connection error" : "Desktop unreachable"} · reconnecting…</p>
	)
	if (!inputs) return connection || <small>Opening app…</small>
	return (
		<>
			{connection}
			{inputs.map(
				(i) =>
					i.error && (
						<p className="danger" key={i.name}>
							{i.name} · {i.error}
						</p>
					),
			)}
			<Content
				key={JSON.stringify(inputs.map((input) => [input.name, input.writable, !!input.error]))}
				frame={props}
				inputs={inputs}
				mutate={mutate}
				onClosed={changeClosed}
			/>
			{status && !(props.embedded && status === "Saved") && <small>{status}</small>}
			{decision && (
				<section className="card stack">
					<strong>{decision.conflict ? "Conflict · this record changed" : "Save not confirmed"}</strong>
					{decision.conflict && (
						<div>Latest · {decision.latest ? JSON.stringify(decision.latest.values) : "Record removed"}</div>
					)}
					<pre className="app-payload">
						Your change ·{" "}
						{decision.mutation.op === "remove" ? "Delete record" : JSON.stringify(decision.mutation.values)}
					</pre>
					<div className="row controls">
						<button onClick={() => decision.resolve(false)}>
							{decision.conflict ? "Keep latest" : "Stop retrying"}
						</button>
						{(!decision.conflict || decision.latest) && (
							<button onClick={() => decision.resolve(true)}>
								{decision.conflict ? "Apply my change" : "Retry save"}
							</button>
						)}
					</div>
				</section>
			)}
		</>
	)
}
