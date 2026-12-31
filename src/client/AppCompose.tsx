import { currentContext } from "../request-context"
import { findDesigns, freshStart, starterGuidance } from "../designs"
import { Audience } from "./AppIcons"
import { submitModel, useModelPause } from "./connection"
import { ProviderDetails, type AIProvider } from "./RemoteAI"
import { Plus, ShieldCheck, X } from "lucide-react"
import { useEffect, useRef, useState } from "react"
import { z } from "zod"
import type { Reference } from "../applications"
import { canBind, canEdit, catalog, modelContext } from "../bindings"
import { personalContext } from "../personal-views"
import { isRoot, viewChoices } from "../resource-views"
import type { Action, Application, Item, Workspace } from "../shared"
import type { History } from "../conversation"
import { HistoryPreview } from "./HistoryPreview"
import { useRemoteChoices } from "./Selective"
import { itemNoun, itemType } from "./item-labels"

const accessLabel = {
	read: "Read only",
	edit: "Read and edit",
	model: "AI only",
	view: "Embedded view",
} satisfies Record<Reference["access"], string>

const description = function (item: Item) {
	return (
		item.title +
		" · " +
		itemNoun(item) +
		("history" in item && item.history.length ? " v" + item.history.length : "")
	)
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
			{input.access === "edit" && !levels.includes("edit") && <option disabled value="edit">Editing unavailable</option>}
			{levels.map((mode) => (
				<option key={mode} value={mode}>
					{accessLabel[mode]}
				</option>
			))}
		</select>
	)
}

type Inputs = {
	reload: () => Promise<void>
	provider?: AIProvider
	request: Build
	w: Workspace
	inputs: Reference[]
	app?: Application
	change: (next: Reference[]) => void
	setOwner?: (id?: string) => void
}

// List each resource once. Its records and its views can be selected
// independently, including data from apps with multiple views.
const availableSources = function (items: Item[], { references, personalFor, app }: Build) {
	const roots = items.filter(isRoot)
	const attached = new Set(roots.flatMap((r) => (r.data ? [r.data] : [])))
	const views = viewChoices(items).filter(
		(v) => v.ref.viewId !== app && !references.some((r) => r.access === "view" && r.id === v.ref.viewId),
	)
	return items.flatMap((root) => {
		if (!isRoot(root) && !(root.kind === "data" && !root.replica && !attached.has(root.id))) return []
		const source =
			root.kind === "application" ? items.find((i) => i.id === root.data && i.kind === "data") : root
		const dataset = source && canBind(source) ? source : undefined
		const data =
			dataset &&
			root.id !== (personalFor ?? app) &&
			!references.some((r) => r.id === dataset.id && r.access !== "view")
				? dataset
				: undefined
		const options = views.filter((v) => v.ref.resourceId === root.id)
		if (!data && !options.length) return []
		return [{ root, data, options, entry: dataset ?? root }]
	})
}
type Source = ReturnType<typeof availableSources>[number]
type Add = (id: string, access: "read" | "view") => void

const SourceChoice = function ({ source, add }: { source: Source; add: Add }) {
	const { root, data, options } = source
	return (
		<div className="row">
			<span className="grow">
				{description(root)}
			</span>
			{data && (
				<button onClick={() => add(data.id, "read")}>
					<Plus /> Use data
				</button>
			)}
			{!!options.length && (
				<select value="" onChange={(event) => add(event.target.value, "view")}>
					<option value="" disabled>
						Embed view…
					</option>
					{options.map(({ ref, viewTitle }) => (
						<option key={ref.viewId} value={ref.viewId}>
							{viewTitle}
						</option>
					))}
				</select>
			)}
		</div>
	)
}

const suggestions = z.object({ ids: z.array(z.uuid()), owner: z.uuid().optional() })

