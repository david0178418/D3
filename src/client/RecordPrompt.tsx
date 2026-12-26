import { submitModel, useModelPause } from "./connection"
import { useEffect, useRef, useState } from "react"
import { createPortal } from "react-dom"
import { Bot, ShieldCheck } from "lucide-react"
import { z } from "zod"
import { canEdit, resourceSource } from "../bindings"
import { destination } from "../providers"
import { promptRequest, promptResult, recordInput, type Selection } from "../record-selection"
import { latest, type Application, type Resource, type Workspace } from "../shared"
import { call, RequestDenied } from "./api"
import { PlanUsage } from "./ChatGPT"
import { Modal } from "./Compose"
import { ModelOptions, selectedModel } from "./Providers"

type Props = { item: Application | Resource; w: Workspace; reload: () => Promise<void> }
type Review = { request: z.infer<typeof promptRequest>; input: ReturnType<typeof recordInput> }

const Changes = function ({ selection, input }: { selection: Selection; input: Review["input"] }) {
	return (
		<div className="data-table">
			<table>
				<thead>
					<tr>
						<th>Record</th>
						<th>Change</th>
					</tr>
				</thead>
				<tbody>
					{selection.edits.map(({ operation, record, mutation }) => {
						const before = record && input.records[record - 1]?.values
						return (
							<tr key={operation}>
								<td>
									{before ? (
										<details>
											<summary>
												#{record} · {String(Object.values(before)[0]).slice(0, 60)}
											</summary>
											<pre className="app-payload">{JSON.stringify(before, null, 2)}</pre>
										</details>
									) : (
										"New record"
									)}
								</td>
								<td>
									{mutation.op === "remove" ? (
										<b className="danger">Delete record</b>
									) : (
										Object.entries(mutation.values).map(([key, value]) => (
											<div key={key}>
												<b>{key}</b> · {before && <>{JSON.stringify(before[key])} → </>}
												{JSON.stringify(value)}
											</div>
										))
									)}
								</td>
							</tr>
						)
					})}
				</tbody>
			</table>
		</div>
	)
}

