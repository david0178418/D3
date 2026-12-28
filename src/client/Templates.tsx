import { ArrowLeft, ChevronRight, LockKeyhole, Plus, Share2, Trash2 } from "lucide-react"
import { useContext, useEffect, useState } from "react"
import { fieldsFor, type AppRow } from "../applications"
import { currentProgram } from "../bindings"
import type { Application, Task } from "../shared"
import { draftFromApp } from "../template-author"
import { Starters } from "./StarterHome"
import {
	currentTemplate, sameDraft, templateDraftSchema, templateStructure, trialFor, type SavedTemplate, type TemplateDraft,
} from "../templates"
import type { Panel } from "./api"
import { AppIcon, iconName } from "./AppIcons"
import { Modal } from "./Compose"
import { OfflineContext } from "./connection"
import { CustomizeTemplate } from "./CustomizeTemplate"
import { GuestInvitations } from "./GuestInvitations"
import { Example, TemplateFields, type OriginalProgram } from "./TemplateTrial"

type Props = Panel & { reload: () => Promise<void>; busy: boolean }
type Open = (id: string, page?: string) => void

// Explicitly choosing an addition may require keeping its parent. Show
// all such parents before adoption. No siblings or other samples follow.
const chosenEntries = function (draft: TemplateDraft, chosen: string[]) {
	const selected = new Set(chosen)
	const schema = templateStructure(draft.design)
	for (const id of selected) {
		const row = draft.examples.find((entry) => entry.id === id)
		if (!row) continue
		for (const field of fieldsFor(schema, row.collection) ?? []) {
			const value = row.values[field.name]
			if (field.references && typeof value === "string") selected.add(value)
		}
	}
	return draft.examples.filter((entry) => selected.has(entry.id))
}

// A replaced or revoked source can no longer run. Let the owner retrieve
// their own rows without loading the old program, examples or setup.
const UnavailableTrial = function ({ draft }: { draft: TemplateDraft }) {
	const schema = templateStructure(draft.design)
	const positions = new Map(draft.entries.map((row, i) => [row.id, i + 1]))
	const rows = draft.entries.map((row, i) => {
		const fields = fieldsFor(schema, row.collection) ?? []
		const values = Object.entries(row.values).map(([key, value]) => {
			const link = fields.some(field => field.name === key && field.references)
			const position = link && positions.get(String(value))
			return key + " · " + (link ? position ? "Entry " + position : "Reusable setup" : String(value))
		})
		return ["Entry " + (i + 1) + (row.collection ? " · " + row.collection : ""), ...values].join("\n")
	})
	return <section className="stack">
		<p className="danger">This template changed or is unavailable. Choose a template from the gallery to start a new trial.</p>
		{!!rows.length && <>
			<h2>Your entries · {rows.length}</h2>
			<small>You can still read and copy the entries from this private draft.</small>
			<textarea rows={10} readOnly value={rows.join("\n\n")} />
		</>}
	</section>
}

const PrivateDetails = function ({ draft, save, disabled, originals }: {
	draft: TemplateDraft; save: (edited: TemplateDraft) => Promise<void>; disabled: boolean; originals: OriginalProgram[]
}) {
	const [edited, setEdited] = useState<TemplateDraft>()
	const [error, setError] = useState("")
	const dirty = !!edited && edited !== draft
	const stale = !!edited && !sameDraft(draft, edited)
	useEffect(() => {
		if (!dirty) return
		const warn = (event: BeforeUnloadEvent) => event.preventDefault()
		window.addEventListener("beforeunload", warn)
		return () => window.removeEventListener("beforeunload", warn)
	}, [dirty])
	const close = function () {
		if (!dirty || confirm("Discard your unsaved template changes?")) setEdited(undefined)
	}
	return <>
		<button disabled={disabled} onClick={() => { setEdited(draft); setError("") }}>Edit template details</button>
		{edited && <Modal title="Edit private draft" close={close}>
			<TemplateFields draft={edited} change={setEdited} originals={originals} />
			{stale ? <small className="danger">This draft changed elsewhere. Copy your changes before reopening it.</small> :
				error && <small className="danger">{error}</small>}
			<button className="primary" disabled={disabled || !dirty || stale} onClick={async () => {
				const result = templateDraftSchema.safeParse({
					...edited, design: { ...edited.design, prompts: edited.design.prompts.filter((p) => p.trim()) },
				})
				if (!result.success) return setError("Check the name, description and customization ideas.")
				try {
					await save(result.data)
					setEdited(undefined)
				} catch {
					setError("Changes were not saved. Check the latest draft before retrying.")
				}
			}}>Save private draft</button>
		</Modal>}
	</>
}