const Suggestions = function ({
	provider,
	w,
	sources,
	request,
	add,
	setOwner,
}: {
	provider: AIProvider
	w: Workspace
	sources: Source[]
	request: Build
	add: Add
	setOwner: (id: string) => void
}) {
	const items = sources.map((s) => s.entry)
	const pause = useModelPause()
	const [selected, setSelected] = useState<string[]>([])
	const [busy, setBusy] = useState(false)
	const [error, setError] = useState("")
	const [results, setResults] = useState<z.infer<typeof suggestions>>()
	const suggested = sources.find((s) => s.entry.id === results?.owner)?.root
	const running = useRef<AbortController>(undefined)
	useEffect(() => () => running.current?.abort(), [])
	const ids = items.filter((i) => selected.includes(i.id)).map((i) => i.id)
	const { prompt, model, revision } = request
	const suggestOwner = !request.step && !request.personalFor && !request.app
	const suggest = async function () {
		const controller = new AbortController()
		running.current = controller
		setBusy(true)
		setError("")
		try {
			const response = await submitModel(
				w,
				"/discover",
				{ prompt, model, revision, ids, suggestOwner },
				AbortSignal.any([controller.signal, AbortSignal.timeout(610000)]),
				provider.target,
			)
			if (!controller.signal.aborted)
				setResults(suggestions.parse(Array.isArray(response) ? { ids: response } : response))
		} catch (e) {
			if (!controller.signal.aborted) setError(e instanceof Error ? e.message : "Search failed.")
		} finally {
			setBusy(false)
		}
	}
	if (!model || !prompt.trim() || !items.length) return null
	if (items.length > 50)
		return <small>Narrow the search to 50 items to ask for suggestions.</small>
	return (
		<details>
			<summary>Ask AI to suggest existing work to use</summary>
			{results ? (
				<>
					<p>Choose which suggestions to add. Review their contents before building.</p>
					{suggestOwner &&
						(isRoot(suggested) ? (
							<button onClick={() => setOwner(suggested.id)}>Add a view to {suggested.title}</button>
						) : (
							<small>Suggested destination · New app</small>
						))}
					{!results.ids.length && <small>No matches suggested.</small>}
					{sources
						.filter((s) => results.ids.includes(s.entry.id))
						.map((s) => (
							<SourceChoice key={s.root.id} source={s} add={add} />
						))}
					<button onClick={() => setResults(undefined)}>Review again</button>
				</>
			) : (
				<>
					<p>
						Send your prompt and only the checked titles, types and field names to {provider.description}. No
						records, code or edit permissions are included.
						{suggestOwner && " The model can also suggest a new view for an existing item."}
					</p>
					<ProviderDetails provider={provider} />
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
							Send selected details and suggest
						</button>
					)}
				</>
			)}
		</details>
	)
}

export const nextAlias = function (references: Reference[], app?: Application) {
	const used = new Set([...(app?.disconnected ?? []), ...references.map((r) => r.name)])
	for (let i = 1; i <= 99; i++) if (!used.has("source" + i)) return "source" + i
}