const PromptDialog = function ({ item, w, reload, close }: Props & { close: () => void }) {
	const pause = useModelPause()
	const [prompt, setPrompt] = useState("")
	const [choice, setChoice] = useState("")
	const [edit, setEdit] = useState(false)
	const [review, setReview] = useState<Review>()
	const [answer, setAnswer] = useState<z.infer<typeof promptResult>>()
	const [error, setError] = useState("")
	const [busy, setBusy] = useState(false)
	const [saved, setSaved] = useState(false)
	const running = useRef<AbortController>(undefined)
	useEffect(() => () => running.current?.abort(), [])
	const source = resourceSource(w.items, item.id)
	const writable = canEdit(source)
	const model = selectedModel(w.models, choice)
	const stale =
		review && (review.request.revision !== w.revision || review.request.providerSession !== w.providerSession)
	const selection = answer?.selection
	const reset = function () {
		setReview(undefined)
		setAnswer(undefined)
		setError("")
		setSaved(false)
	}
	const prepare = function () {
		if (!model || !prompt.trim() || (edit && !writable)) return
		setError("")
		setReview({
			request: {
				id: item.id,
				prompt: prompt.trim(),
				model,
				mode: edit ? "edit" : "query",
				revision: w.revision,
				providerSession: w.providerSession,
			},
			input: recordInput(source, prompt.trim()),
		})
	}
	const ask = async function () {
		if (!review || stale || running.current || (edit && !writable)) return
		const controller = new AbortController()
		running.current = controller
		setError("")
		setBusy(true)
		try {
			const result = await submitModel(
				w,
				"/record-prompt",
				review.request,
				AbortSignal.any([controller.signal, AbortSignal.timeout(610_000)]),
			)
			if (!controller.signal.aborted) setAnswer(promptResult.parse(result))
		} catch (e) {
			if (!controller.signal.aborted) {
				setReview(undefined)
				setError(
					e instanceof RequestDenied ? e.message : "No response received. The provider may have processed your request. No records were changed.",
				)
			}
		} finally {
			running.current = undefined
			setBusy(false)
		}
	}
	const apply = async function () {
		if (!selection || busy || !writable || saved) return
		setError("")
		setBusy(true)
		try {
			await call("/record-apply", selection)
			setSaved(true)
		} catch (e) {
			setError(
				e instanceof RequestDenied
					? e.message
					: "Save unconfirmed. Retry these same changes without asking the model again.",
			)
		} finally {
			await reload()
			setBusy(false)
		}
	}
	return (
		<Modal
			title={item.title}
			close={() => {
				if (!busy || !answer) close()
			}}
		>
			{!review ? (
				<>
					<div className="row">
						<div className="compose-modes">
							<button className={edit ? "" : "chosen"} onClick={() => setEdit(false)}>
								Query
							</button>
							<button disabled={!writable} className={edit ? "chosen" : ""} onClick={() => setEdit(true)}>
								Edit
							</button>
						</div>
						<small>{!writable ? "View only" : edit ? "Review changes before saving" : "Read only"}</small>
					</div>
					<textarea
						value={prompt}
						rows={3}
						maxLength={8000}
						onChange={(event) => setPrompt(event.target.value)}
						placeholder={
							edit ? "What should change in these records?" : "Ask about all records, including hidden items…"
						}
					/>
					{pause ? null : w.models.length ? (
						<div className="row controls">
							<Bot />
							<select className="grow" value={model} onChange={(event) => setChoice(event.target.value)}>
								<ModelOptions models={w.models} />
							</select>
							<button
								className="primary"
								disabled={!model || !prompt.trim() || (edit && !writable)}
								onClick={prepare}
							>
								<ShieldCheck /> Review
							</button>
						</div>
					) : (
						<small>Connect a model in Settings → Providers. Manual edits don’t need a model.</small>
					)}
				</>
			) : answer ? (
				<>
					{!selection && <p className="message">{answer.reply}</p>}
					{selection ? (
						<>
							<b>
								{saved ? "Saved on this desktop" : "Proposed changes"} · {selection.edits.length}
							</b>
							<Changes selection={selection} input={review.input} />
							{!saved && !writable && <p className="danger">This resource is now read-only.</p>}
							{!saved && writable && (
								<small>
									Nothing saved yet. Review within 15 minutes. Only these changes will be applied.
								</small>
							)}
						</>
					) : (
						<small>No records changed.</small>
					)}
					<div className="row">
						{selection && !saved && writable && (
							<button disabled={busy || !!pause} className="primary" onClick={apply}>
								{busy ? "Saving…" : "Apply changes"}
							</button>
						)}
						<button disabled={busy} onClick={reset}>
							Back to prompt
						</button>
						<button disabled={busy} onClick={close}>
							{selection && !saved ? "Cancel" : "Done"}
						</button>
					</div>
				</>
			) : busy ? (
				<div className="row">
					<span className="spin" />
					<span className="grow">Asking {review.request.model}…</span>
					<button onClick={close}>Stop</button>
				</div>
			) : (
				<>
					<p>
						Send this request and all {review.input.records.length} current records, including hidden items,
						to <b>{destination(review.request.model)}</b>.
					</p>
					<PlanUsage w={w} model={review.request.model} />
					<div className="quote">{review.request.prompt}</div>
					<details>
						<summary>Review fields and records</summary>
						<pre className="app-payload">{JSON.stringify(review.input, null, 2)}</pre>
					</details>
					<small>
						No conversation, history or other resources are included.{" "}
						{edit ? "You’ll review proposed edits before saving." : "This query can’t edit records."}
					</small>
					{stale && <p className="danger">The workspace or provider changed. Go back and review again.</p>}
					<div className="row">
						<button className="primary" disabled={!!pause || stale} onClick={ask}>
							<ShieldCheck /> Allow once
						</button>
						<button onClick={reset}>Back</button>
						<button onClick={close}>Cancel</button>
					</div>
				</>
			)}
			{pause && <small>{pause}</small>}
			{error && <p className="danger">{error}</p>}
		</Modal>
	)
}

export const RecordPrompt = function (props: Props) {
	const [open, setOpen] = useState(false)
	const { item } = props
	if (
		item.kind === "resource"
			? item.temporary || latest(item).kind === "compare"
			: item.personalFor || item.temporary || !item.data
	)
		return null
	return (
		<>
			<button className="record-prompt" onClick={() => setOpen(true)}>
				<Bot /> Ask records
			</button>
			{open && createPortal(<PromptDialog {...props} close={() => setOpen(false)} />, document.body)}
		</>
	)
}
