import { createContext, useContext, useState, type ReactNode } from "react"
import { createPortal } from "react-dom"
import { ArrowRight, LockKeyhole, Plus } from "lucide-react"
import { isDashboardProgram } from "../dashboard/program"
import { itemType } from "./item-labels"
import type { ViewPath } from "../applications"
import { canEdit, currentProgram } from "../bindings"
import { builtinProgram } from "../builtin-program"
import {
	isRoot,
	referenceTo,
	resolveEmbedded,
	viewChoices,
	viewRevision,
	type ViewRef,
} from "../resource-views"
import type { Application, Item, Workspace } from "../shared"
import { useRemoteChoices } from "./Selective"
import { Modal } from "./Compose"

type Context = { items: Item[]; parent: Application }

export const PickerExamples = createContext<ReactNode>(null)

export const ResourcePicker = function ({
	items,
	parent,
	ancestors,
	choose,
	index,
	reload,
}: Context & {
	index?: Workspace["index"]
	reload?: () => Promise<void>
	ancestors: string[]
	choose: (ref: ViewRef | null) => void
}) {
	const [search, setSearch] = useState("")
	const examples = useContext(PickerExamples)
	const remote = useRemoteChoices(items, parent.received ? undefined : index, search, reload, ancestors)
	const owner = parent.personalFor ? items.find((i) => i.id === parent.personalFor) : parent
	const seen = new Set<string>()
	const dashboard = isDashboardProgram(parent.history.at(-1))
	const saves = isRoot(owner) && !owner.temporary
	const layouts = new Map<string, number>()
	const available = viewChoices(items, parent).flatMap(choice => {
		const { ref } = choice
		if (seen.has(ref.viewId)) return []
		seen.add(ref.viewId)
		const view = resolveEmbedded(items, parent, ref)
		if (!view || ancestors.includes(view.id)) return []
		layouts.set(ref.resourceId, (layouts.get(ref.resourceId) ?? 0) + 1)
		const item = items.find(i => i.id === ref.resourceId)
		return [{ ...choice, type: itemType(item ?? view) }]
	})
	const choices = available.filter(({ title, viewTitle, type }) =>
		[title, viewTitle, type].join(" ").toLowerCase().includes(search.trim().toLowerCase()))
	if (dashboard && !parent.received && !available.length && !remote.length && !search && examples)
		return createPortal(
			<Modal title="Nothing to add yet" close={() => choose(null)}>
				<p>Start with an example, then return here to add it to your dashboard.</p>
				{examples}
			</Modal>,
			document.body,
		)
	// Keep the catalog outside generated frames, including when this request
	// originates in a deeply embedded view. Only the chosen IDs cross the port.
	return createPortal(
		<Modal title="Choose what to add" close={() => choose(null)}>
			{dashboard && <p>Choose a list, chart or app. Removing it from the dashboard later keeps it in your Library.</p>}
			<input
				type="search"
				placeholder="Search by name or type"
				value={search}
				onChange={(event) => setSearch(event.target.value)}
			/>
			{choices.length || remote.length ? (
				<div className="rows view-choices">
					{choices.map(({ ref, title, viewTitle, type, temporary }) => (
						<button key={ref.viewId} onClick={() => choose(ref)}>
							<span className="grow">
								<b>{title}</b>
								<small>
									{type}
									{(layouts.get(ref.resourceId) ?? 0) > 1 && " · " + (ref.viewId === ref.resourceId ? "Original layout" : viewTitle)}
									{temporary && " · From a conversation"}
								</small>
							</span>
							{dashboard ? (
								<span className="add-label"><Plus /> {temporary && saves ? "Save & add" : "Add"}</span>
							) : <ArrowRight />}
						</button>
					))}
					{remote}
				</div>
			) : (
				<p className="muted">{search ? "No matches. Try another name." : parent.received
					? "Open a separate invitation for the item you want to add."
					: "Nothing to add yet. Start a new conversation and try an example first."}</p>
			)}
			<small className="row picker-note">
				<LockKeyhole />
				<span className="grow">
					{dashboard ? "Sharing this dashboard won’t give anyone access to the items you add." :
						<>“{parent.title}” receives only the selected IDs. Sharing it won’t grant access to the original.
							{saves && choices.some(choice => choice.temporary) &&
								" If the app saves a link to a conversation result, D3 keeps that result in your Library."}
						</>}
				</span>
			</small>
		</Modal>,
		document.body,
	)
}

// Only view bindings can be used as aliases. Explicit embeds open the current
// revision with its standalone path. Older programs relied on the host to
// append their children, with writes limited by every enclosing binding.
const selection = function ({ items, parent }: Context, target: string | ViewRef) {
	if (typeof target !== "string") return target
	if (parent.received) return parent.upstream?.embeds?.find((embed) => embed.name === target)?.target
	const alias = parent.bindings.find((b) => b.access === "view" && b.name === target)
	const selected = alias && items.find((i) => i.id === alias.id)
	if (selected?.kind === "resource" || selected?.kind === "application") return referenceTo(selected)
}
export const childFrame = function (
	{ items, parent }: Context,
	path: ViewPath,
	target: string | ViewRef,
	legacy: boolean,
) {
	const ref = selection({ items, parent }, target)
	if (!ref) return
	const view = resolveEmbedded(items, parent, ref)
	if (!view) return
	const app = view.kind === "application" ? view : undefined
	const data = app && items.find((i) => i.id === app.data)
	const replica = data?.kind === "data" && data.replica
	if (replica && replica.expires <= Date.now()) return
	const owner = app?.personalFor && items.find((i) => i.id === app.personalFor)
	const entry = viewRevision(view)
	const childPath = legacy && app ? [...path, entry] : [entry]
	const editable = canEdit(view)
	return {
		key: JSON.stringify([childPath, app?.bindings, replica && replica.access, editable]),
		path: childPath,
		title: owner ? owner.title + " · " + view.title : view.title,
		program: view.kind === "application" ? currentProgram(view) : builtinProgram(view, editable),
		offline: replica && !replica.online,
	}
}
