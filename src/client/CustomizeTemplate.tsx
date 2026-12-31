import { useState } from "react"
import { isCloud } from "../providers"
import type { Task } from "../shared"
import { starterTemplates } from "../template-starters"
import type { TemplateDraft } from "../templates"
import { reviewedHistory } from "../conversation"
import { type Panel } from "./api"
import { Modal } from "./Compose"
import { HistoryPreview } from "./HistoryPreview"
import { useModelPause } from "./connection"
import { ProviderDetails, useAI } from "./RemoteAI"

type Props = Panel & { task?: Task; draft: TemplateDraft; busy: boolean; reload: () => Promise<void> }

export const CustomizeTemplate = function ({ task, draft, w, busy, reload, send }: Props) {
	const pause = useModelPause()
	const [prompt, change] = useState("")
	const [review, setReview] = useState("")
	const { provider, model, picker, available, settings, connection } = useAI(w, reload, task?.model, task?.executionHost)
	const historyThrough = task?.messages.length ?? 0
	const contents = { design: draft.design, examples: draft.examples, entries: draft.entries }
	const scope = JSON.stringify([w.revision, provider?.target, contents, prompt, historyThrough])
	const starter = starterTemplates.find(template => template.id === draft.source?.id)
	const needsReview = !!task || !starter || !!draft.entries.length ||
		JSON.stringify(contents) !== JSON.stringify({ design: starter.design, examples: starter.examples, entries: [] })
	const submit = async function () {
		if (!provider || busy || pause || (needsReview && scope !== review)) return
		const result = await send({
			op: "run", task: task?.id, prompt, templateDraft: draft, revision: w.revision,
			request: isCloud(model)
				? { via: "cloud", permission: "once", model, providerSession: provider.target.providerSession, historyThrough }
				: { via: "ollama", permission: "once", model, historyThrough },
		}, provider.target)
		setReview("")
		if (result) change("")
	}
	return <section className="stack template-ask">
		{task?.previousDraft && <button disabled={busy} onClick={() => send({
			op: "undoTemplate", task: task.id, revision: w.revision,
		})}>Discard last revision</button>}
		<b>What would you change?</b>
		<div className="row controls">
			{draft.design.prompts.map((text, i) => <button key={i} onClick={() => change(text)}>{text}</button>)}
		</div>
		<textarea rows={2} maxLength={8000} value={prompt} onChange={event => change(event.target.value)}
			placeholder="Describe a change or what you’d like to start with…" />
		{pause && <small>{pause}</small>}
		{available && <div className="row controls">
			{picker}
			<button className="primary" disabled={!provider || busy || !!pause || !prompt.trim()}
				onClick={() => needsReview ? setReview(scope) : submit()}>{needsReview ? "Review draft" : "Ask D3"}</button>
		</div>}
		{settings}
		{connection}
		{review && <Modal title="Review private request" close={() => setReview("")}>
			<p>Send this request, draft code, fields and entries to {provider?.description} for one revision.
				Only you can see the draft in D3.</p>
			<ProviderDetails provider={provider} />
			<div className="quote">{prompt}</div>
			<HistoryPreview history={task && reviewedHistory(task, historyThrough)} />
			<details>
				<summary>Design, examples and personal entries</summary>
				<pre className="app-payload">{JSON.stringify(contents, null, 2)}</pre>
			</details>
			{review !== scope && <p className="danger">The draft or provider changed. Close and review again.</p>}
			<button className="primary" disabled={!!pause || busy || review !== scope} onClick={submit}>Revise draft</button>
		</Modal>}
	</section>
}
