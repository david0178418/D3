import { useEffect, useRef, useState } from "react"
import { ArrowUpRight, Database, History, Unplug } from "lucide-react"
import { flushSync } from "react-dom"
import { z } from "zod"
import {
	rowSchema,
	type AppInput,
	type Mutation,
	type Program,
	type Reference,
	type ViewPath,
} from "../applications"
import { currentProgram, records } from "../bindings"
import type { Application, DataResource, Item, Task } from "../shared"
import { call, type Panel } from "./api"
import { Modal } from "./Compose"
import { Isolated } from "./Isolated"

type Props = Panel & { open: (id: string) => void; reload: () => Promise<void> }
const inputsSchema = z.array(
	z.strictObject({
		name: z.string(),
		writable: z.boolean(),
		error: z.string().optional(),
		// Read-only image records may exceed the editable string limit.
		rows: z.array(
			rowSchema.extend({ values: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])) }),
		),
	}),
)

const readOnly = function (inputs: AppInput[]) {
	return inputs.map((input) => ({ ...input, writable: false }))
}

type FrameProps = {
	path: ViewPath
	program: Program
	revision: string
	preview?: boolean
	onClosed?: (closed: boolean) => void
	reload?: () => Promise<void>
}
const Runtime = function ({ path, program, revision, preview, onClosed, reload }: FrameProps) {
	const [inputs, setInputs] = useState<AppInput[]>()
	const [error, setError] = useState("")
	const [closed, setClosed] = useState(false)
	const sequence = useRef(0)
	const rendered = useRef(0)
	const alive = useRef(true)
	const [attempt, refresh] = useState(0)
	useEffect(() => {
		alive.current = true
		return () => {
			alive.current = false
		}
	}, [])
	// The containing component remounts on code or grant changes. Workspace
	// revision is an invalidation signal only. Read through the scoped host API.
	const [mountedPath] = useState(path)
	useEffect(() => {
		if (closed) return
		const id = ++sequence.current
		void call("/application", { path: mountedPath })
			.then((response) => {
				if (id !== sequence.current) return
				const data = inputsSchema.parse(response)
				rendered.current = id
				setInputs(preview ? readOnly(data) : data)
				setError("")
			})
			.catch((e) => {
				if (id === sequence.current) setError(e instanceof Error ? e.message : "Could not refresh this view.")
			})
		return () => {
			sequence.current++
		}
	}, [mountedPath, revision, closed, preview, attempt])

	const mutate = async function (mutation: Mutation) {
		if (preview) throw Error("Changes are disabled in previews.")
		const id = ++sequence.current
		const request = { path: mountedPath, write: { operation: crypto.randomUUID(), mutation } }
		try {
			const response = await call("/application", request).catch((e) => {
				// A dropped reply can follow a committed write. Reuse the identity.
				if (!alive.current || !(e instanceof TypeError || e instanceof DOMException)) throw e
				return call("/application", request)
			})
			// Post committed inputs through the frame's layout effect before
			// resolving its write promise. An immediate read sees the new version.
			if (alive.current && id > rendered.current) {
				const next = inputsSchema.parse(response)
				rendered.current = id
				flushSync(() => setInputs(next))
			}
			// Refresh the owner's data and approval preview after a local commit.
			// The periodic refresh remains the fallback for other clients.
			if (alive.current) void reload?.()
		} catch (e) {
			refresh((n) => n + 1)
			throw e
		}
	}
	const changeClosed = function (value: boolean) {
		alive.current = !value
		if (!value) setInputs(undefined)
		setClosed(value)
		onClosed?.(value)
	}
	if (error)
		return (
			<div className="row">
				<p className="danger">{error}</p>
				<button onClick={() => refresh((n) => n + 1)}>Retry</button>
			</div>
		)
	if (!inputs) return <small>Opening application…</small>
	return (
		<>
			{inputs.map(
				(i) =>
					i.error && (
						<p className="danger" key={i.name}>
							{i.name} · {i.error}
						</p>
					),
			)}
			<Isolated program={program} inputs={inputs} mutate={mutate} onClosed={changeClosed} />
		</>
	)
}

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
			<Runtime
				path={pathOf(apps)}
				program={currentProgram(app)}
				revision={w.revision}
				reload={reload}
				onClosed={setClosed}
			/>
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

const Code = function ({ program }: { program: Program }) {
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

export const ApplicationViewer = function ({ app, w, send, open, reload }: Props & { app: Application }) {
	const [history, setHistory] = useState<number>()
	const [remove, setRemove] = useState<Reference>()
	const version = app.history.length
	const past = history && app.history[history - 1]
	return (
		<div className="card stack">
			<div className="row between">
				<button className="plain" onClick={() => open(app.id)}>
					<h3>{app.title}</h3>
					<ArrowUpRight />
				</button>
				<small>Application · v{version}</small>
			</div>
			<LiveView key={scopeKey([app])} apps={[app]} w={w} reload={reload} />
			<div className="row controls">
				<button onClick={() => open(app.data)}>
					<Database /> View records
				</button>
				<button onClick={() => setHistory(version)}>
					<History /> Code versions
				</button>
			</div>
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
					<Runtime
						key={scopeKey([app]) + history}
						path={pathOf([app])}
						program={past}
						revision={w.revision}
						preview
					/>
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
						key={scopeKey([app]) + proposal.id}
						path={pathOf([app])}
						program={proposal.program}
						revision={w.revision}
						preview
					/>
					<Code program={proposal.program} />
					<p>
						Applying updates the live interface for all views. Your records and existing permissions stay in
						place.
					</p>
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
		(i) => i.kind === "application" && (i.data === data.id || i.bindings.some((b) => b.id === data.id)),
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
