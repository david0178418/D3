import { useState } from "react"
import { programSchema, type Program } from "../applications"
import type { GuestEdit, GuestEntry } from "../guest-protocol"
import { savePersonal } from "./GuestCache"

type Send = (edit: GuestEdit) => Promise<void>

export const NewResource = function ({ send }: { send: Send }) {
	const [title, setTitle] = useState("")
	const [list, setList] = useState(true)
	const [note, setNote] = useState("")
	return <details className="card">
		<summary>New shared list or document</summary>
		<div className="stack">
			<label>Name<input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} /></label>
			<select value={list ? "list" : "document"} onChange={(e) => setList(e.target.value === "list")}>
				<option value="list">List</option>
				<option value="document">Document</option>
			</select>
			{!list && <textarea value={note} onChange={(e) => setNote(e.target.value)} />}
			<button disabled={!title.trim()} onClick={() => send({
				op: "create", title, view: list ? { kind: "list", rows: [] } : { kind: "document", text: note },
			})}>Create {list ? "list" : "document"}</button>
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