export const AppInputs = function ({ w, provider, inputs, change, request, app, setOwner, reload }: Inputs) {
	const { items } = w
	const [search, setSearch] = useState("")
	const roots = items.filter(isRoot)
	const available = availableSources(items, request)
	const remote = useRemoteChoices(items, w.index, search, reload)
	const hasSources = available.length > 0 || remote.length > 0 || !!search
	const matches = available.filter(({ root, options }) =>
		[description(root), itemType(root), ...options.map((v) => v.viewTitle)]
			.join(" ")
			.toLowerCase()
			.includes(search.trim().toLowerCase()),
	)
	const name = nextAlias(request.references, app)
	const add: Add = function (id, access) {
		if (!name) return
		change([...inputs, { id, name, access }])
		setSearch("")
	}
	const chooseOwner = function (id: string) {
		const root = roots.find((i) => i.id === id)
		const self = root?.data
		if (self) change(inputs.filter((r) => r.id !== self || r.access === "view"))
		setOwner?.(root?.id)
	}
	const owner = roots.find((root) => root.id === (request.personalFor ?? app?.id))
	const self = items.find((i) => i.id === owner?.data)
	const writable = (self && canEdit(self)) || request.references.some((r) => r.access === "edit")
	const chooseDestination = setOwner && !app && roots.length > 0
	const canAdd = request.references.length < 12 && name && hasSources
	if (!chooseDestination && !canAdd && !request.references.length && !owner) return null
	return (
		<div className="app-inputs">
			{owner && (self || request.personalFor) && (
				<div className="row">
					<b className="grow">{request.personalFor ? "View for " : "Records from "}{owner.title}</b>
					{self && <small>{canEdit(self) ? accessLabel.edit : accessLabel.read}</small>}
				</div>
			)}
			{request.references.map((ref) => {
				const item = items.find((i) => i.id === ref.id && canBind(i))
				const added = inputs.includes(ref)
				return (
					<div className="row" key={ref.name}>
						<b className="grow">{item ? description(item) : "Item unavailable"}</b>
						{item && added ? (
							<Access
								item={item}
								input={ref}
								setAccess={(access) => change(inputs.map((r) => (r === ref ? { ...r, access } : r)))}
							/>
						) : <small>{accessLabel[ref.access]}</small>}
						{added && (
							<button onClick={() => change(inputs.filter((r) => r !== ref))}>
								<X /> Remove
							</button>
						)}
					</div>
				)
			})}
			{writable && <small className="danger">Edit access lets the app change the original records.</small>}
			{request.references.length === 12 && <small>Up to 12 inputs per view.</small>}
			{!name && <small>Create a new view to add more inputs.</small>}
			{(chooseDestination || canAdd) && (
				<details>
					<summary>Advanced options</summary>
					{chooseDestination && (
						<label className="row">
							Create
							<select value={request.personalFor ?? ""} onChange={(event) => chooseOwner(event.target.value)}>
								<option value="">New app</option>
								{roots.map((root) => (
									<option key={root.id} value={root.id}>
										New view for {root.title}
									</option>
								))}
							</select>
						</label>
					)}
					{canAdd && (
						<>
							<input
								type="search"
								placeholder="Find apps"
								value={search}
								onChange={(e) => setSearch(e.target.value)}
							/>
							{provider && (
								<Suggestions
									key={JSON.stringify([request.prompt, provider.target, w.revision, search])}
									provider={provider}
									w={w}
									sources={matches}
									request={request}
									add={add}
									setOwner={chooseOwner}
								/>
							)}
							<div className="app-catalog">
								{matches.map((source) => (
									<SourceChoice key={source.root.id} source={source} add={add} />
								))}
								{remote}
								{!matches.length && !remote.length && <small>No matching items.</small>}
							</div>
						</>
					)}
				</details>
			)}
		</div>
	)
}

export type Build = Extract<Action, { op: "build" }>
type Review = {
	compact?: boolean
	provider: AIProvider
	w: Workspace
	request: Build
	history?: History
	app?: Application
	approve: (selectSkills: boolean, designs: string[]) => void
	busy: boolean
}

