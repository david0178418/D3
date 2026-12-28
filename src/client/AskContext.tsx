import { useRemoteChoices } from "./Selective"
import { useState } from "react"
import { contextData, requestView } from "../request-context"
import { freshStart, independent } from "../designs"
import { isRoot } from "../resource-views"
import type { Workspace } from "../shared"
import type { RequestContext } from "../request-schema"

export const useAskContext = function (w: Workspace, prompt: string, current: string[], reload: () => Promise<void>, newConversation: boolean) {
	const [extra, setExtra] = useState<string[]>([])
	const [records, setRecords] = useState<Record<string, boolean>>({})
	const [skip, setSkip] = useState<string[]>([])
	const roots = w.items.filter(isRoot)
	const remote = useRemoteChoices(w.items, w.index, "", reload)
	const names = roots.map(root => ({ id: root.defaultView ?? root.id, title: root.title }))
	const separate = independent(prompt)
	const selected = [...new Set([...(freshStart(prompt) ? [] : current), ...extra])].filter(id => !skip.includes(id))
	const contexts: RequestContext[] = []
	const missing: string[] = []
	const inputs = selected.flatMap(id => {
		const view = requestView(w.items, id)
		if (view) {
			try {
				const ref = { id, version: view.history.length, records: !separate && (records[id] ?? true) }
				const input = contextData(w.items, ref)
				contexts.push(ref)
				return [{ id, input, show: ref.records }]
			} catch { /* An expired or partially cached app must be explicitly detached. */ }
		}
		missing.push(id)
		return []
	})
	const remove = function (id: string) {
		setSkip([...skip, id])
		setExtra(extra.filter(i => i !== id))
	}
	const available = names.filter(({ id }) => !selected.includes(id))
	const matches = available.filter(({ title }) => title.length >= 3 && prompt.toLowerCase().includes(title.toLowerCase()))
	const attach = function (id: string) {
		if (!id || selected.length >= 6) return
		setSkip(skip.filter(i => i !== id))
		setExtra([...extra, id])
	}
	const appPicker = !!available.length && selected.length < 6 && <select value="" onChange={event => attach(event.target.value)}>
		<option value="">Include an app…</option>
		{available.map(({ id, title }) => <option value={id} key={id}>
			{title}{names.filter(other => other.title === title).length > 1 && " · " + id.slice(0, 6)}
		</option>)}
	</select>
	const controls = <div className="ask-context">
		{!newConversation && !selected.length && <small>{freshStart(prompt) ? "Starting fresh · no app attached" : "No app attached"}</small>}
		{inputs.map(({ id, input, show }) => <div key={id} className="row">
			<b className="grow">{input.title} · {input.view}</b>
			<button className="plain" onClick={() => remove(id)}>Remove</button>
			{!separate && <label>
				<input type="checkbox" checked={show} onChange={e => setRecords({ ...records, [id]: e.target.checked })} />
				Include entries
			</label>}
			{separate && <small>Design only · no entries</small>}
		</div>)}
		{missing.map(id => <div className="row" key={id}>
			<small>This app or view is unavailable. Reconnect or continue without it.</small>
			<button onClick={() => remove(id)}>Remove</button>
		</div>)}
		{appPicker && (!newConversation || matches.length > 0) && <div className="row">
			{!newConversation && appPicker}
			{matches.slice(0, 2).map(({ id, title }) =>
				<button key={id} onClick={() => attach(id)}>+ {title}</button>)}
		</div>}
		{!!remote.length && <details><summary>More apps on desktop</summary>{remote}</details>}
	</div>
	const preview = inputs.map(({ id, input, show }) => <details key={id}>
		<summary>{input.title} · {input.view} · {show && "records" in input ? input.records.length + " entries" : "no entries"}</summary>
		<pre className="app-payload">{JSON.stringify(input, null, 2)}</pre>
	</details>)
	return { controls, appPicker, preview, contexts, apps: inputs, blocked: !!missing.length }
}
