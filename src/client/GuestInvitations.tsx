import { useEffect, useState } from "react"
import { invitationList, type InvitationList, type InvitationRequest } from "../guest-protocol"
import type { Invitation, Workspace } from "../shared"
import { call, date } from "./api"
import { CopyField } from "./CopyField"

const message = function (error: unknown) {
	return error instanceof Error ? error.message : "Unable to manage invitations."
}

export const GuestInvitations = function ({ w, subject }: {
	w: Workspace
	subject?: { scope: "resource" | "view"; id: string }
}) {
	const [scope, setScope] = useState<Invitation["scope"]>(subject?.scope ?? "resource")
	const [target, setTarget] = useState(subject?.id ?? "")
	const [edit, setEdit] = useState(false)
	const [conversations, setConversations] = useState(false)
	const [name, setName] = useState("")
	const [until, setUntil] = useState("")
	const [list, setList] = useState<InvitationList>()
	const [issued, setIssued] = useState<InvitationList["issued"]>()
	const [error, setError] = useState("")
	const [busy, setBusy] = useState(false)
	const workspace = w.workspaceId
	const supported = !w.features || w.features.includes("guests")
	useEffect(() => {
		if (!supported) return
		let alive = true
		call("/invitations", { op: "list" }).then((data) => {
			if (alive) setList(invitationList.parse(data))
		}).catch((e) => { if (alive) setError(message(e)) })
		return () => { alive = false }
	}, [workspace, w.revision, supported])
	const change = async function (action: InvitationRequest) {
		setBusy(true)
		setError("")
		try {
			const result = invitationList.parse(await call("/invitations", action))
			setList(result)
			setIssued(result.issued)
			if (result.issued) setName("")
		} catch (error) {
			setError(message(error))
		} finally {
			setBusy(false)
		}
	}
	if (!workspace || !supported) return null
	const options = list?.targets.filter((item) => item.scope === scope) ?? []
	const links = list?.active.filter((grant) =>
		(!grant.expires || grant.expires > Date.now()) &&
		(!subject || (grant.target === subject.id && grant.scope === subject.scope))) ?? []
	const chooseScope = function (next: Invitation["scope"]) {
		setScope(next)
		setTarget("")
		setConversations(false)
	}
	return <section className="card stack">
		<div className="row between">
			<h3>Guest invitations</h3>
			<span className="tag">{links.length} active</span>
		</div>
		<p>One invitation per person. Anonymous guests need one for each device. No access to your AI providers or settings.</p>
		{!subject && <div className="row controls">
			{(["workspace", "resource", "view"] as const).map((level) =>
				<button key={level} className={scope === level ? "primary" : ""} onClick={() => chooseScope(level)}>
					{level === "workspace" ? "Workspace" : level === "resource" ? "Resource" : "Individual view"}
				</button>)}
		</div>}
		{scope === "workspace" ? <>
			<p>Includes all current and future saved resources and views. Editors can create and change content.</p>
			<label><input type="checkbox" checked={conversations} onChange={(e) => setConversations(e.target.checked)} /> Also share conversation messages and attached images</label>
		</> : <>
			{subject ? <b>{scope === "view" ? "Individual view" : "Resource"} · {options.find((item) => item.id === target)?.title}</b> :
			<select value={target} onChange={(e) => setTarget(e.target.value)}>
				<option value="">Choose a {scope}…</option>
				{options.map((item) => <option key={item.id} value={item.id}>{item.title}</option>)}
			</select>}
			<small>{scope === "view" ? "Shares the interface and its bound inputs. Only share with someone you trust." :
				"Shares the full dataset and views whose other inputs the guest may access."}</small>
		</>}
		<label>Recipient label<input placeholder="Name" value={name} maxLength={200} onChange={(e) => setName(e.target.value)} /></label>
		<div className="row controls">
			<select value={edit ? "edit" : "view"} onChange={(e) => setEdit(e.target.value === "edit")}>
				<option value="view">View</option><option value="edit">Edit</option>
			</select>
			<label>Expires (optional)<input type="datetime-local" value={until} onChange={(e) => setUntil(e.target.value)} /></label>
			<button className="primary" disabled={busy || !name.trim() || (scope !== "workspace" && !target)}
				onClick={() => change({ op: "issue", scope, access: edit ? "edit" : "view", target: target || undefined,
					conversations, name, expires: until ? Date.parse(until) : undefined })}>Create invitation</button>
		</div>
		{!w.companionOrigin && w.base.startsWith("http://") &&
			<small>This address works only on this computer. Enable managed access or use your private HTTPS address for other devices.</small>}
		{issued && links.some((grant) => grant.id === issued.id) && <div className="card stack">
			<CopyField label="Invitation link" value={invitationLink(workspace, issued.id, w.companionOrigin ?? w.base)} />
			<CopyField label="Send this code separately. It won’t be shown again." value={issued.code} />
		</div>}
		{error && <p className="danger">{error}</p>}
		{links.map((grant) => <div className="row controls" key={grant.id}>
			<div className="grow">
				<b>{grant.name} · {grant.accepted ? "Accepted" : "Pending"}</b>
				<div>{grant.title} · {grant.scope} · {grant.access}{grant.conversations && " · conversations"}</div>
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
