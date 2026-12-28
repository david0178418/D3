import { stage, stageLayout } from "../app-evolution"
import { historyView, recoverSnapshot } from "../app-history"
import { definitionAt } from "../layout-data"
import { useMemo, useState } from "react"
import { ArrowUpRight, History, Unplug, Copy, Trash2, PanelsTopLeft } from "lucide-react"
import type { Program, Reference } from "../applications"
import { Runtime } from "./Runtime"
import { isLocal } from "./offline"
import { isDefault, storedViews, viewRevision } from "../resource-views"
import { currentProgram, records } from "../bindings"
import type { Application, DataResource, Item, Resource, Task } from "../shared"
import type { Panel } from "./api"
import { catalog, viewName } from "./item-labels"
import { Audience } from "./AppIcons"
import { Compose, Modal } from "./Compose"
import { useSharingPause } from "./connection"

type Props = Panel & { open: (id: string) => void; reload: () => Promise<void> }
const pathOf = function (apps: Application[]) {
	return apps.map(viewRevision)
}

const scopeKey = function (apps: Application[]) {
	return JSON.stringify(apps.map((app) => [viewRevision(app), app.bindings]))
}

export const LiveView = function ({
	apps,
	w,
	reload,
}: Pick<Props, "w" | "reload"> & { apps: Application[] }) {
	const app = apps.at(-1)
	if (!app) return <p className="danger">This app is unavailable.</p>
	return (
		<>
			{app.disconnected.map((name) => (
				<p className="danger" key={name}>
					{name} unavailable · Access was removed.
				</p>
			))}
			<Runtime
				key={scopeKey(apps)}
				workspace={w}
				path={pathOf(apps)}
				program={currentProgram(app)}
				reload={reload}
			/>
		</>
	)
}

export const Code = function ({ program }: { program: Program }) {
	return (
		<details>
			<summary>Review code</summary>
			{Object.entries(program).map(([name, text]) => (
				<div key={name}>
					<small>{name.toUpperCase()}</small>
					<pre className="app-payload">{text}</pre>
				</div>
			))}
		</details>
	)
}

const findTitle = function (items: Item[], id: string) {
	return items.find((item) => item.id === id)?.title ?? "Unavailable"
}
const levels = { read: "Read only", edit: "Read and edit", view: "Embedded view", model: "Model only" }

type ViewChoice = Panel & {
	reload: () => Promise<void>
	root: Application | Resource
	busy: boolean
	selected?: Application
	select: (id: string) => void
}

export const ViewPicker = function ({ root, w, send, busy, selected, select, reload }: ViewChoice) {
	const [creating, setCreating] = useState(false)
	const [deleting, setDeleting] = useState<string>()
	const [replacement, setReplacement] = useState("")
	const views = w.items.filter((i) => i.kind === "application" && i.personalFor === root.id)
	const original = !selected || selected.id === root.defaultView
	const id = selected?.id ?? root.id
	const placements = deleting ? catalog(w, Date.now()).filter(item => {
		if (item.kind !== "application" || item.id === root.id || item.personalFor === root.id) return false
		if ("dependencies" in item) return item.dependencies.includes(id)
		if (item.bindings.some(binding => binding.id === id && binding.access === "view")) return true
		const data = w.items.find(entry => entry.id === item.data)
		return data?.kind === "data" && storedViews(data).some(ref => ref.resourceId === root.id && ref.viewId === id)
	}) : []
	const otherViews = views.filter((view) => view.id !== selected?.id)
	const canDelete = original
		? !(root.kind === "application" && root.received) && !!otherViews.length
		: true
	return (
		<>
			<div className="row controls">
				{views.length > 0 && (
					<>
						<span>{viewName(selected ?? root)}</span>
						{(root.preferredView ?? root.defaultView) === selected?.id ? (
							<small>Opens first</small>
						) : (
							<button
								disabled={busy}
								onClick={() => send({ op: "preferView", id: root.id, view: selected?.id })}
							>
								Open this view first
							</button>
						)}
					</>
				)}
				{canDelete && (
					<button
						onClick={() => {
							setReplacement("")
							setDeleting(w.revision)
						}}
					>
						<Trash2 /> Delete view
					</button>
				)}
				<button onClick={() => setCreating(!creating)}>
					<PanelsTopLeft /> {creating ? "Cancel new view" : "Create another view"}
				</button>
			</div>
			{deleting && canDelete && (
				<Modal title="Delete this view?" close={() => setDeleting(undefined)}>
					<p>
						Delete {selected?.title ?? "the default view"} and its code history. {root.title} keeps its
						records and other views.
					</p>
					{w.home?.viewId === id && <p className="danger">This device’s Home will be unavailable until you choose a new Home.</p>}
					{placements.length > 0 && <p>Referenced by {placements.map(app => app.title).join(", ")}.</p>}
					<p>Cards using this view will stop working. Invitations to this view will end.</p>
					{original && (
						<>
							<label>
								Replacement default view
								<select value={replacement} onChange={(e) => setReplacement(e.target.value)}>
									<option value="">Choose a replacement</option>
									{otherViews.map((view) => (
										<option key={view.id} value={view.id}>
											{view.title}
										</option>
									))}
								</select>
							</label>
							<p className="danger">
								Reusable links to this app will end. Guests with access to {root.title} or
								your workspace can open the replacement when they have access to its inputs.
							</p>
						</>
					)}
					{deleting !== w.revision && <p>Work changed. Reopen this preview and check again.</p>}
					<button
						className="danger"
						disabled={busy || deleting !== w.revision || (original && !replacement)}
						onClick={async () => {
							const result = original
								? await send({ op: "replaceDefault", id: root.id, replacement, revision: deleting })
								: selected &&
									(await send({ op: "life", action: "delete", id: selected.id, revision: deleting }))
							if (result) {
								setDeleting(undefined)
								select(original ? replacement : (root.defaultView ?? root.id))
							}
						}}
					>
						Delete view permanently
					</button>
				</Modal>
			)}
			{creating && (
				<div className="stack">
					<h2>New view for {root.title}</h2>
					<small>
						{(root.kind === "resource" || root.data) && "The new view uses the same data as the original. "}
						It stays in your workspace. Choose any additional inputs separately.
					</small>
					<Compose w={w} send={send} busy={busy} personalFor={root.id} reload={reload} />
				</div>
			)}
		</>
	)
}