export const AppReview = function ({ w, provider, request, history, app, approve, busy, compact }: Review) {
	const [selectSkills, setSelectSkills] = useState(!freshStart(request.prompt))
	const [excluded, setExcluded] = useState<string[]>([])
	const task = w.items.find(i => i.kind === "task" && i.id === request.task)
	const options = findDesigns(w, request.prompt, task?.kind === "task" ? currentContext(task) : undefined)
	const ids = options.filter(d => !excluded.includes(d.id)).map(d => d.id)
	let context: ReturnType<typeof modelContext>
	try {
		context = request.personalFor
			? personalContext(w.items, request.personalFor, app, request.references)
			: modelContext(w.items, request.references, app)
	} catch (e) {
		return <p className="danger">{e instanceof Error ? e.message : "Check your inputs before continuing."}</p>
	}
	const { sources, previous } = context
	if (compact && previous) {
		const guidance = starterGuidance(request.prompt)
		return <>
			<small>Generate a proposal with {provider.description}. This sends the current code, fields,
				recent messages and {sources.reduce((n, source) => n + source.records.length, 0)} sample entries.
				You’ll review the result before applying changes.</small>
			<details>
				<summary>View revision inputs</summary>
				<pre className="app-payload">{JSON.stringify({ previous, sources, history }, null, 2)}</pre>
			</details>
			<button className="primary" disabled={busy} onClick={() => approve(guidance.selectSkills, guidance.designs)}>
				Generate proposal
			</button>
		</>
	}
	const owner = w.items.find((item) => item.id === request.personalFor)
	const sharedRecords =
		(owner?.kind === "application" && owner.received) ||
		request.references.some((ref) => w.items.some((i) => i.kind === "data" && i.id === ref.id && i.replica))
	const additions = request.references.slice(app?.bindings.length ?? 0).filter((r) => r.access !== "model")
	return (
		<>
			<p>
				Send this request to <b>{provider.description}</b>.
			</p>
			<ProviderDetails provider={provider} />
			<div className="quote">{request.prompt}</div>
			{!previous && (
				<p>{owner ? "Add a view to " + owner.title : "Create a new app in this conversation"}</p>
			)}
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
					<h3>What AI receives and what the app can do</h3>
					<small>
						Expand each input to review what the model receives. Live data includes hidden records and future
						changes.
					</small>
					{sources.map((source) => (
						<details key={source.name}>
							<summary>
								{source.title} · <b>{accessLabel[source.access]}</b>
								{source.total && ` · AI sees the first ${source.records.length} of ${source.total} entries`}
								{previous && additions.some((r) => r.name === source.name) && " · New input"}
							</summary>
							<pre className="app-payload">{JSON.stringify(source, null, 2)}</pre>
						</details>
					))}
				</section>
			)}
			{sources.some((s) => s.access === "view") && (
				<p>
					Embedded views use each viewer’s own access. Embedding gives this code no access to those records.
				</p>
			)}
			{sharedRecords && (
				<p>
					This request sends shared records to the model. Live access follows the owner’s permissions. Sharing
					this view cannot grant anyone else access to those records.
				</p>
			)}
			{sources.some((r) => r.access === "edit") && (
				<p className="danger">
					Edit access lets generated code change the original records whenever the app runs.
				</p>
			)}
			{sources.some((s) => s.access === "model") && (
				<p>
					The model can copy values marked <b>AI only</b> into code or data. The app has no live access to
					those sources.
				</p>
			)}
			{sources.some((s) => s.hasFiles) && (
				<p>
					Live inputs give the app access to their attached files. The model sees only the entries shown above.
				</p>
			)}
			<p>
				{previous
					? "You’ll preview the proposal and see how it affects your entries before applying it."
					: request.personalFor
						? "Both views stay together in your workspace. The original view stays in place."
						: "This app stays in Apps if you delete this conversation."}
			</p>
			<small>File contents and side chats stay out of this build request.</small>
			{selectSkills && (
				<small>
					D3 may send your request, built-in guides and the design descriptions below to this model
					in one extra call. It may incur charges. Design matches send no entries, code or live connections.
					{!previous && !request.personalFor && !sources.length && !history &&
						" A complete match can use the template locally, including setup and all views. Examples stay out."}
				</small>
			)}
			<Audience w={w} />
			<details className="draft-options">
				<summary>Design guidance{selectSkills && options.length ? " · " + ids.length + " matches" : ""}</summary>
				{selectSkills && options.map(d => <div key={d.id}>
					<label>
						<input type="checkbox" checked={ids.includes(d.id)} disabled={busy} onChange={e =>
							setExcluded(e.target.checked ? excluded.filter(id => id !== d.id) : [...excluded, d.id])} />
						{d.label} · {d.origin}
					</label>
					<small>{d.shape.interactions.join(" · ")}</small>
					<details><summary>What the model sees</summary>
						<pre className="app-payload">{JSON.stringify(d.shape, null, 2)}</pre>
					</details>
				</div>)}
				<label>
					<input
						type="checkbox"
						checked={selectSkills}
						disabled={busy || freshStart(request.prompt)}
						onChange={(event) => setSelectSkills(event.target.checked)}
					/>{" "}
					Let the model choose optional design guidance
				</label>
			</details>
			<button className="primary" disabled={busy} onClick={() => approve(selectSkills, selectSkills ? ids : [])}>
				<ShieldCheck /> {previous ? "Generate proposal" : request.personalFor ? "Add view" : "Build app"}
			</button>
		</>
	)
}