const Trial = function ({ initial, task, close, ...props }: Props & {
	initial: TemplateDraft; task?: Task; close?: () => void
}) {
	const { w, send } = props
	// A sandbox write can finish before React renders the refreshed workspace.
	// Bridge that interval only. A newer owner edit supplies the next inputs
	// without remounting the frame or carrying forward an old review.
	const [local, setLocal] = useState({ base: initial, draft: initial })
	const draft = task && !sameDraft(initial, local.base) ? initial : local.draft
	const token = draft.edit ?? draft.trial
	const [approval, approve] = useState<string>()
	const [selection, choose] = useState<{ token: string; ids: string[] }>()
	const approved = approval === token
	const chosen = selection?.token === token ? selection.ids : []
	const [error, setError] = useState("")
	const offline = useContext(OfflineContext)
	const { design, author, source } = draft
	const needsConnection = offline && (author || !!task)
	const root = draft.original && w.items.find((item) => item.id === draft.original?.id)
	const originals: OriginalProgram[] = root?.kind !== "application" ? [] :
		w.items.flatMap((item) => item.kind === "application" && item.history.length && !item.received &&
			(item.id === (root.defaultView ?? root.id) || item.personalFor === root.id)
			? [{ title: item.title, primary: item.id === (root.defaultView ?? root.id), program: currentProgram(item) }] : [])
	const running = task?.status === "working"
	const unavailable = !currentTemplate(w, draft)
	const audience = w.audience?.map((guest) => guest.name + (guest.access === "edit" ? " (edit)" : " (view)")).join(", ")
	const shared = author && source && w.sharedIds?.includes(source.id)
	const additions = draft.examples.filter((r) => draft.exampleChanges?.includes(r.id))
	const include = chosenEntries(draft, chosen)
	const schema = templateStructure(design)
	const summary = function (row: AppRow) {
		const fields = fieldsFor(schema, row.collection) ?? []
		return fields.flatMap(({ name, references }) => {
			const value = row.values[name]
			return references || value === "" || value === undefined ? [] : [name + " · " + value]
		}).join(", ") || row.collection || "Entry"
	}
	const change = function (next: TemplateDraft) {
		setLocal({ base: initial, draft: next })
		approve(undefined)
		setError("")
	}
	const persist = async function (next: TemplateDraft) {
		if (!task) return next
		const edit = crypto.randomUUID()
		if (!await send({ op: "updateTemplateDraft", task: task.id, draft: next, edit }))
			throw Error("The draft was not saved. Check the latest draft before retrying.")
		return { ...next, edit }
	}
	const publish = async function () {
		const result = templateDraftSchema.safeParse({
			...draft,
			design: { ...design, prompts: design.prompts.filter((p) => p.trim()) },
			exampleChanges: undefined,
			// Drop all fictional rows together, including unselected children
			// of a parent record deliberately carried into the new app.
			examples: author ? draft.examples : [],
			entries: [...draft.entries, ...include],
		})
		if (!result.success) {
			setError("Check the name, description and linked entries. Each app can hold up to 500 entries.")
			return
		}
		const saved = await send({
			op: author ? "saveTemplate" : "useTemplate", revision: w.revision, task: task?.id, draft: result.data,
		})
		if (saved) close?.()
		else setError("Check the latest workspace before retrying. Reopen the template if it changed.")
	}
	if (unavailable) return <UnavailableTrial draft={draft} />
	return <section className="stack template-trial">
		<div className="row controls">
			<AppIcon icon={design.icon} />
			<div className="grow">
				<h2>{design.title}</h2>
				<small><LockKeyhole /> Private {author ? "template draft" : "trial"}</small>
			</div>
		</div>
		{draft.warnings?.map((message) => <p className="quote" key={message}>{message}</p>)}
		{author && (task
			? <PrivateDetails draft={draft} disabled={running || props.busy || offline} originals={originals}
				save={async (edited) => change(await persist(edited))} />
			: <TemplateFields draft={draft} change={change} originals={originals} />)}
		{task && <small>{offline ? "Reconnect to edit your private draft." : "Entry changes save to this private conversation."}</small>}
		<div className="template-work">
			<Example draft={draft} change={change} locked={running || (!!task && offline)} persist={task ? persist : undefined} />
			<div className="stack template-actions">
				<CustomizeTemplate {...props} busy={props.busy || running} draft={draft} task={task} />
				<div className="stack template-publish">
					{author ? <>
						<b>Workspace templates</b>
						<small>Everyone with template access can see the code, labels and {draft.examples.length} example entries.
							{" "}Updates apply to future apps. Existing apps stay unchanged.</small>
						<label><input type="checkbox" checked={approved} onChange={(e) => approve(e.target.checked ? token : undefined)} />
							I checked the template for personal details, secrets and live connections.</label>
					</> : <>
						{!!additions.length && <div className="stack example-question">
							<b>Which changes to the example should your app keep?</b>
							{additions.map((row) => <label key={row.id}>
								<input type="checkbox" checked={chosen.includes(row.id)}
									onChange={(e) => choose({ token, ids: e.target.checked ? [...chosen, row.id] : chosen.filter((id) => id !== row.id) })} />
								{summary(row)}
							</label>)}
							{!!include.some((row) => !chosen.includes(row.id)) && <small>Also keeps the linked entries
								{" "}{include.filter((row) => !chosen.includes(row.id)).map(summary).join(", ")}.</small>}
						</div>}
						<b>{design.title} · independent app</b>
						<small>{draft.entries.length + include.length === 0
							? "Start empty. Example data will be left behind."
							: "Keep only these entries and leave the other examples behind."}</small>
						{!!(draft.entries.length || include.length) && <ul>
							{[...draft.entries, ...include].map((row) => <li key={row.id}>{summary(row)}</li>)}
						</ul>}
					</>}
					{!!design.setup?.length && <details><summary>Include {design.setup.length} reusable setup entries</summary>
						{design.setup.map((row) => <p key={row.id}>{summary(row)}</p>)}
					</details>}
					{shared && <small>Anyone invited directly to this template will also see your changes.</small>}
					{(audience || !shared) && <small>{audience ? "Workspace guests · " + audience :
						w.workspaceGuests ? "Visible to workspace guests." : "Only you have workspace access."}</small>}
					{needsConnection ? <small>Reconnect to publish this draft.</small> :
						offline && <small>Saved here until the desktop reconnects.</small>}
					<button className="primary" disabled={props.busy || needsConnection || running || (author && !approved)}
						onClick={publish}>
						<Plus />{author ? "Save template" : "Use this app"}
					</button>
					{error && <p className="danger">{error}</p>}
				</div>
			</div>
		</div>
	</section>
}

