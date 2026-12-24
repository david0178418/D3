import { useEffect, useRef, useState, type ReactNode } from "react"
import { flushSync } from "react-dom"
import type { AppInput, AppRow, Mutation, Program, ViewPath } from "../applications"
import { AuthError, call, RecordConflict, RequestDenied } from "./api"
import { readInputs } from "../grants"
import type { Workspace } from "../shared"
import { enqueueMutation, hasCopy, isLocal } from "./offline"
import { pruneExpired } from "./expiration"
import { Isolated } from "./Isolated"
import { inputsSchema, subscribe, type Invitation } from "./subscriptions"

type FrameProps = {
	workspace?: Workspace
	path: ViewPath
	guest?: Invitation
	preview?: boolean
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
			{"render" in props ? props.render(inputs, mutate) : (
				<Isolated program={props.program} inputs={inputs} mutate={mutate} onClosed={props.onClosed} />
			)}
			{failure && <p className="danger">{failure}</p>}
		</>
	)
}

export const Runtime = function (props: FrameProps) {
	const { workspace } = props
	if (!props.guest && workspace && !workspace.desktop && hasCopy(workspace) &&
		(isLocal(workspace) || navigator.serviceWorker?.controller))
		return <LocalRuntime {...props} workspace={workspace} />
	return <ConnectedRuntime {...props} />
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
	if (error) return <p className="danger">{error}</p>
	const connection = offline && <p className="danger">Desktop unreachable · reconnecting…</p>
	if (!inputs) return connection || <small>Opening application…</small>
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
			{"render" in props ? (
				props.render(inputs, mutate)
			) : (
				<Isolated program={props.program} inputs={inputs} mutate={mutate} onClosed={changeClosed} />
			)}
			{status && <small>{status}</small>}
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
