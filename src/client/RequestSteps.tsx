import { starterGuidance } from "../designs"
import { useState } from "react"
import { canBind, canEdit, records, resourceSource } from "../bindings"
import { reviewedHistory } from "../conversation"
import { requestView } from "../request-context"
import type { RequestStep } from "../request-schema"
import type { Task, Workspace } from "../shared"
import type { Panel } from "./api"
import { Modal } from "./Compose"
import type { Reference, Values } from "../applications"
import { AppInputs, AppReview, nextAlias, type Build } from "./AppCompose"
import type { AIProvider } from "./RemoteAI"
import { CreateTemplate } from "./Templates"
import { isRoot, viewChoices } from "../resource-views"

const labels = {
	records: "Change entries", revise: "Revise in place", import: "Import into a new app",
	view: "Add a view", create: "Create an independent app", template: "Create a template",
}
const status = { pending: "Needs review", done: "Completed", declined: "Declined", failed: "Couldn’t prepare", review: "Review proposal" }

const ProposedEntries = function ({ w, step, apply, busy }: {
	w: Workspace; step: RequestStep; apply: () => void; busy: boolean
}) {
	if (!step.target || !step.edits) return null
	try {
		const data = resourceSource(w.items, step.target)
		if (!canBind(data) || !canEdit(data) || data.history.length !== step.recordVersion)
			return <p className="danger">The entries or access changed. Decline this part and ask again.</p>
		const rows = records(data)
		const label = function (values: Values) {
			const text = Object.values(values).find(value => typeof value === "string" && value.trim())
			return String(text ?? Object.values(values)[0] ?? "Entry")
		}
		const names = new Map(rows.map(row => [row.id, label(row.values)]))
		for (const { operation, mutation } of step.edits)
			if (mutation.op === "insert") names.set(operation, label(mutation.values))
		const display = function (value: unknown) {
			if (value === undefined || value === "") return "Empty"
			if (typeof value === "boolean") return value ? "Yes" : "No"
			return typeof value === "string" ? names.get(value) ?? value : JSON.stringify(value)
		}
		return <>
			<div className="step-changes">
				{step.edits.map(({ operation, mutation: edit }) => {
					const row = edit.op !== "insert" && rows.find(r => r.id === edit.id)
					return <div key={operation}>
						<b className={edit.op === "remove" ? "danger" : ""}>
							{edit.op === "insert" ? "Add" : edit.op === "remove" ? "Delete" : "Edit"}
							{edit.name !== "self" && " · " + edit.name}
							{row && " · " + names.get(row.id)}
						</b>
						{Object.entries(edit.op === "remove" ? row && row.values || {} : edit.values)
							.map(([field, value]) => <div key={field}>
								{field} · {row && edit.op === "update" && <>{display(row.values[field])} → </>}{display(value)}
							</div>)}
					</div>
				})}
			</div>
			<button className="primary" disabled={busy} onClick={apply}>Apply changes · {step.edits.length}</button>
		</>
	} catch {
		return <p className="danger">This app or its entries are unavailable.</p>
	}
}

type Props = Panel & {
	task: Task; provider?: AIProvider; reviewBuild: boolean; busy: boolean; paused: boolean; reload: () => Promise<void>
}
type Destination = { kind: NonNullable<Build["destination"]>; target?: string; label: string }