export const TemplateConversation = function ({ task, open, ...props }: Props & { task: Task; open: Open }) {
	const draft = task.templateDraft
	if (!draft) return null
	if (draft.published) return <button onClick={() => open("", draft.author ? "Templates" : "Apps")}>
		{draft.author ? "Workspace templates" : "Apps"} <ChevronRight />
	</button>
	return <div className="stack">
		<Trial key={draft.trial + "/" + draft.version} initial={draft} task={task} {...props} />
		<button className="plain" onClick={() => open("", "Templates")}>Browse templates</button>
	</div>
}

export const CreateTemplate = function ({ app, origin, ...props }: Props & {
	app: Application; origin?: TemplateDraft["origin"]
}) {
	const [draft, setDraft] = useState<TemplateDraft>()
	const [error, setError] = useState("")
	const create = function () {
		try {
			setDraft({ ...draftFromApp(props.w.items, app, iconName(app)), origin })
			setError("")
		} catch {
			setError("Open the original app with all its views available to prepare a template.")
		}
	}
	if (app.received || app.personalFor) return null
	const close = () => setDraft(undefined)
	return <>
		<button onClick={create} disabled={props.busy}>Create template</button>
		{error && <small className="danger">{error}</small>}
		{draft && <Modal title="Create template" close={close}>
			<Trial {...props} initial={draft} close={close} />
		</Modal>}
	</>
}

