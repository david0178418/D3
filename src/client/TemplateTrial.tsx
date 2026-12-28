import { useState } from "react"
import { flushSync } from "react-dom"
import type { Mutation, Program } from "../applications"
import {
	editTrial, savedTemplateSchema, trialFor, type SavedTemplate, type TemplateDraft,
} from "../templates"
import { AppIcon, ChooseIcon } from "./AppIcons"
import { Isolated } from "./Isolated"
import type { GuestEdit } from "../guest-protocol"

type Edit = { draft: TemplateDraft; change: (draft: TemplateDraft) => void }

export const Example = function ({ draft, change, own = true, locked, persist }: Edit & {
	own?: boolean; locked?: boolean; persist?: (next: TemplateDraft) => Promise<TemplateDraft>
}) {
	const [view, setView] = useState(0)
	const [group, setGroup] = useState<"examples" | "entries" | "setup">("examples")
	const design = draft.design
	const views = [{ title: design.title, program: design.program }, ...design.views]
	const program = views[view]?.program ?? design.program
	const rows = [...design.setup ?? [], ...group === "setup" ? [] : draft[group]]
	const inputs = [
		...design.fields.length ? ["self"] : [],
		...design.collections?.map((c) => c.name) ?? [],
	].map((name) => ({ name, writable: !locked, rows: rows.filter((r) => (r.collection ?? "self") === name) }))
	const mutate = async function (edit: Mutation) {
		if (locked) throw Error("Finish the current request before editing.")
		const next = editTrial(draft, group, edit)
		const saved = persist ? await persist(next) : next
		// Flush before acknowledging the sandbox so dependent writes (for
		// instance copying several related entries) see the latest revision.
		flushSync(() => change(saved))
	}
	return <section className="template-example stack">
		<div className="row controls between">
			<div className="row controls">
				<button className={group === "examples" ? "chosen" : ""} onClick={() => setGroup("examples")}>Example data</button>
				{own && (draft.author
					? <button className={group === "setup" ? "chosen" : ""} onClick={() => setGroup("setup")}>Reusable setup</button>
					: <button className={group === "entries" ? "chosen" : ""} onClick={() => setGroup("entries")}>Your entries · {draft.entries.length}</button>)}
			</div>
			{views.length > 1 && <select value={view} onChange={(e) => setView(Number(e.target.value))}>
				{views.map((entry, i) => <option key={i} value={i}>{entry.title}</option>)}
			</select>}
		</div>
		<small>{group === "setup" ? "These settings and entries are included in every new app." :
			group === "entries" ? "This is what your new app will start with. Only you can see this draft." :
			!own ? "Try it here. Your changes to this example stay on this page." :
			draft.author ? "Use fictional entries. People who can open the template will see them." :
			"Try it here. Use Your entries for anything you want to keep."}</small>
		<Isolated key={group + view + !!locked + JSON.stringify(program)} inputs={inputs} program={program} mutate={mutate} />
	</section>
}