const BuildStep = function ({ task, step, w, provider, reviewBuild, busy, paused, send, reload }: Props & { step: RequestStep }) {
	const [review, setReview] = useState("")
	const [prompt, edit] = useState(step.request)
	const [choice, choose] = useState("")
	const options: Destination[] = [{ kind: "create", label: labels.create }]
	for (const root of w.items.filter(isRoot)) {
		options.push({ kind: "view", target: root.id, label: labels.view + " · " + root.title })
		if (!root.defaultView && !root.received && root.data)
			options.push({ kind: "import", target: root.id, label: labels.import + " · " + root.title })
	}
	for (const { ref, title, viewTitle } of viewChoices(w.items)) {
		const view = requestView(w.items, ref.viewId)
		if (!view || view.received) continue
		options.push({ kind: "revise", target: ref.viewId, label: labels.revise + " · " + title + " · " + viewTitle })
	}
	const key = (d: Destination) => d.kind + (d.target ?? "")
	const selected = options.find(d => key(d) === (choice || step.kind + (step.target ?? "")))
	const target = requestView(w.items, selected?.target)
	const kind = selected?.kind
	const app = kind === "revise" || kind === "import" ? target : undefined
	// Only suggest files from the turn which proposed this action. The
	// generation review shows each live grant and allows its removal.
	const [inputs, change] = useState<Reference[]>(() => {
		if (step.requestIndex === undefined || kind === "import") return []
		const refs: Reference[] = []
		for (const id of task.messages[step.requestIndex]?.attachments ?? []) {
			const known = [...app?.bindings ?? [], ...refs]
			if (target?.data === id || known.some(ref => ref.id === id)) continue
			const name = nextAlias(known, app)
			if (name) refs.push({ id, name, access: "read" })
		}
		return refs
	})
	const historyThrough = kind === "create" ? undefined : task.messages.length
	const build: Build = {
		op: "build", task: task.id, step: step.id, app: app?.id, destination: kind,
		personalFor: kind === "view" ? selected?.target : app?.personalFor,
		references: [...app?.bindings ?? [], ...inputs], prompt,
		historyThrough, revision: w.revision, model: provider?.target.model ?? "",
	}
	const overLimit = build.references.length > 12
	const scope = JSON.stringify([build, provider?.target])
	const inlineRevision = kind === "revise" && step.kind === "revise" && !choice && !reviewBuild &&
		!build.references.length && !build.personalFor && !!app
	const needsReview = !inlineRevision && (kind !== "create" || step.kind !== "create" || !!inputs.length || reviewBuild)
	const generate = async function (selectSkills: boolean, designs: string[]) {
		if (busy || paused || !provider || (needsReview && review !== scope) || !selected) return
		if (await send({ ...build, designs, selectSkills }, provider.target)) setReview("")
	}
	return <>
		{kind === "view" && <small>Both views edit the same entries.</small>}
		{kind === "import" && <small>Copy entries once. Later edits stay in each app.</small>}
		{kind === "create" && !inputs.length && <small>No imported records or live connections.</small>}
		{!selected && <p className="danger">This destination is unavailable. Choose another or decline.</p>}
		{!!inputs.length && <small>{inputs.length} additional inputs for this app. Review or remove them below.</small>}
		{overLimit && <p className="danger">Remove inputs to stay within the 12-input limit.</p>}
		<details>
			<summary>Adjust request or destination</summary>
			<label className="stack">Destination
				<select value={selected ? key(selected) : ""} onChange={e => { choose(e.target.value); change([]) }}>
					{!selected && <option value="">Choose destination…</option>}
					{options.map(d => <option value={key(d)} key={key(d)}>{d.label}</option>)}
				</select>
			</label>
			<textarea rows={3} value={prompt} maxLength={8000} onChange={e => edit(e.target.value)} />
			{kind && kind !== "import" && <AppInputs {...{ reload, provider, w, app, inputs, change }} request={build} />}
		</details>
		{(choice || prompt !== step.request) && <small>Updated · {selected?.label} · {prompt}</small>}
		{inlineRevision && provider ? <AppReview w={w} app={app} provider={provider} request={build}
			compact history={reviewedHistory(task, historyThrough)} approve={generate}
			busy={busy || paused || !prompt.trim()} /> :
		<button disabled={busy || paused || overLimit || !provider || !selected || !prompt.trim()}
			onClick={() => {
				if (needsReview) return setReview(scope)
				const { selectSkills, designs } = starterGuidance(prompt)
				return generate(selectSkills, designs)
			}}>{needsReview ? "Review request" : "Build app"}</button>}
		{review === scope && provider && kind && <Modal title={labels[kind]} close={() => setReview("")}>
			<AppReview w={w} app={app} provider={provider} request={build} busy={busy || paused}
				history={reviewedHistory(task, historyThrough)} approve={generate} />
		</Modal>}
	</>
}

export const RequestSteps = function (props: Props) {
	const { w, send, task, busy } = props
	if (!task.steps?.length) return null
	return <div className="stack request-steps">
		{task.steps.map(step => {
			const pending = step.status === "pending"
			const decide = (apply: boolean) => send({ op: "decideStep", step: step.id, task: task.id, apply, revision: w.revision })
			const current = w.items.find(i => i.id === step.target)
			return <section className="card stack" key={step.id}>
				<div className="row between">
					<b>{labels[step.kind]}{current && " · " + current.title}</b>
					<small>{status[step.status]}</small>
				</div>
				<div>{step.request}</div>
				{step.error && <small className="danger">{step.error}</small>}
				{pending && <>
					{step.kind === "template" ? isRoot(current) &&
						<CreateTemplate w={w} send={send} reload={props.reload} app={current} busy={busy}
							origin={{ task: task.id, step: step.id }} /> :
						step.kind === "records" ? <ProposedEntries w={w} step={step} busy={busy} apply={() => decide(true)} /> :
						<BuildStep {...props} step={step} />}
					<button className="plain" disabled={busy} onClick={() => decide(false)}>Decline this part</button>
				</>}
			</section>
		})}
	</div>
}
