import { useEffect, useState } from "react"
import { Monitor } from "lucide-react"
import { canEdit, currentProgram, Denied, sourceRows, viewSource } from "../bindings"
import { resolvePath } from "../grants"
import { invitationList, type InvitationList, type InvitationRequest } from "../guest-protocol"
import { viewRevision } from "../resource-views"
import { latest, type Application, type Invitation, type Resource, type Workspace } from "../shared"
import { call, date } from "./api"
import { Code } from "./Applications"
import { CopyField } from "./CopyField"
import { Tool } from "./Tool"
import { itemNoun } from "./item-labels"
import { useSharingPause } from "./connection"

const message = function (error: unknown) {
	return error instanceof Error ? error.message : "Unable to manage invitations."
}

export const supportsInvitations = function (w: Workspace) {
	return !!w.workspaceId && (!w.features || w.features.includes("guests"))
}

// Single-recipient invitations can use the managed companion. Reusable
// links always use the address of the desktop that created them.
export const SharingConnection = function ({ w, kind }: {
	w: Workspace
	kind: "invitation" | "reusable" | "both"
}) {
	const managed = kind !== "reusable" && supportsInvitations(w)
	if (kind === "invitation" && w.companionOrigin) return null
	if (!w.base.startsWith("http://")) {
		if (kind === "both" && w.companionOrigin) return null
		return <small>Guests need access to {w.base}.</small>
	}
	return <div className="share-connection">
		<Monitor />
		<div>
			<b>{w.companionOrigin && managed ? "Reusable links" : "Links"} currently work only on this computer.</b>
			<p>{managed && w.companionOrigin
				? "Invitations for one person already use managed access."
				: managed ? "To share with another device, set up managed access or a private HTTPS address."
				: "To use this link on another device, set up a private HTTPS address."}</p>
			<details>
				<summary>See connection options</summary>
				{managed && !w.companionOrigin && <p>
					For one person, open Settings → Managed access on your desktop.
					If available, register your desktop and enable remote access.
				</p>}
				<p>For {kind === "both" ? "all links" : "a private connection"}, use a private HTTPS address
					reachable by your guest. Set D3_ORIGIN to that address before starting D3.
					Keep D3 running and your computer awake.</p>
			</details>
		</div>
	</div>
}

type Subject = { scope: "resource" | "view"; id: string; access: Invitation["access"] }
const scopes = { workspace: "Entire workspace", resource: "All data and related views", view: "Just this view" }

// Use the same input resolution as the host. A layout does not forward a
// replica, an unsaved input, or permission to open a separate embedded view.
const inputsFor = function (w: Workspace, item: Application | Resource, scope: Subject["scope"]) {
	try {
		const inputs = scope === "view"
			? resolvePath(w.items, [viewRevision(item)])
			: [{ source: viewSource(w.items, item.id), writable: true }]
		if (inputs.some(input => !input.source)) return
		return inputs.flatMap(({ source, writable }) => {
			if (!source || (source.kind === "data" ? source.replica : source.temporary)) return []
			return [{ source, writable: writable && canEdit(source) }]
		})
	} catch (error) {
		if (error instanceof Denied) return
		throw error
	}
}

export const editableView = function (w: Workspace, item: Application | Resource, inputs = inputsFor(w, item, "view")) {
	// The other built-in layouts have no guest editing controls. Their data
	// can still be shared for editing separately.
	if (item.kind === "resource" && latest(item).kind !== "list") return false
	return inputs?.some((input) => input.writable)
}

const Review = function ({ inputs, item, scope, edit }: {
	inputs: NonNullable<ReturnType<typeof inputsFor>>
	item: Application | Resource
	scope: Subject["scope"]
	edit: boolean
}) {
	return <div className="share-review">
		{scope === "view" && item.kind === "application" && <>
			<Code program={currentProgram(item)} />
			<small>Check the code for private details. Embedded items need separate access.</small>
		</>}
		{inputs.map(({ source, writable }) => {
			return <details key={source.id}>
				<summary>Review {source.title} · {edit && writable ? "Edit" : "View only"}</summary>
				{source.kind === "resource" ? <Tool view={latest(source)} /> :
					<pre className="app-payload">{JSON.stringify(sourceRows(source).map((row) => row.values), null, 2)}</pre>}
			</details>
		})}
	</div>
}

