import { useState, type ReactNode } from "react"
import { AppWindow, ArrowUpRight, CheckSquare, ChevronRight, Ellipsis, Home, Plus, Square } from "lucide-react"
import type { Mutation } from "../applications"
import { dashboardCard, dashboardFields, isDashboardProgram } from "../dashboard/program"
import { section } from "../lifecycle"
import { isRoot, resolveView, viewRevision, type ViewRef } from "../resource-views"
import { latest, type Application, type Item, type Resource, type Workspace } from "../shared"
import type { Panel } from "./api"
import { ResourcePicker } from "./Composition"
import { itemNoun } from "./item-labels"
import { Runtime } from "./Runtime"

export const isDashboard = function (app: Application) {
	return isDashboardProgram(app.history.at(-1))
}

export const isEmptyDashboard = function (items: Item[], app: Application) {
	if (app.personalFor || app.received || app.bindings.length || app.history.length !== 1 ||
		app.title !== "Dashboard" || !isDashboard(app)) return false
	const data = items.find((item) => item.id === app.data)
	return data?.kind === "data" && !data.replica && data.history.length === 1 &&
		data.history[0]?.rows.length === 0 && JSON.stringify(data.fields) === JSON.stringify(dashboardFields)
}

type Props = Panel & {
	dashboard: Application
	openHome: () => void
	open: (id: string, page?: string) => void
	reload: () => Promise<void>
	busy: boolean
	children: ReactNode
}

// A suggestion never executes an app or exposes the catalog to its code.
// Only the selected pair of IDs is written, through the normal frame path.
const recentItems = function (w: Workspace, dashboard: Application) {
	const catalog = w.index ?? w.items
	const now = Date.now()
	const active = new Set(catalog.filter(i => section(i.life, now) === "active" &&
		!("expires" in i && i.expires && i.expires <= now)).map(i => i.id))
	return w.items.filter(isRoot).sort((a, b) => b.updated - a.updated).flatMap(item => {
		if (item.id === dashboard.id || !active.has(item.id) || (item.temporary && (!item.task || !active.has(item.task)))) return []
		const ref = { resourceId: item.id, viewId: item.preferredView ?? item.defaultView ?? item.id }
		const view = resolveView(w.items, ref)
		if (!view || view.id === dashboard.id) return []
		return [{ item, ref, conversation: item.task && active.has(item.task) ? item.task : undefined }]
	})
}

const Preview = function ({ item }: { item: Resource | Application }) {
	if (item.kind === "application") return <div className="recent-preview app-preview"><AppWindow /></div>
	const view = latest(item)
	if (view.kind === "compare") return (
		<div className="recent-preview compare-preview">
			{view.images.map((src, n) => <img key={n} src={src} />)}
		</div>
	)
	if (view.kind === "chart") {
		const bars = view.bars.slice(0, 6)
		const max = Math.max(...bars.map(bar => Math.abs(bar.value))) || 1
		return <div className="recent-preview chart-preview">
			{bars.map(({ value }, i) => <span key={i} style={{ height: Math.abs(value) / max * 100 + "%" }} />)}
		</div>
	}
	return (
		<div className="recent-preview">
			<div className="sample-sheet">
				<b>{item.title}</b>
				{view.kind === "document" ? <p>{view.text.slice(0, 280)}</p> :
					view.rows.slice(0, 4).map(({ done, label }, i) =>
						<div key={i}>{done ? <CheckSquare /> : <Square />}<span>{label}</span></div>)}
			</div>
		</div>
	)
}