const RevisionImpact = function ({ app, w }: Pick<Panel, "w"> & { app: Application }) {
	const primary = isDefault(w.items, app)
	const shared = primary && w.shares.some((s) => s.mode === "resource" && s.item === (app.personalFor ?? app.id))
	const invited = w.sharedIds?.includes(app.id)
	return (
		<>
			<small>
				{primary ? "Changing this view ends reusable app links tied to this code version." :
					"This changes one view."} Records stay in place.
			</small>
			{invited && (
				<p className="danger">
					Guests invited to this view keep access. They can see its new code and any newly connected
					data, including hidden entries. Editors can change inputs that allow editing.
					Check the code and inputs before applying.
				</p>
			)}
			{shared && (
				<p className="danger">
					Everyone with a direct link to this item will receive the new default view and its code.
					Check the code for private information before applying. Personal views stay in place.
				</p>
			)}
		</>
	)
}

type AppProps = Pick<Props, "w" | "send" | "open"> & { app: Application }

export const ApplicationCopy = function ({ app, w, send }: AppProps) {
	const [copy, setCopy] = useState<string>()
	if (app.received || app.personalFor || app.defaultView) return null
	const version = app.history.length
	return (
		<>
			<button disabled={isLocal(w)} onClick={() => setCopy((app.title + " copy").slice(0, 200))}>
				<Copy /> {isLocal(w) ? "Reconnect to make a copy" : "Make a copy"}
			</button>
			{copy !== undefined && (
				<Modal title="Make an independent copy" close={() => setCopy(undefined)}>
					<label>
						Name
						<input value={copy} maxLength={200} onChange={(e) => setCopy(e.target.value)} />
					</label>
					<p>
						Copy the current default view and records. Connected sources stay live. Other views, history and
						invitations stay with the original.
					</p>
					<Audience w={w} />
					<button
						className="primary"
						disabled={!copy.trim()}
						onClick={() => send({ op: "copy", id: app.id, version, live: false, title: copy })}
					>
						Save copy
					</button>
				</Modal>
			)}
		</>
	)
}

export const Connections = function ({ app, w, send, open }: AppProps) {
	const [remove, setRemove] = useState<Reference>()
	const version = app.history.length
	if (app.received) return null
	return (
		<>
			{app.bindings.length > 0 && (
				<div>
					<small>Connected to this view</small>
					{app.bindings.map((b) => {
						const owner = w.items.find(item => item.kind === "application" && !item.personalFor && item.data === b.id)
						return <div className="row controls app-source" key={b.name}>
							<button className="plain grow" onClick={() => open(owner?.id ?? b.id)}>
								{owner?.title ?? findTitle(w.items, b.id)} <ArrowUpRight />
							</button>
							<small>
								{b.name} · {levels[b.access]}
							</small>
							<button onClick={() => setRemove(b)}>
								<Unplug /> Disconnect
							</button>
						</div>
					})}
				</div>
			)}
			{remove && (
				<Modal title="Disconnect this item?" close={() => setRemove(undefined)}>
					<p>
						{app.title} will lose its connection to {findTitle(w.items, remove.id)}. Any controls that rely on
						it may stop working. The original records stay in place.
					</p>
					<button
						className="danger"
						onClick={async () => {
							if (await send({ op: "unbind", id: app.id, version, name: remove.name, target: remove.id }))
								setRemove(undefined)
						}}
					>
						Disconnect
					</button>
				</Modal>
			)}
		</>
	)
}