export const TemplateGallery = function ({ open, initial, ...props }: Props & { open: Open; initial?: SavedTemplate }) {
	const { w, send } = props
	const [draft, setDraft] = useState<TemplateDraft | undefined>(() => initial && trialFor(initial))
	const [sharing, setSharing] = useState("")
	const [removing, setRemoving] = useState<SavedTemplate>()
	const [notice, setNotice] = useState("")
	const show = function (template: SavedTemplate, author = false) {
		setDraft(trialFor(template, author))
		setNotice("")
	}
	const card = function (template: SavedTemplate) {
		const { id, design } = template
		return <section className="template-card" key={id}>
			<button className="open-template" onClick={() => show(template)}>
				<AppIcon icon={design.icon} />
				<span className="grow"><b>{design.title}</b><small>{design.description}</small></span>
				<ChevronRight />
			</button>
			<div className="row controls">
				<button onClick={() => show(template, true)}>Edit template</button>
				<button onClick={() => setSharing(id)}><Share2 /> Share</button>
				<button className="danger" onClick={() => setRemoving(template)}><Trash2 /> Delete</button>
			</div>
		</section>
	}
	const close = () => setDraft(undefined)
	if (draft) return <div className="stack">
		<div><button className="plain" onClick={close}><ArrowLeft /> Templates</button></div>
		<Trial {...props} initial={draft} close={() => { close(); if (draft.author) setNotice("Template saved.") }} />
	</div>
	return <div className="stack page template-gallery">
		<div className="row between">
			<h1>Templates</h1>
			<button onClick={() => open("", "Apps")}><ArrowLeft /> Apps</button>
		</div>
		{notice && <p>{notice}</p>}
		<section className="stack">
			<h2>Starter templates</h2>
			<Starters choose={show} />
		</section>
		<section className="stack">
			<h2>Workspace templates</h2>
			{w.templates?.length ? <div className="template-grid">{w.templates.map(card)}</div> :
				<p className="muted">Open an app and choose Manage app → Create template to add your own.</p>}
		</section>
		<div><button onClick={() => open("", "New app")}>Describe what you want <ChevronRight /></button></div>
		{sharing && <Modal title="Share template" close={() => setSharing("")}>
			<GuestInvitations w={w} subject={{ scope: "template", id: sharing, access: "view" }} />
		</Modal>}
		{removing && <Modal title="Delete template?" close={() => setRemoving(undefined)}>
			<p>Remove {removing.design.title} from this gallery and end its invitations. Existing apps will keep working.</p>
			<button className="danger" disabled={props.busy} onClick={async () => {
				if (await send({ op: "removeTemplate", id: removing.id, version: removing.version, stamp: removing.stamp, revision: w.revision }))
					setRemoving(undefined)
			}}>Delete template</button>
		</Modal>}
	</div>
}