const Empty = function ({
	w, send, busy, dashboard, reload, open, openHome, children, mutate,
}: Props & { mutate: (mutation: Mutation) => Promise<void> }) {
	const [picking, setPicking] = useState(false)
	const [adding, setAdding] = useState(false)
	const [trying, setTrying] = useState(false)
	const recent = recentItems(w, dashboard)
	const suggestion = trying ? undefined : recent[0]
	const layouts = suggestion && (w.index ?? w.items).some(i =>
		i.kind === "application" && i.personalFor === suggestion.item.id && i.id !== suggestion.item.defaultView)
	const more = layouts || recent.length > (suggestion ? 1 : 0) || w.index?.some(i =>
		(i.kind === "application" || i.kind === "resource") && i.id !== dashboard.id && i.id !== suggestion?.item.id)
	const add = async function (ref: ViewRef | null) {
		setPicking(false)
		if (!ref || adding || busy) return
		setAdding(true)
		try {
			await mutate({ op: "insert", name: "self", values: dashboardCard(ref, 0) })
		} catch {
			// Runtime owns the error, conflict review and retry state.
		} finally {
			setAdding(false)
		}
	}
	const noun = itemNoun(suggestion?.item)
	return (
		<>
			<div className="intro">
				<div className="row between">
					<small className="eyebrow">Home{!suggestion && <><span> / </span>Dashboard</>}</small>
					<button className="plain" onClick={openHome}><Ellipsis /> Dashboard options</button>
				</div>
				<h1>{suggestion ? "Dashboard" : "What would you like to make?"}</h1>
				<p>{suggestion ? "Keep the tools you use together in one place." :
					"Open an example, edit it, then save it to your Library to use again."}</p>
			</div>
			{suggestion ? (
				<>
					<section className="recent-card">
						<Preview item={suggestion.item} />
						<div className="stack">
							<div>
								<small className="eyebrow">{suggestion.item.temporary ? "From your conversation" : "Saved to Library"}</small>
								<h2>{suggestion.item.title}</h2>
							</div>
							<p>{suggestion.item.temporary ? "Save this " + noun + " and show it on your dashboard." :
								"Show this " + noun + " on your dashboard."} Changes will appear in both places.</p>
							<div className="row">
								<button className="primary" disabled={busy || adding} onClick={() => add(suggestion.ref)}>
									<Plus />{suggestion.item.temporary ? "Save & add to dashboard" : "Add to dashboard"}
								</button>
								<button className="plain" onClick={() => open(suggestion.conversation ?? suggestion.item.id)}>
									{suggestion.conversation ? "Open conversation" : "Open " + noun}<ArrowUpRight />
								</button>
							</div>
						</div>
					</section>
					<section className="stack">
						<h2>More options</h2>
						<div className="rows home-actions">
							<button disabled={busy || adding} onClick={() => send({ op: "setHome", id: suggestion.ref.resourceId, view: suggestion.ref.viewId })}>
								<span className="tile task"><Home /></span>
								<span className="grow"><b>Use this {noun} as Home</b>
									<small>{suggestion.item.temporary ? "Save it and open it" : "Open it"} first on this device. Your dashboard stays in your Library.</small>
								</span>
								<ChevronRight />
							</button>
							{more && <button onClick={() => setPicking(true)}>
								<span className="tile task"><Plus /></span><span className="grow">Choose another item{layouts && " or layout"}</span><ChevronRight />
							</button>}
							<button onClick={() => setTrying(true)}>
								<span className="tile"><Plus /></span>
								<span className="grow"><b>Start another example</b><small>Make a list, chart or comparison without connecting AI.</small></span>
								<ChevronRight />
							</button>
						</div>
					</section>
				</>
			) : (
				<>
					{more && <div className="row">
						{trying && <button onClick={() => setTrying(false)}>Back to dashboard</button>}
						<button onClick={() => setPicking(true)}><Plus /> Add to dashboard</button>
					</div>}
					{children}
				</>
			)}
			{picking && <ResourcePicker parent={dashboard} ancestors={[dashboard.id]} items={w.items} index={w.index} choose={add} reload={reload} />}
		</>
	)
}

export const StarterHome = function (props: Props) {
	return (
		<Runtime
			key={props.dashboard.id}
			workspace={props.w}
			path={[viewRevision(props.dashboard)]}
			reload={props.reload}
			render={(inputs, mutate) => {
				const self = inputs.find(i => i.name === "self")
				if (!self?.writable) return <button onClick={props.openHome}>Open dashboard</button>
				if (self.rows.length) return <small>Opening dashboard…</small>
				return <Empty {...props} mutate={mutate} />
			}}
		/>
	)
}