export const AppHistory = function ({ app, w, send }: AppProps) {
	const [history, setHistory] = useState<number>()
	const version = app.history.length
	const past = history && app.history[history - 1]
	if (app.received) return null
	return (
		<>
			<button onClick={() => setHistory(version)}>
				<History /> App history · v{version}
			</button>
			{past && history && (
				<Modal title="App history" close={() => setHistory(undefined)}>
					<div className="row controls">
						{app.history.map((_, i) => (
							<button key={i} className={i + 1 === history ? "primary" : ""} onClick={() => setHistory(i + 1)}>
								v{i + 1}{i + 1 === version && " · Current"}
							</button>
						))}
					</div>
					<EarlierVersion key={history} app={app} w={w} send={send} from={history} close={() => setHistory(undefined)} />
				</Modal>
			)}
		</>
	)
}

const EarlierVersion = function ({ app, w, send, from, close }: Pick<Panel, "w" | "send"> & {
	app: Application; from: number; close: () => void
}) {
	const { program, view, works, snapshot } = historyView(w.items, app, from)
	const [copy, setCopy] = useState(!works)
	const recovered = useMemo(() => copy && snapshot && recoverSnapshot(w.items, app, from, app.updated),
		[copy, w.items, app, from, !!snapshot])
	const preview = recovered ? recovered.app : view
	const items = recovered ? [...w.items, recovered.data, recovered.app] : w.items.map((i) => i.id === app.id ? view : i)
	const current = from === app.history.length
	return (
		<div className="stack">
			{!works && <p>The old view cannot use all of today’s records. {snapshot
				? "Keep the current app and recover an earlier copy."
				: "No complete copy is available for this version. Choose another version or revise the current view."}</p>}
			{!current && snapshot && works && (
				<div className="row controls">
					<button className={!copy ? "primary" : ""} onClick={() => setCopy(false)}>Use today’s records</button>
					<button className={copy ? "primary" : ""} onClick={() => setCopy(true)}>Earlier records</button>
				</div>
			)}
			{!current && !copy && <RevisionImpact app={app} w={w} />}
			{recovered && (
				<>
					<p>Recover {records(recovered.data).length} earlier entries as a separate app. Newer edits stay in {app.title}.
						Connections and invitations stay with the original.</p>
					<Audience w={w} />
				</>
			)}
			{(recovered || works) && <>
				<small>Preview with {recovered ? "earlier" : "current"} records · saving disabled</small>
				<Runtime key={preview.id + from} workspace={w} previewItems={items} path={pathOf([preview])} program={program} preview />
			</>}
			<Code program={program} />
			{!current && (recovered || works) && (
				<button className="primary" disabled={!!recovered && isLocal(w)} onClick={async () => {
					if (await send({ op: "restore", id: app.id, version: app.history.length, from,
						snapshot: recovered ? true : undefined, revision: w.revision })) close()
				}}>
					{recovered ? isLocal(w) ? "Reconnect to save the recovered copy" : "Save recovered copy"
						: "Restore v" + from + " and keep current data"}
				</button>
			)}
		</div>
	)
}