export type OriginalProgram = { title: string; primary: boolean; program: Program }
export const TemplateFields = function ({ draft, change, originals }: Edit & { originals?: OriginalProgram[] }) {
	const { design } = draft
	const [text, setText] = useState("")
	const [error, setError] = useState("")
	const changeDesign = function (part: Partial<typeof design>) {
		change({ ...draft, design: { ...design, ...part } })
	}
	const full = JSON.stringify({ design, examples: draft.examples }, null, 2)
	const apply = function () {
		try {
			const edited: unknown = JSON.parse(text)
			if (!edited || typeof edited !== "object") throw Error("Missing template")
			const parsed = savedTemplateSchema.parse({ ...edited, id: draft.trial, version: draft.version })
			change({ ...draft, design: parsed.design, examples: parsed.examples })
			setText("")
			setError("")
		} catch {
			setError("Check the design, fields, example entries and links before trying again.")
		}
	}
	return <div className="stack template-fields">
		<label>Name<input value={design.title} maxLength={200} onChange={(e) => changeDesign({ title: e.target.value })} /></label>
		<label>Description<input value={design.description} maxLength={500} onChange={(e) => changeDesign({ description: e.target.value })} /></label>
		<details><summary>Choose icon</summary>
			<ChooseIcon icon={design.icon} choose={(icon) => changeDesign({ icon })} />
		</details>
		<label>Customization ideas · one per line
			<textarea rows={3} value={design.prompts.join("\n")} onChange={(e) =>
				changeDesign({ prompts: e.target.value.split("\n").slice(0, 8) })} />
		</label>
		<details className="template-source">
			<summary>Review design, code, setup and examples</summary>
			<p>Check labels, default values, code and assets for personal details. Leave out live connections and credentials.</p>
			{originals?.map(({ title, primary, program }, index) => {
				const target = design.views.findIndex((view) => view.title === title)
				return <details key={index}>
					<summary>Review original code privately · {title}</summary>
					<p>Check for private text and references before reusing this code. Connections stay disconnected.</p>
					<pre className="app-payload">{JSON.stringify(program, null, 2)}</pre>
					{!text && (primary || target >= 0) && <button onClick={() => changeDesign(primary ? { program } :
						{ views: design.views.map((view, i) => i === target ? { ...view, program } : view) })}>
						Try reviewed code in {primary ? "the main view" : title}
					</button>}
				</details>
			})}
			{!text ? <>
				<pre className="app-payload">{full}</pre>
				<button onClick={() => setText(full)}>Edit design and examples</button>
			</> : <>
				<textarea rows={14} value={text} onChange={(e) => setText(e.target.value)} />
				<div className="row">
					<button onClick={apply}>Try changes</button>
					<button onClick={() => { setText(""); setError("") }}>Cancel</button>
				</div>
			</>}
			{error && <p className="danger">{error}</p>}
		</details>
	</div>
}

export const GuestTemplate = function ({ template, edit, create, send, pending }: {
	template: SavedTemplate; edit: boolean; create: boolean; send: (action: GuestEdit) => Promise<void>; pending: boolean
}) {
	const [draft, change] = useState(() => trialFor(template))
	const [approved, approve] = useState(false)
	const [error, setError] = useState("")
	const author = draft.author && edit
	const reset = function (author = false) {
		approve(false)
		setError("")
		change(trialFor(template, author))
	}
	const save = async function () {
		const result = savedTemplateSchema.safeParse({
			...template, examples: draft.examples,
			design: { ...draft.design, prompts: draft.design.prompts.filter((p) => p.trim()) },
		})
		if (!result.success) return setError("Check the name, description and customization ideas.")
		setError("")
		// Keep the draft until the host returns the new version. A rejected
		// or unsent edit must leave the author able to correct the problem.
		await send({ op: "editTemplate", ...result.data })
	}
	return <section className="stack">
		<div className="row"><AppIcon icon={draft.design.icon} /><b>Workspace template</b></div>
		<p>{draft.design.description}</p>
		{author && <TemplateFields draft={draft} change={(next) => { approve(false); change(next) }} />}
		<Example key={draft.trial} draft={draft} change={(next) => { approve(false); change(next) }} own={!!author} />
		{author ? <>
			{error && <p className="danger">{error}</p>}
			<label><input type="checkbox" checked={approved} onChange={(e) => approve(e.target.checked)} />
				I reviewed the design and fictional data for everyone with template access.</label>
			<div className="row controls">
				<button disabled={!approved || pending} className="primary" onClick={save}>Save template</button>
				<button onClick={() => reset()}>Discard draft</button>
			</div>
		</> : <>
			{create && <small>A new app will be visible to everyone in this shared workspace. Example data stays out.</small>}
			<div className="row controls">
				{create && <button className="primary" disabled={pending}
					onClick={() => send({ op: "useTemplate", id: template.id, version: template.version, stamp: template.stamp })}>Use this app</button>}
				{edit && <button disabled={pending} onClick={() => reset(true)}>Edit template</button>}
				<button onClick={() => reset()}>Restart example</button>
			</div>
		</>}
	</section>
}
