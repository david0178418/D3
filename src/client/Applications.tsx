import { useState } from "react"
import { ArrowUpRight, Database, History, Unplug, Share2, Home, Copy, Trash2, Check } from "lucide-react"
import type { Program, Reference } from "../applications"
import { Runtime } from "./Runtime"
import { isLocal } from "./offline"
import { isDefault, isRoot, referenceTo, viewRevision } from "../resource-views"
import { currentProgram, records } from "../bindings"
import type { Application, DataResource, Item, Resource, Task } from "../shared"
import type { Panel } from "./api"
import { Compose, Modal } from "./Compose"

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
	if (!app) return <p className="danger">Resource unavailable</p>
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

export const SaveActions = function ({ view, w, send }: Panel & { view: Application | Resource }) {
	const { resourceId, viewId } = referenceTo(view)
	const owner = w.items.find((i) => i.id === resourceId)
	if (!isRoot(owner)) return null
	const active = w.home?.resourceId === owner.id && w.home.viewId === viewId
	return (
		<>
			{owner.temporary && (
				<button
					className="primary"
					onClick={() => send({ op: "keep", id: owner.id, version: owner.history.length })}
				>
					Save to Resources
				</button>
			)}
			{active ? (
				<small className="row">
					<Check /> Home
				</small>
			) : (
				<button onClick={() => send({ op: "setHome", id: owner.id, view: viewId })}>
					<Home /> Set as Home
				</button>
			)}
		</>
	)
}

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
	const otherViews = views.filter((view) => view.id !== selected?.id)
	const canDelete = original
		? !root.temporary && !(root.kind === "application" && root.received) && !!otherViews.length
		: true
	return (
		<>
			<div className="row controls">
				{views.length > 0 && (
					<>
						<select value={selected?.id ?? ""} onChange={(e) => select(e.target.value)}>
							{!root.defaultView && <option value="">Default view</option>}
							{views.map((view) => (
								<option key={view.id} value={view.id}>
									{view.title}
									{root.defaultView === view.id && " · Default"}
								</option>
							))}
						</select>
						{(root.preferredView ?? root.defaultView) === selected?.id ? (
							<small>Opens first</small>
						) : (
							<button
								disabled={busy}
								onClick={() => send({ op: "preferView", id: root.id, view: selected?.id })}
							>
								Make preferred
							</button>
						)}
					</>
				)}
				<SaveActions view={selected ?? root} w={w} send={send} />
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
				<button onClick={() => setCreating(!creating)}>{creating ? "Cancel new view" : "New view"}</button>
			</div>
			{deleting && canDelete && (
				<Modal title="Delete this view?" close={() => setDeleting(undefined)}>
					<p>
						Delete {selected?.title ?? "the default view"} and its code history. {root.title} keeps its
						records and other views. Places using this view will show “Resource unavailable”.
					</p>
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
								Reusable links and invitations to this view will end. Guests with resource or workspace
								access can open the replacement when they have access to its inputs.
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
								select(original ? replacement : (root.defaultView ?? ""))
							}
						}}
					>
						Delete view permanently
					</button>
				</Modal>
			)}
			{creating && (
				<div className="stack">
					<h2>New personal view</h2>
					<small>
						Add a layout to this resource. Choose any extra inputs separately. This view stays in your
						workspace.
					</small>
					<Compose w={w} send={send} busy={busy} personalFor={root.id} reload={reload} />
				</div>
			)}
		</>
	)
}

const RevisionImpact = function ({ app, w }: Pick<Panel, "w"> & { app: Application }) {
	if (!isDefault(w.items, app))
		return <small>Only this personal view will change. Records stay in place.</small>
	const shared = w.shares.some((s) => s.mode === "resource" && s.item === (app.personalFor ?? app.id))
	return (
		<>
			<small>
				Changing the default view ends application invitations tied to this code version. Records stay in
				place.
			</small>
			{shared && (
				<p className="danger">
					Everyone with a direct resource link will receive the new default view and its code. Check the code
					for private information before applying. Personal views stay in place.
				</p>
			)}
		</>
	)
}