export const ReviewRevision = function ({ task, w, send, revise }: Panel & { task: Task; revise?: () => void }) {
	const pause = useSharingPause()
	const [confirmed, setConfirmed] = useState("")
	const proposal = task.proposal
	const draft = useMemo(() => {
		if (!proposal) return
		try {
			const root = w.items.find((item) => item.id === proposal.app)
			if (!proposal.accessStamp && (proposal.additions?.length || proposal.bindingCount))
				return "Choose Revise request to check the current fields and sharing for these connections."
			if (!proposal.plan && root?.kind === "application") return stageLayout(w.items, root, proposal, task.updated)
			return stage(w.items, proposal, task.updated)
		} catch (error) {
			return error instanceof Error ? error.message : "Reopen this app to review the change."
		}
	}, [proposal, task.updated, w.items])
	if (!proposal) return null
	const { plan } = proposal
	const original = w.items.find((i) => i.id === proposal.app)
	const source = original?.kind === "application" ? w.items.find((i) => i.id === original.data) : original
	const current = (original?.kind === "application" || original?.kind === "resource") &&
		original.history.length === proposal.version &&
		(!plan || ((source?.kind === "data" || source?.kind === "resource") && source.history.length === plan.at)) &&
		(original.kind === "resource" || original.bindings.length === proposal.bindingCount)
	const app = typeof draft === "object" ? draft.app : original?.kind === "application" ? original : undefined
	const needsSync = !!pause && (!!plan || !!proposal.additions?.length || w.sharedIds?.includes(proposal.app))
	const copy = plan?.change.mode === "copy"
	const retire = plan?.change.retire ?? []
	const canApply = current && app && typeof draft !== "string"
	const review = function (apply: boolean) {
		return send({ op: "review", task: task.id, proposal: proposal.id, apply,
			confirmRetire: confirmed === proposal.id, revision: w.revision })
	}
	return (
		<section className="card stack">
			<h2>Review proposed changes</h2>
			{canApply && app ? (
				<>
					{plan && <p>{copy
						? "Save " + app.title + " as a separate app. These records are imported once. " +
							(proposal.additions?.length ? "The connections below stay live." : "Changes in either app stay there.")
						: "Keep editing " + app.title + " here. Earlier versions stay in App history."}</p>}
					{plan?.change.assumption && <p><b>Assumption</b> · {plan.change.assumption}</p>}
					{typeof draft === "object" && <small>{draft.descriptions.join(" ")}</small>}
					{proposal.additions?.map((ref) => (
						<p key={ref.name}>Connect {findTitle(w.items, ref.id)} · {levels[ref.access]} ({ref.name})</p>
					))}
					{proposal.impact?.map((notice, i) => <p className="danger" key={i}>{notice}</p>)}
					{copy && <Audience w={w} />}
					{!!retire.length && <label className="row">
						<input type="checkbox" checked={confirmed === proposal.id}
							onChange={(e) => setConfirmed(e.target.checked ? proposal.id : "")} />
						Remove {retire.join(", ")} from current records. Earlier versions keep those values.
					</label>}
					<small>Preview with {plan ? "proposed" : "current"} records · saving disabled</small>
					<Runtime workspace={w}
						previewItems={typeof draft === "object" ? draft.items : undefined}
						key={proposal.id} path={pathOf([app])} program={proposal.program} preview />
					<Code program={proposal.program} />
					{!plan && !proposal.impact && <RevisionImpact app={app} w={w} />}
					{needsSync && <p className="danger">Finish syncing with the desktop before applying this revision.</p>}
				</>
			) : <p className="danger">{typeof draft === "string" ? draft : "The app or its entries changed. Review a new proposal using the latest entries."}</p>}
			<div className="row controls">
				<button className="primary" disabled={!canApply || needsSync || (!!retire.length && confirmed !== proposal.id)}
					onClick={() => review(true)}>
					{copy ? "Save separate app" : "Apply revision"}
				</button>
				{revise && <button onClick={async () => {
					if (await review(false)) revise()
				}}>Revise request</button>}
				<button onClick={() => review(false)}>Discard proposal</button>
			</div>
		</section>
	)
}

export const DataViewer = function ({ data, w, open }: Props & { data: DataResource }) {
	const [past, setPast] = useState<number>()
	const [collection, select] = useState("self")
	const definition = definitionAt(data, past)
	const group = definition.collections?.find((c) => c.name === collection)
	const fields = group?.fields ?? definition.fields
	const rows = records(data, past).filter((r) => r.collection === group?.name)
	const linked = w.items.filter(
		(i) =>
			i.kind === "application" &&
			!i.personalFor &&
			(i.data === data.id || i.bindings.some((b) => b.id === data.id)),
	)
	return (
		<section className="card stack">
			<div className="row between">
				<h2>{rows?.length} records</h2>
				<select value={past ?? ""} onChange={(e) => setPast(Number(e.target.value) || undefined)}>
					<option value="">Current · v{data.history.length}</option>
					{data.history.slice(0, -1).map((_, i) => (
						<option key={i} value={i + 1}>
							Version {i + 1}
						</option>
					))}
				</select>
			</div>
			{!!definition.collections?.length && <label>Entries
				<select value={group?.name ?? "self"} onChange={(e) => select(e.target.value)}>
					<option value="self">Main entries</option>
					{definition.collections.map((c) => <option key={c.id}>{c.name}</option>)}
				</select>
			</label>}
			<div className="data-table">
				<table>
					<thead>
						<tr>
							{fields.map((f) => (
								<th key={f.name}>
									{f.name}
									<small>{f.type}</small>
								</th>
							))}
						</tr>
					</thead>
					<tbody>
						{rows?.map((row) => (
							<tr key={row.id}>
								{fields.map((f) => (
									<td key={f.name}>{Object.hasOwn(row.values, f.name) ? String(row.values[f.name]) : "Unknown"}</td>
								))}
							</tr>
						))}
					</tbody>
				</table>
			</div>
			{!!linked.length && <small>Used in</small>}
			{linked.map((item) => (
				<button className="plain" key={item.id} onClick={() => open(item.id)}>
					{item.title}
					<ArrowUpRight />
				</button>
			))}
		</section>
	)
}