export const GuestInvitations = function ({ w, subject }: {
	w: Workspace
	subject?: Subject
}) {
	const [scope, setScope] = useState<Invitation["scope"]>(subject?.scope ?? "view")
	const [target, setTarget] = useState(subject?.id ?? "")
	const [reviewed, setReviewed] = useState(w.revision)
	const [edit, setEdit] = useState(subject?.access === "edit")
	const [conversations, setConversations] = useState(false)
	const [name, setName] = useState("")
	const [until, setUntil] = useState("")
	const [list, setList] = useState<InvitationList>()
	const [issued, setIssued] = useState<InvitationList["issued"]>()
	const [error, setError] = useState("")
	const [busy, setBusy] = useState(false)
	const pause = useSharingPause()
	const workspace = w.workspaceId
	const supported = supportsInvitations(w)
	useEffect(() => {
		if (!supported) return
		let alive = true
		call("/invitations", { op: "list" }).then((data) => {
			if (alive) setList(invitationList.parse(data))
		}).catch((e) => { if (alive) setError(message(e)) })
		return () => { alive = false }
	}, [workspace, w.revision, supported])
	const change = async function (action: InvitationRequest) {
		if (action.op === "issue" && pause) return
		setBusy(true)
		setError("")
		try {
			const result = invitationList.parse(await call("/invitations", action))
			setList(result)
			if (result.issued) {
				setIssued(result.issued)
				setName("")
			}
		} catch (error) {
			setError(message(error))
		} finally {
			setBusy(false)
		}
	}
	if (!workspace || !supported) return null
	const options = list?.targets.filter((item) => item.scope === scope) ?? []
	const selected = options.find((item) => item.id === target)
	const changed = (scope === "workspace" || !!selected) && reviewed !== w.revision
	const item = w.items.find((item) => item.id === target)
	const current = item?.kind === "resource" || item?.kind === "application" ? item : undefined
	const inputs = current && scope !== "workspace" ? inputsFor(w, current, scope) : undefined
	const writable = scope === "workspace" || (scope === "view"
		? current && inputs && editableView(w, current, inputs)
		: inputs?.some((input) => input.writable))
	const editing = !!writable && edit
	const subjectName = scope === "view" && current ? current.title : scopes[scope] + " · " + selected?.title
	const links = list?.active.filter((grant) =>
		(!grant.expires || grant.expires > Date.now()) &&
		(!subject || (grant.target === subject.id && grant.scope === subject.scope))) ?? []
	const created = links.find((grant) => grant.id === issued?.id)
	const chooseScope = function (next: Invitation["scope"]) {
		setReviewed(w.revision)
		setScope(next)
		setTarget("")
		setEdit(false)
		setConversations(false)
	}
	return <section className={subject ? "stack" : "card stack"}>
		<div className="row between">
			<h3>{subject ? "Invite one person" : "Guest invitations"}</h3>
			<span className="tag">{links.length} active</span>
		</div>
		<SharingConnection w={w} kind="invitation" />
		{issued && created ? <div className="card stack">
			<b>Invitation ready for {created.name}</b>
			<p>{created.title} · {scopes[created.scope]} · {created.access === "edit" ? "Edit" : "View only"} · Expires {date(created.expires)}</p>
			<CopyField label="Invitation link" value={invitationLink(workspace, issued.id, w.companionOrigin ?? w.base)} />
			<CopyField label="Send this code separately. It won’t be shown again." value={issued.code} />
			<button onClick={() => { setReviewed(w.revision); setIssued(undefined) }}>Create another invitation</button>
		</div> : <>
			{!subject && <div className="row controls">
				{(["view", "resource", "workspace"] as const).map((level) =>
					<button key={level} className={scope === level ? "primary" : ""} onClick={() => chooseScope(level)}>
						{scopes[level]}
					</button>)}
			</div>}
			{scope === "workspace" ? <>
				<p>Includes all current and future saved items and views. Editors can create and change content.</p>
				<label><input type="checkbox" checked={conversations} onChange={(e) => setConversations(e.target.checked)} /> Also share conversation messages and attached images</label>
			</> : <>
				{subject ? <b>{selected ? subjectName : list ? "Unavailable" : "Loading…"}</b> :
				<select value={target} onChange={(e) => { setReviewed(w.revision); setTarget(e.target.value); setEdit(false) }}>
					<option value="">{scope === "view" ? "Choose a view…" : "Choose an item…"}</option>
					{options.map((item) => <option key={item.id} value={item.id}>{item.title}</option>)}
				</select>}
				<div>
					<p>{scope === "resource"
						? "They get every record, including hidden entries and future changes. They can open any views they have all the data for."
						: current?.kind === "resource"
							? `They can see the whole ${itemNoun(current)}, including hidden entries and future changes.`
							: "They get this layout, its code and the data it uses, including hidden entries and future changes."}</p>
					{editing && <p>Editors can add, change or delete data wherever editing is allowed. Changes affect everyone.</p>}
					{selected && current && inputs && <Review inputs={inputs} item={current} scope={scope} edit={editing} />}
					{selected && !inputs && <small>Open this item from search or your Library to load its contents before sharing.</small>}
				</div>
			</>}
			<div className="row share-fields">
				<label>Recipient label<input placeholder="Private name" value={name} maxLength={200} onChange={(e) => setName(e.target.value)} /></label>
				<label>Access<select value={editing ? "edit" : "view"} onChange={(e) => setEdit(e.target.value === "edit")}>
					<option value="view">View</option>{writable && <option value="edit">Edit</option>}
				</select></label>
			</div>
			<div className="row share-fields">
				<label>Expires (optional)<input type="datetime-local" value={until} onChange={(e) => setUntil(e.target.value)} /></label>
				<small>{until ? "This invitation ends at this time." : "Leave blank to keep access until you revoke it or delete the item."}</small>
			</div>
			<small>
				Only invite someone you trust. The first person with the link and code can accept.
				The label doesn’t verify identity. Anonymous guests need one invitation per browser or device.
				Guests can keep offline copies. Your AI providers and settings stay private.
			</small>
			{pause && <p className="danger">{pause}</p>}
			{!pause && changed && <div className="stack">
				<p className="danger">The workspace changed. Check what this person will receive.</p>
				<button onClick={() => { setReviewed(w.revision); setError("") }}>I’ve reviewed access</button>
			</div>}
			<button className="primary" disabled={busy || !!pause || !list || changed || !name.trim() || (scope !== "workspace" && (!selected || !inputs))}
				onClick={() => change({ op: "issue", scope, access: editing ? "edit" : "view", target: target || undefined,
					// Older desktops reject unknown request fields. Only send the
					// revision when the desktop advertises support for it.
					revision: list?.revision === undefined ? undefined : reviewed,
					conversations, name, expires: until ? Date.parse(until) : undefined })}>Create invitation</button>
		</>}
		{error && <p className="danger">{error}</p>}
		{links.map((grant) => <div className="row controls" key={grant.id}>
			<div className="grow">
				<b>{grant.name} · {grant.accepted ? "Accepted" : "Pending"}</b>
				<div>{grant.title} · {scopes[grant.scope]} · {grant.access}{grant.conversations && " · conversations"}</div>
				<small>Expires {date(grant.expires)}</small>
			</div>
			{grant.access === "edit" && <button disabled={busy} onClick={() => change({ op: "downgrade", id: grant.id })}>Make read-only</button>}
			<button className="danger" disabled={busy} onClick={() => change({ op: "revoke", id: grant.id })}>Revoke</button>
		</div>)}
	</section>
}

export const invitationLink = function (workspace: string, invite: string, base = location.origin) {
	return base + "/invite#invite=" + encodeURIComponent(invite) + "&workspace=" + encodeURIComponent(workspace)
}
