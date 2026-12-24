import { useModelPause } from "./connection"
import { PlanUsage } from "./ChatGPT"
import { destination } from "../providers"
import { Plus, ShieldCheck, X } from "lucide-react"
import { useEffect, useRef, useState } from "react"
import { z } from "zod"
import { call } from "./api"
import type { Reference } from "../applications"
import { canBind, canEdit, catalog, modelContext } from "../bindings"
import { personalContext } from "../personal-views"
import { latest, type Action, type Application, type Item, type Workspace } from "../shared"
import type { History } from "../conversation"
import { HistoryPreview } from "./HistoryPreview"

const accessLabel = {
	read: "Read only",
	edit: "Read and edit",
	model: "Model only",
	view: "Show view",
} satisfies Record<Reference["access"], string>

const description = function (item: Item) {
	const kind = item.kind === "resource" ? latest(item).kind : item.kind
	const snapshot = item.kind === "resource" && item.fixed ? " snapshot" : ""
	return item.title + " · " + kind + snapshot + ("history" in item ? " v" + item.history.length : "")
}

const Access = function ({
	item,
	input,
	setAccess,
}: {
	item: Item
	input: Reference
	setAccess: (access: Reference["access"]) => void
}) {
	if (input.access === "view") return <small>{accessLabel.view}</small>
	const levels: Reference["access"][] = canEdit(item) ? ["read", "edit", "model"] : ["read", "model"]
	return (
		<select
			value={input.access}
			onChange={(e) => {
				const access = levels.find((mode) => mode === e.target.value)
				if (access) setAccess(access)
			}}
		>
			{levels.map((mode) => (
				<option key={mode} value={mode}>
					{accessLabel[mode]}
				</option>
			))}
		</select>
	)
}

type Inputs = {
	request: Build
	w: Workspace
	inputs: Reference[]
	change: (next: Reference[]) => void
}

const Suggestions = function ({
	w,
	items,
	request,
	add,
}: {
	w: Workspace
	items: Item[]
	request: Build
	add: (item: Item) => void
}) {
	const pause = useModelPause()
	const [selected, setSelected] = useState<string[]>([])
	const [busy, setBusy] = useState(false)
	const [error, setError] = useState("")
	const [results, setResults] = useState<string[]>()
	const running = useRef<AbortController>(undefined)
	useEffect(() => () => running.current?.abort(), [])
	const ids = items.filter((i) => selected.includes(i.id)).map((i) => i.id)
	const { prompt, model, revision } = request
	const suggest = async function () {
		const controller = new AbortController()
		running.current = controller
		setBusy(true)
		setError("")
		try {
			const response = await call(
				"/discover",
				{ prompt, model, revision, ids },
				AbortSignal.any([controller.signal, AbortSignal.timeout(610000)]),
			)
			if (!controller.signal.aborted) setResults(z.array(z.uuid()).parse(response))
		} catch (e) {
			if (!controller.signal.aborted) setError(e instanceof Error ? e.message : "Search failed.")
		} finally {
			setBusy(false)
		}
	}
	if (!model || !prompt.trim() || !items.length) return null
	if (items.length > 50)
		return <small>Narrow the search to 50 resources to ask the model for suggestions.</small>
	return (
		<details>
			<summary>Ask the model to suggest resources</summary>
			{results ? (
				<>
					<p>Choose which suggestions to add. Review their contents before building.</p>
					{!results.length && <small>No matches suggested.</small>}
					{items
						.filter((i) => results.includes(i.id))
						.map((i) => (
							<button className="plain" key={i.id} onClick={() => add(i)}>
								<Plus /> {description(i)}
							</button>
						))}
					<button onClick={() => setResults(undefined)}>Review again</button>
				</>
			) : (
				<>
					<p>
						Send your prompt and only the checked titles, types and field names to {destination(model)}. No
						records, code or edit permissions are included.
					</p>
					<PlanUsage w={w} model={model} />
					<div className="app-catalog catalog-selection">
						<label>
							<input
								type="checkbox"
								disabled={busy}
								checked={ids.length === items.length}
								onChange={(e) => setSelected(e.target.checked ? items.map((item) => item.id) : [])}
							/>
							<b>Select all shown</b>
						</label>
						{catalog(
							items,
							items.map((i) => i.id),
						).map((entry, index) => {
							const item = items[index]
							if (!item) return null
							return (
								<label key={item.id}>
									<input
										type="checkbox"
										disabled={busy}
										checked={ids.includes(item.id)}
										onChange={(e) =>
											setSelected(
												e.target.checked ? [...selected, item.id] : selected.filter((id) => id !== item.id),
											)
										}
									/>
									<span>
										{entry.title} · {entry.kind}
										<small>{entry.fields.map((f) => f.name + " (" + f.type + ")").join(", ")}</small>
									</span>
								</label>
							)
						})}
					</div>
					{error && <p className="danger">{error}</p>}
					{busy ? (
						<button onClick={() => running.current?.abort()}>Stop search</button>
					) : (
						<button disabled={!!pause || !ids.length} onClick={suggest}>
							Allow once and suggest
						</button>
					)}
				</>
			)}
		</details>
	)
}

