import { useState } from "react"
import { createPortal } from "react-dom"
import { ArrowRight } from "lucide-react"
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
	const remote = useRemoteChoices(items, parent.received ? undefined : index, search, reload, ancestors)
	const owner = parent.personalFor ? items.find((i) => i.id === parent.personalFor) : parent
	const seen = new Set<string>()
	const choices = viewChoices(items, parent).filter(({ ref, title, viewTitle }) => {
		if (seen.has(ref.viewId)) return false
		seen.add(ref.viewId)
		const view = resolveEmbedded(items, parent, ref)
		return (
			view &&
			!ancestors.includes(view.id) &&
			(title + " " + viewTitle).toLowerCase().includes(search.trim().toLowerCase())
		)
	})
	// Keep the catalog outside generated frames, including when this request
	// originates in a deeply embedded view. Only the chosen IDs cross the port.
	return createPortal(
		<Modal title="Choose a resource and view" close={() => choose(null)}>
			<input
				type="search"
				placeholder="Search resources and views"
				value={search}
				onChange={(event) => setSearch(event.target.value)}
			/>
			<small>
				{parent.title} receives the selected IDs. Sharing it won’t grant access to the source.
				{isRoot(owner) &&
					!owner.temporary &&
					choices.some((choice) => choice.temporary) &&
					" Saving a reference here keeps that result in Resources."}
			</small>
			{choices.length || remote.length ? (
				<div className="rows view-choices">
					{choices.map(({ ref, title, viewTitle, temporary }) => (
						<button key={ref.viewId} onClick={() => choose(ref)}>
							<span className="grow">
								<b>{title}</b>
								<small>{viewTitle}</small>
							</span>
							{temporary && <span className="tag">Conversation result</span>}
							<ArrowRight />
						</button>
					))}
					{remote}
				</div>
			) : (
				<p className="muted">{search ? "No matching views." : "No other views are available yet."}</p>
			)}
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
