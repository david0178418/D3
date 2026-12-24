import { useState } from "react"
import { ArrowUpRight, Database, History, Unplug, Share2 } from "lucide-react"
import type { Program, Reference } from "../applications"
import { Runtime } from "./Runtime"
import { currentProgram, records } from "../bindings"
import type { Application, DataResource, Item, Resource, Task } from "../shared"
import type { Panel } from "./api"
import { Compose, Modal } from "./Compose"

type Props = Panel & { open: (id: string) => void; reload: () => Promise<void> }
const pathOf = function (apps: Application[]) {
	return apps.map((app) => ({ id: app.id, version: app.history.length }))
}

const scopeKey = function (apps: Application[]) {
	return JSON.stringify(apps.map((app) => [app.id, app.history.length, app.bindings]))
}

// Each embedded view gets its own isolated frame. The outer program never
// receives the child's code or channel. Permissions intersect at every level.
const LiveView = function ({ apps, w, reload }: Pick<Props, "w" | "reload"> & { apps: Application[] }) {
	const [closed, setClosed] = useState(false)
	const app = apps.at(-1)
	if (!app || apps.length > 6 || new Set(apps.map((i) => i.id)).size !== apps.length)
		return <p className="danger">This view is unavailable, too deeply nested or circular.</p>
	const parents = apps.slice(0, -1)
	if (parents.some((p) => !p.bindings.some((b) => b.id === app.id && b.access === "view")))
		return <p className="danger">Access to this nested view is unavailable.</p>
	return (
		<>
			{app.disconnected.map((name) => (
				<p className="danger" key={name}>
					{name} unavailable · Access was removed.
				</p>
			))}
			<Runtime workspace={w} path={pathOf(apps)} program={currentProgram(app)} reload={reload} onClosed={setClosed} />
			{!closed &&
				app.bindings
					.filter((b) => b.access === "view")
					.map((b) => {
						const child = w.items.find((item) => item.id === b.id)
						return child?.kind === "application" ? (
							<section className="nested-app stack" key={child.id}>
								<h3>{child.title}</h3>
								<LiveView key={scopeKey([child])} apps={[...apps, child]} w={w} reload={reload} />
							</section>
						) : (
							<p key={b.name} className="danger">
								{b.name} · View unavailable
							</p>
						)
					})}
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
	root: Application | Resource
	busy: boolean
	selected?: Application
	select: (id: string) => void
}

export const ViewPicker = function ({ root, w, send, busy, selected, select }: ViewChoice) {
	const [creating, setCreating] = useState(false)
	const views = w.items.filter((i) => i.kind === "application" && i.personalFor === root.id)
	return (
		<>
			<div className="row controls">
				{views.length > 0 && (
					<>
						<select value={selected?.id ?? ""} onChange={(e) => select(e.target.value)}>
							<option value="">Default view</option>
							{views.map((view) => (
								<option key={view.id} value={view.id}>
									{view.title}
								</option>
							))}
						</select>
						{root.preferredView === selected?.id ? (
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
				<button onClick={() => setCreating(!creating)}>{creating ? "Cancel new view" : "New view"}</button>
			</div>
			{creating && (
				<div className="stack">
					<h2>New personal view</h2>
					<small>Choose another layout for these records. Only your workspace will see it.</small>
					<Compose w={w} send={send} busy={busy} personalFor={root.id} />
				</div>
			)}
		</>
	)
}

const RevisionImpact = function ({ app, w }: Pick<Panel, "w"> & { app: Application }) {
	if (app.personalFor) return <small>Only this personal view will change. Records stay in place.</small>
	const shared = w.shares.some((s) => s.mode === "resource" && s.item === app.id)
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
	const version = app.history.length
	const past = history && app.history[history - 1]
	const root = w.items.find((i) => i.id === app.personalFor)
	return (
		<div className="card stack">
			<div className="row between">
				<button className="plain" onClick={() => open(app.personalFor ?? app.id)}>
					<h3>{app.title}</h3>
					<ArrowUpRight />
				</button>
				<small>
					{app.personalFor ? "Personal view" : app.received ? "Owner’s view" : "Application"} · v{version}
				</small>
			</div>
			<LiveView key={scopeKey([app])} apps={[app]} w={w} reload={reload} />
			{!app.received && (
				<div className="row controls">
					{!app.personalFor && (
						<>
							<button onClick={() => open(app.data)}>
								<Database /> Record history
							</button>
							<button onClick={onShare}>
								<Share2 /> Share application
							</button>
						</>
					)}
					{inline &&
						(root?.kind === "application" || root?.kind === "resource") &&
						(root.preferredView === app.id ? (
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
						{app.title} and the views inside it will lose access to {findTitle(w.items, remove.id)}. Any
						controls that rely on it may stop working. The original records stay in place.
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
								if (await send({ op: "restore", id: app.id, version, from: history })) setHistory(undefined)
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
					<Runtime
						workspace={w}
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
						onClick={() => send({ op: "review", task: task.id, proposal: proposal.id, apply })}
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
