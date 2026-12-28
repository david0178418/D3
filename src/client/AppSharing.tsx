import { isDefault } from "../resource-views"
import { canEdit } from "../bindings"
import { previewFrames } from "../grants"
import type { Application, GuestFrame, Item, Permission } from "../shared"
import { Code } from "./Applications"
import { Runtime } from "./Runtime"
import type { Invitation } from "./subscriptions"
import type { ViewRef } from "../resource-views"
import type { ReactNode } from "react"
import { Isolated } from "./Isolated"

type ReviewProps = {
	items: Item[]
	app: Application
	permissions: Permission[]
	change: (permissions: Permission[]) => void
}

const Permissions = function ({ items, app, permissions, change }: ReviewProps) {
	const sources = [
		...(app.data ? [{ name: "self", id: app.data, access: "edit" }] : []),
		...app.bindings.filter((ref) => {
			const item = items.find((i) => i.id === ref.id)
			if (ref.access !== "view") return item?.kind !== "data" || !item.replica
			return item?.kind === "application" && isDefault(items, item) && !item.received
		}),
	]
	return (
		<div className="app-inputs stack">
			<p>
				The guest receives the current code for {app.title}. Check for private details in the code. Changing a
				shared code version ends the invitation.
			</p>
			<h3>Live data and views</h3>
			<p className="muted">
				Each choice applies across this invitation. Sharing a view includes its code only. Record access
				includes attached files. Editing allows additions, changes and deletions in the original data.
			</p>
			{sources.map(({ id, name, access }) => {
				const source = items.find((item) => item.id === id)
				const editable = source && access === "edit" && canEdit(source)
				return (
					<div key={id} className="row between">
						<div className="grow">
							<strong>{source?.title ?? "Unavailable"}</strong> · {name}
						</div>
						<label className="row">
							Access for {name}
							<select
								disabled={!source}
								value={permissions.find((p) => p.id === id)?.access ?? "private"}
								onChange={(event) => {
									const next = event.target.value
									const others = permissions.filter((p) => p.id !== id)
									if (next === "private") change(others)
									else if (next === "view" || next === "read" || next === "edit")
										change([...others, { id, access: next }])
								}}
							>
								<option value="private">Private</option>
								{access === "view" ? (
									<option value="view">Share view</option>
								) : (
									<option value="read">View records</option>
								)}
								{editable && <option value="edit">View and edit records</option>}
							</select>
						</label>
					</div>
				)
			})}
		</div>
	)
}

const Access = function ({ frame }: { frame: GuestFrame }) {
	return (
		<>
			<h3>{frame.title}</h3>
			<small>{frame.editable.length ? "Can edit · " + frame.editable.join(", ") : "View only"}</small>
			{!!frame.missing.length && (
				<p className="danger">Unavailable · {frame.missing.join(", ")}. This view may be incomplete.</p>
			)}
		</>
	)
}

export const reviewFrames = function (items: Item[], app: Application, permissions: Permission[]) {
	try {
		return previewFrames(items, app, permissions)
	} catch (error) {
		return error instanceof Error ? error.message : "Could not preview the invitation."
	}
}

const noWrite = async function () {
	throw Error("Changes are disabled in previews.")
}

export const AppReview = function (props: ReviewProps & { frames: ReturnType<typeof reviewFrames> }) {
	const { frames } = props
	return (
		<>
			<Permissions {...props} />
			<h3>Guest preview · saving disabled</h3>
			{typeof frames === "string" ? (
				<p className="danger">{frames}</p>
			) : (
				frames.map((frame) => (
					<div className="stack card" key={JSON.stringify([frame.path, props.permissions])}>
						<Access frame={frame} />
						<Code program={frame.program} />
						{frame.inputs.map((input) =>
							input.error ? null : (
								<details key={input.name}>
									<summary>
										{input.name} · {input.rows.length} records ·{" "}
										{input.writable ? "View and edit" : "View only"}
									</summary>
									<pre className="app-payload">{JSON.stringify(input.rows.map(({ file, ...row }) => ({ ...row, file: file?.name })), null, 2)}</pre>
								</details>
							),
						)}
						<Isolated
							program={frame.program}
							inputs={frame.inputs.map((input) => ({ ...input, writable: false }))}
							mutate={noWrite}
						/>
					</div>
				))
			)}
		</>
	)
}

type GuestProps = {
	frames: GuestFrame[]
	guest: Invitation
	embedded?: boolean
	connect: (ref: ViewRef) => ReactNode
	picker: (choose: (ref: ViewRef | null) => void) => ReactNode
}

// Explicit embeds use an independent invitation. Old application shares
// may also contain a reviewed tree of code and narrower data permissions.
export const GuestApplications = function ({ frames, guest, embedded, connect, picker }: GuestProps) {
	const render = function (frame: GuestFrame, inline: boolean): ReactNode {
		const children = frames.filter(
			(child) =>
				child.path.length === frame.path.length + 1 &&
				frame.path.every((entry, i) => child.path[i]?.id === entry.id),
		)
		const childOf = (ref: ViewRef) => children.find((child) => child.path.at(-1)?.id === ref.viewId)
		const legacy = frame.embeds?.filter(({ target }) => childOf(target)).map(({ name }) => name)
		const key = JSON.stringify([guest.id, frame.path, frame.missing, frame.editable])
		return (
			<div key={key} className={inline ? "embed-view" : "stack card"}>
				{inline ? <small className="embed-title">{frame.title}</small> : <Access frame={frame} />}
				<Runtime
					path={frame.path}
					program={frame.program}
					guest={guest}
					embedded={inline}
					picker={picker}
					legacy={legacy}
					renderEmbed={(target, stacked) => {
						const ref =
							typeof target === "string"
								? frame.embeds?.find((entry) => entry.name === target)?.target
								: target
						if (!ref) return <p className="danger">Shared item unavailable</p>
						const child = childOf(ref)
						return child && stacked ? render(child, false) : connect(ref)
					}}
				/>
			</div>
		)
	}
	const root = frames[0]
	return root ? render(root, !!embedded) : <p className="danger">Shared item unavailable</p>
}
