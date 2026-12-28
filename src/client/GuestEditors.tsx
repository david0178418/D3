import { useState } from "react"
import { applicationDefinitionSchema, programSchema, type Program } from "../applications"
import type { GuestEdit, GuestEntry } from "../guest-protocol"
import { starterTemplates } from "../template-starters"
import { savePersonal } from "./GuestCache"

type Send = (edit: GuestEdit) => Promise<void>

export const NewResource = function ({ send }: { send: Send }) {
	const [selected, setSelected] = useState(starterTemplates[0]?.id ?? "")
	const template = starterTemplates.find((t) => t.id === selected)
	const [title, setTitle] = useState("")
	const [custom, setCustom] = useState("")
	const [error, setError] = useState("")
	const create = function () {
		setError("")
		if (template) return send({
			op: "useTemplate", id: template.id, version: template.version, stamp: template.stamp,
			title: title.trim() || template.design.title,
		})
		try {
			const definition = applicationDefinitionSchema.parse(JSON.parse(custom))
			return send({ op: "create", definition })
		} catch {
			setError("Check the title, program, fields and records in this app definition.")
		}
	}
	return <details className="card">
		<summary>New shared app</summary>
		<div className="stack">
			<label>Start from<select value={selected} onChange={(e) => { setSelected(e.target.value); setError("") }}>
				{starterTemplates.map((t) => <option key={t.id} value={t.id}>{t.design.title}</option>)}
				<option value="">Custom app definition</option>
			</select></label>
			{template ? <>
				<small>{template.design.description}</small>
				<label>Name<input value={title} placeholder={template.design.title}
					onChange={(e) => setTitle(e.target.value)} maxLength={200} /></label>
			</> : <>
				<small>Only use code you trust. The new app is shared with this workspace.</small>
				<label>App definition (JSON)<textarea rows={8} value={custom} onChange={(e) => setCustom(e.target.value)} /></label>
			</>}
			{error && <p className="danger">{error}</p>}
			<button disabled={!template && !custom.trim()} onClick={create}>Create shared app</button>
		</div>
	</details>
}

const example = {
	html: "<main></main>",
	css: "body { font: 16px system-ui; } p { padding: 8px; }",
	js: `d3.subscribe("self", rows => {
  const cards = rows.map(row => {
    const card = document.createElement("p")
    card.textContent = Object.values(row.values).join(" · ")
    return card
  })
  document.querySelector("main").replaceChildren(...cards)
})`,
}
export const GuestViewEditor = function ({ entry, original, workspace, send, personal }: {
	entry: GuestEntry; original?: Program; workspace: string; send?: Send; personal?: boolean
}) {
	const [program, setProgram] = useState(original ?? example)
	const [title, setTitle] = useState(entry.title)
	const [error, setError] = useState("")
	const records = entry.kind === "records"
	const save = async function () {
		try {
			if (personal) await savePersonal(workspace, entry.key, program)
			else if (send) await send(records ? { op: "newView", title, id: entry.id, program } :
				{ op: "changeView", id: entry.id, version: entry.version, program })
		} catch (e) {
			setError(e instanceof Error ? e.message : "View unavailable.")
		}
	}
	return <details className="card">
		<summary>{personal ? "Personal view on this device" : records ? "Add a shared view or rename this item" : "Change shared view"}</summary>
		<div className="stack">
			{!personal && <div className="row controls">
				<input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} />
				<button disabled={title === entry.title || !title.trim()}
					onClick={() => send?.({ op: "rename", id: entry.id, title })}>Rename</button>
			</div>}
			<small>Only use code you trust. A view runs with your permitted inputs and editing rights.</small>
			{(["html", "css", "js"] as const).map((field) => <label key={field}>
				{field.toUpperCase()}
				<textarea rows={field === "js" ? 8 : 2} value={program[field]}
					onChange={(e) => setProgram({ ...program, [field]: e.target.value })} />
			</label>)}
			{error && <p className="danger">{error}</p>}
			<button disabled={!programSchema.safeParse(program).success || !title.trim()} onClick={save}>
				{personal ? "Save personal view" : records ? "Create shared view" : "Publish revision"}
			</button>
			{personal && original && <button onClick={() => savePersonal(workspace, entry.key)}>Remove personal view</button>}
		</div>
	</details>
}