export const AppInputs = function ({ w, inputs, change, request }: Inputs) {
	const { items } = w
	const [search, setSearch] = useState("")
	const available = items.filter((item) => canBind(item) && !inputs.some((r) => r.id === item.id))
	const matches = available.filter((item) =>
		description(item).toLowerCase().includes(search.trim().toLowerCase()),
	)
	const add = function (item: Item) {
		change([
			...inputs,
			{
				id: item.id,
				name: "source" + (inputs.length + 1),
				access: item.kind === "application" ? "view" : "read",
			},
		])
		setSearch("")
	}
	const remove = function (id: string) {
		change(inputs.filter((r) => r.id !== id).map((r, i) => ({ ...r, name: "source" + (i + 1) })))
	}
	const missing = function (item: Application) {
		const dependencies = [item.data, ...item.bindings.map((r) => r.id)]
		return dependencies
			.filter((id) => !inputs.some((r) => r.id === id && r.access !== "model"))
			.map((id) => items.find((i) => i.id === id)?.title ?? "Unavailable resource")
	}
	if (!available.length && !inputs.length) return null
	return (
		<div className="app-inputs">
			{inputs.map((ref) => {
				const item = items.find((i) => i.id === ref.id && canBind(i))
				const missingInputs = item?.kind === "application" ? missing(item) : []
				return (
					<div key={ref.id}>
						<div className="row">
							<b className="grow">{item ? description(item) : "Resource unavailable"}</b>
							{item && (
								<Access
									item={item}
									input={ref}
									setAccess={(access) => change(inputs.map((r) => (r === ref ? { ...r, access } : r)))}
								/>
							)}
							<button onClick={() => remove(ref.id)}>
								<X /> Remove
							</button>
						</div>
						{!!missingInputs.length && (
							<small>Also add {missingInputs.join(", ")} to show this view’s inputs.</small>
						)}
					</div>
				)
			})}
			{inputs.length === 12 && <small>Up to 12 resources per app.</small>}
			{inputs.length < 12 && !!available.length && (
				<details>
					<summary>Add saved resources</summary>
					<input
						type="search"
						placeholder="Find a resource by name or type"
						value={search}
						onChange={(e) => setSearch(e.target.value)}
					/>
					<Suggestions
						key={JSON.stringify([request.prompt, request.model, w.providerSession, search])}
						w={w}
						items={matches}
						request={request}
						add={add}
					/>
					<div className="app-catalog">
						{matches.map((item) => (
							<button className="plain" key={item.id} onClick={() => add(item)}>
								<Plus /> {description(item)}
							</button>
						))}
						{!matches.length && <small>No matching resources.</small>}
					</div>
				</details>
			)}
		</div>
	)
}

export type Build = Extract<Action, { op: "build" }>
type Review = {
	w: Workspace
	request: Build
	history?: History
	app?: Application
	approve: (selectSkills: boolean) => void
	busy: boolean
}

export const AppReview = function ({ w, request, history, app, approve, busy }: Review) {
	const [selectSkills, setSelectSkills] = useState(true)
	let context: ReturnType<typeof modelContext>
	try {
		context = request.personalFor
			? personalContext(w.items, request.personalFor, app)
			: modelContext(w.items, request.references, app)
	} catch (e) {
		return <p className="danger">{e instanceof Error ? e.message : "Check your inputs before continuing."}</p>
	}
	const { sources, previous } = context
	return (
		<>
			<p>
				Send this request to <b>{destination(request.model)}</b>.
			</p>
			<PlanUsage w={w} model={request.model} />
			<div className="quote">{request.prompt}</div>
			<HistoryPreview history={history} />
			{history && <small>Details from this conversation can appear in the generated code or records.</small>}
			{previous && (
				<details>
					<summary>Current code and fields · {app?.title}</summary>
					<pre className="app-payload">{JSON.stringify(previous, null, 2)}</pre>
				</details>
			)}
			{!!sources.length && (
				<section className="app-preview">
					<h3>
						{request.personalFor
							? "All current records, including hidden items"
							: "Model inputs and app access"}
					</h3>
					<small>
						Expand each input to review what the model receives. Live access includes future changes.
					</small>
					{sources.map((source) => (
						<details key={source.name}>
							<summary>
								{source.title} · <b>{accessLabel[source.access]}</b>
							</summary>
							<pre className="app-payload">{JSON.stringify(source, null, 2)}</pre>
						</details>
					))}
				</section>
			)}
			{(request.personalFor ? sources : request.references).some((r) => r.access === "edit") && (
				<p className="danger">
					Edit access lets generated code change the original records whenever the app runs.
				</p>
			)}
			{sources.some((s) => s.access === "model") && (
				<p>
					The model can copy values marked <b>Model only</b> into code or data. The app has no live access to
					those sources.
				</p>
			)}
			{sources.some((s) => s.kind === "compare" && s.access === "read") && (
				<p>
					The app can read the selected images. The model receives the input details above without image
					pixels.
				</p>
			)}
			<p>
				{previous
					? "You’ll review the proposed revision before applying it. Saved records stay in place."
					: request.personalFor
						? "D3 saves this view for your workspace. It uses the same records and leaves the default view in place."
						: "D3 saves the app and its own editable records separately."}
			</p>
			<small>Image attachments and side chats stay out. This approval covers one build.</small>
			<label>
				<input
					type="checkbox"
					checked={selectSkills}
					disabled={busy}
					onChange={(event) => setSelectSkills(event.target.checked)}
				/>
				Let the model choose built-in skills
			</label>
			{selectSkills && (
				<small>
					Before generation, D3 may send your prompt and skill descriptions to the same model.
					This extra call may incur charges.
				</small>
			)}
			<button className="primary" disabled={busy} onClick={() => approve(selectSkills)}>
				<ShieldCheck /> {request.personalFor && !previous ? "Allow once and save view" : "Allow once"}
			</button>
		</>
	)
}