export const ApplicationViewer = function ({
	app,
	w,
	send,
	open,
	reload,
	onShare,
	inline = false,
}: Props & { app: Application; onShare: () => void; inline?: boolean }) {
	const [history, setHistory] = useState<number>()
	const [remove, setRemove] = useState<Reference>()
	const [copy, setCopy] = useState<string>()
	const dataId = app.data
	const version = app.history.length
	const past = history && app.history[history - 1]
	const root = w.items.find((i) => i.id === app.personalFor)
	return (
		<div className="card stack">
			<div className="row between">
				<button className="plain" onClick={() => open(app.id)}>
					<h3>{app.title}</h3>
					<ArrowUpRight />
				</button>
				<small>
					{app.personalFor
						? isDefault(w.items, app)
							? "Default view"
							: "Personal view"
						: app.received
							? "Owner’s view"
							: app.temporary
								? "Task only"
								: "Application"}{" "}
					· v{version}
				</small>
			</div>
			<LiveView apps={[app]} w={w} reload={reload} />
			{!app.received && (
				<div className="row controls">
					{inline && <SaveActions view={app} w={w} send={send} />}
					{isDefault(w.items, app) && !app.temporary && (
						<>
							{dataId && root?.kind !== "resource" && (
								<button onClick={() => open(dataId)}>
									<Database /> Record history
								</button>
							)}
							{!app.personalFor && (
								<button disabled={isLocal(w)} onClick={() => setCopy(app.title + " copy")}>
									<Copy /> {isLocal(w) ? "Reconnect to make a copy" : "Make a copy"}
								</button>
							)}
						</>
					)}
					{!app.temporary && !(root?.kind === "application" && root.received) && (
						<button onClick={onShare}>
							<Share2 /> Share view
						</button>
					)}
					{inline &&
						(root?.kind === "application" || root?.kind === "resource") &&
						((root.preferredView ?? root.defaultView) === app.id ? (
							<small>Opens first</small>
						) : (
							<button onClick={() => send({ op: "preferView", id: root.id, view: app.id })}>
								Make preferred
							</button>
						))}
					<button onClick={() => setHistory(version)}>
						<History /> Code versions
					</button>
				</div>
			)}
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
					<button
						className="primary"
						disabled={!copy.trim()}
						onClick={() => send({ op: "copy", id: app.id, version, live: false, title: copy })}
					>
						Save copy
					</button>
				</Modal>
			)}
			{!!app.bindings.length && (
				<details className="app-preview">
					<summary>Connected resources · {app.bindings.length}</summary>
					{app.bindings.map((b) => (
						<div className="row controls app-source" key={b.name}>
							<button className="plain grow" onClick={() => open(b.id)}>
								{findTitle(w.items, b.id)} <ArrowUpRight />
							</button>
							<small>
								{b.name} · {levels[b.access]}
							</small>
							<button onClick={() => setRemove(b)}>
								<Unplug /> Disconnect
							</button>
						</div>
					))}
				</details>
			)}
			{remove && (
				<Modal title="Disconnect this resource?" close={() => setRemove(undefined)}>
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
			{past && (
				<Modal title="Code versions" close={() => setHistory(undefined)}>
					<div className="row">
						{app.history.map((_, i) => (
							<button
								key={i}
								className={i + 1 === history ? "primary" : ""}
								onClick={() => setHistory(i + 1)}
							>
								v{i + 1}
								{i + 1 === version && " · Current"}
							</button>
						))}
					</div>
					<small>Preview with current records · saving disabled</small>
					{history !== version && <RevisionImpact app={app} w={w} />}
					<Runtime workspace={w} key={scopeKey([app]) + history} path={pathOf([app])} program={past} preview />
					<Code program={past} />
					{history !== version && (
						<button
							className="primary"
							onClick={async () => {
								if (await send({ op: "restore", id: app.id, version, from: history, revision: w.revision }))
									setHistory(undefined)
							}}
						>
							Restore v{history} and keep current data
						</button>
					)}
				</Modal>
			)}
		</div>
	)
}

export const ReviewRevision = function ({ task, w, send }: Panel & { task: Task }) {
	const proposal = task.proposal
	if (!proposal) return null
	const app = w.items.find((item) => item.id === proposal.app)
	const current =
		app?.kind === "application" &&
		app.history.length === proposal.version &&
		app.bindings.length === proposal.bindingCount
	return (
		<section className="card stack">
			<h2>Review proposed changes</h2>
			{current ? (
				<>
					<small>Preview with current records · saving disabled</small>
					{proposal.additions?.map((ref) => (
						<p key={ref.name}>
							Connect {findTitle(w.items, ref.id)} · {levels[ref.access]} ({ref.name})
						</p>
					))}
					<Runtime
						workspace={w}
						previewItems={
							proposal.additions &&
							w.items.map((item) =>
								item === app ? { ...app, bindings: [...app.bindings, ...(proposal.additions ?? [])] } : item,
							)
						}
						key={scopeKey([app]) + proposal.id}
						path={pathOf([app])}
						program={proposal.program}
						preview
					/>
					<Code program={proposal.program} />
					<RevisionImpact app={app} w={w} />
				</>
			) : (
				<p className="danger">The application changed. Discard this proposal and ask again.</p>
			)}
			<div className="row">
				{[true, false].map((apply) => (
					<button
						key={String(apply)}
						className={apply ? "primary" : ""}
						disabled={apply && !current}
						onClick={() =>
							send({ op: "review", task: task.id, proposal: proposal.id, apply, revision: w.revision })
						}
					>
						{apply ? "Apply revision" : "Discard proposal"}
					</button>
				))}
			</div>
		</section>
	)
}

export const DataViewer = function ({ data, w, open }: Props & { data: DataResource }) {
	const [past, setPast] = useState<number>()
	const rows = records(data, past)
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
			<div className="data-table">
				<table>
					<thead>
						<tr>
							{data.fields.map((f) => (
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
								{data.fields.map((f) => (
									<td key={f.name}>{String(row.values[f.name])}</td>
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
