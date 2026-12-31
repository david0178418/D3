import { AppViewport, ExpandApp, WorkspaceFullscreen } from "./Fullscreen"
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react"
import { createPortal } from "react-dom"
import type { Mutation } from "../applications"
import type { GuestEdit, GuestEntry } from "../guest-protocol"
import type { ViewRef } from "../resource-views"
import { Modal } from "./Compose"
import { invitationLink } from "./GuestInvitations"
import { GuestViewEditor, NewResource } from "./GuestEditors"
import {
	chooseGuest, clearGuestRecent, discardGuest, guestCopies, guestEvent, neededGuest, pinGuest, projectGuest, queueGuest, queueWorkspaceEdit,
	placeGuest, readGuest, savePersonal, syncGuest, type GuestCache,
} from "./GuestCache"
import { managedAccount, managedGrants } from "./managed-session"
import { Records } from "./ResourceSharing"
import { Isolated } from "./Isolated"
import { ManagedSignIn } from "./Managed"
import { useShellStatus } from "./connection"
import { InstallHelp } from "./Companion"
import { GuestTemplate } from "./TemplateTrial"

const failure = function (e: unknown) {
	return e instanceof Error && e.message ? e.message : "Desktop unavailable. Retrying…"
}

const GuestPicker = function ({ copy, ancestors, choose }: {
	copy: GuestCache; ancestors: string[]; choose: (ref: ViewRef | null) => void
}) {
	const [error, setError] = useState("")
	const [loading, setLoading] = useState(false)
	const cancelled = useRef(false)
	const cancel = function () {
		cancelled.current = true
		choose(null)
	}
	const choices = copy.catalog.filter(entry => entry.kind === "view" && entry.readUntil > Date.now() &&
		ancestors.length < 6 && !ancestors.includes(entry.id))
	const pick = async function (entry: GuestEntry) {
		setLoading(true)
		try {
			const invite = copy.lastInvite ?? copy.access[0]
			const cached = copy.contents.some(item => item.key === entry.key)
			const current = !cached && invite ? await syncGuest(copy.id, invite, undefined, entry.key) : copy
			if (cancelled.current) return
			const selected = current.catalog.find(item => item.key === entry.key && item.readUntil > Date.now())
			if (!selected || !current.contents.some(item => item.key === entry.key))
				throw Error("This shared view is unavailable.")
			choose({ resourceId: selected.resource, viewId: selected.id })
		} catch (e) {
			setError(failure(e))
			setLoading(false)
		}
	}
	return createPortal(<Modal title="Choose what to add" close={cancel}>
		<small>The app receives only the selected IDs. Other people need their own access to that view.</small>
		{choices.length ? <div className="rows view-choices">
			{choices.map(entry => <button key={entry.key} disabled={loading} onClick={() => pick(entry)}>
				{entry.title}
			</button>)}
		</div> : <p>No other shared views are available here.</p>}
		{error && <p className="danger">{error}</p>}
	</Modal>, document.body)
}

const Frame = function ({ copy, entry, chain = [], embedded, allowed, changed }: {
	copy: GuestCache; entry: GuestEntry; chain?: string[]; embedded?: boolean;
	allowed?: Map<string, boolean>; changed: () => void
}): ReactNode {
	const [error, setError] = useState("")
	const [expanded, expand] = useState(false)
	const content = copy.contents.find((c) => c.key === entry.key)
	if (!content) return <p>This item isn’t saved on this device. Reconnect to load it.</p>
	if (chain.includes(entry.id) || chain.length >= 6) return <p>Nested view unavailable.</p>
	const mutate = async function (mutation: Mutation) {
		try {
			await queueGuest(copy, entry.key, mutation)
			setError("")
			changed()
		} catch (error) {
			setError(failure(error))
			throw error
		}
	}
	if (content.messages) return content.messages.map(({ role, text }, i) =>
		<div key={i} className="message">
			<small>{role === "you" ? "Owner" : role}</small>{text}
		</div>)
	// A legacy stacked view cannot gain an input that its parent lacks.
	// Standalone embeds resolve independently against the recipient catalog.
	const inputs = content.inputs.filter((i) => !allowed || allowed.has(i.source))
		.map((i) => ({ ...i, writable: i.writable && (!allowed || allowed.get(i.source) === true) }))
	const repair = copy.personal[entry.key] &&
		(copy.personalDefinition?.[entry.key] ?? "") !== (content.inputs[0]?.definition ?? "")
	const program = content.program ?? (repair ? undefined : copy.personal[entry.key])
	const rows = entry.kind === "records" && content.inputs[0]
	const isolated = program && <Isolated
		key={JSON.stringify([entry.key, entry.version, program, inputs.map((i) => [i.name, i.writable])])}
		program={program}
		inputs={inputs.map(({ name, writable, rows }) => ({ name, writable, rows }))}
		mutate={mutate}
		embedded={embedded}
		picker={choose => <GuestPicker copy={copy} ancestors={[...chain, entry.id]} choose={choose} />}
		legacy={entry.aliases?.map((alias) => alias.name)}
		renderEmbed={(target, legacy) => {
			const ref = typeof target === "string" ? entry.aliases?.find((a) => a.name === target)?.target : target
			const child = copy.catalog.find((e) => e.kind === "view" && e.resource === ref?.resourceId && e.id === ref.viewId)
			if (!child) return <p>Shared view unavailable.</p>
			return <Frame copy={copy} entry={child} chain={[...chain, entry.id]} embedded={!legacy}
				allowed={legacy ? new Map(inputs.map((i) => [i.source, i.writable])) : undefined} changed={changed} />
		}}
	/>
	return <>
		{repair && <p>The owner changed the app’s fields. Your personal view is saved.
			Review it below before using it with the updated records.</p>}
		{isolated && !chain.length ? <>
			<ExpandApp expand={() => expand(true)} />
			<AppViewport active={expanded} exit={() => expand(false)}>{isolated}</AppViewport>
		</> : isolated}
		{rows && inputs.map((input) => <div key={input.name}>
			{inputs.length > 1 && <h3>{input.name === "self" ? entry.title : input.name}</h3>}
			<Records fields={input.fields} input={input} inputs={inputs} mutate={mutate} />
		</div>)}
		{error && <p className="danger">{error}</p>}
	</>
}

export const GuestSwitcher = function () {
	const [links, setLinks] = useState<{ workspace: string; invite: string; title: string }[]>([])
	useEffect(() => {
		let alive = true
		const refresh = async function () {
			const all = new Map<string, { workspace: string; invite: string; title: string }>()
			const account = managedAccount()
			if (account) for (const { workspace, invite } of await managedGrants().catch(() => []))
				all.set(workspace, { workspace, invite, title: "Shared workspace · " + workspace.slice(0, 8) })
			for (const guest of await guestCopies()) {
				const invite = guest.access[0]
				if (invite && (guest.catalog.length || guest.workspace.readUntil > Date.now())) all.set(guest.id, {
					workspace: guest.id, invite,
					title: "Shared · " + (guest.catalog.find((item) => item.key === guest.last)?.title ?? guest.id.slice(0, 8)),
				})
			}
			if (alive && managedAccount() === account) setLinks([...all.values()])
		}
		const load = function () { void refresh().catch(() => {}) }
		load()
		window.addEventListener("storage", load)
		window.addEventListener(guestEvent, load)
		return () => {
			alive = false
			window.removeEventListener("storage", load)
			window.removeEventListener(guestEvent, load)
		}
	}, [])
	if (!links.length) return null
	return <div className="stack">
		{links.map((link) => <a key={link.workspace} href={invitationLink(link.workspace, link.invite)}>{link.title}</a>)}
	</div>
}

export const GuestWorkspace = function ({ workspace, invite }: { workspace: string; invite: string }) {
	const [cache, setCache] = useState<GuestCache>()
	const shellStatus = useShellStatus()
	const [code, setCode] = useState("")
	const [status, setStatus] = useState("Connecting…")
	const [error, setError] = useState("")
	const [busy, setBusy] = useState(false)
	const connect = async function (pass?: string) {
		setBusy(true)
		setError("")
		try {
			await syncGuest(workspace, invite, pass)
			setStatus("Connected")
			if (pass) setCode("")
		} catch (error) {
			setStatus("Waiting for desktop")
			setError(failure(error))
		} finally {
			setBusy(false)
		}
	}
	useEffect(() => {
		let alive = true
		let sequence = 0
		const refresh = async function () {
			const request = ++sequence
			const value = await readGuest(workspace)
			if (alive && sequence === request) setCache(value)
		}
		const load = function () { void refresh().catch((e) => setError(failure(e))) }
		let running = false
		const retry = function () {
			if (running) return
			running = true
			syncGuest(workspace, invite).then(() => {
				if (alive) setStatus("Connected")
			}).catch((e) => {
				if (alive) setStatus("Offline · " + failure(e))
			}).finally(() => { running = false })
		}
		window.addEventListener(guestEvent, load)
		window.addEventListener("storage", load)
		window.addEventListener("online", retry)
		load()
		retry()
		const timer = setInterval(() => { load(); retry() }, 8000)
		return () => {
			alive = false
			clearInterval(timer)
			window.removeEventListener(guestEvent, load)
			window.removeEventListener("storage", load)
			window.removeEventListener("online", retry)
		}
	}, [workspace, invite])
	const confirmed = cache && (!cache.account || cache.account === managedAccount()) ? cache : undefined
	const copy = useMemo(() => confirmed?.pending.length ? projectGuest(confirmed) : confirmed, [confirmed])
	const selected = copy?.catalog.find((item) => item.key === copy.last)
	const content = copy?.contents.find((item) => item.key === selected?.key)
	const needed = new Set(confirmed && neededGuest(confirmed, copy))
	const editor = copy && copy.workspace.editUntil > Date.now()
	const pending = copy ? [...copy.pending, ...copy.edits] : []
	const send = async function (edit: GuestEdit) {
		try {
			await queueWorkspaceEdit(workspace, edit)
			void connect()
		} catch (e) {
			setError(failure(e))
		}
	}
	const choose = async function (key: string, pin = false) {
		try {
			if (pin) await pinGuest(workspace, key)
			else await chooseGuest(workspace, key)
			void connect()
		} catch (e) {
			setError(failure(e))
		}
	}
	const place = async function (operation: string, destination?: string) {
		try {
			await placeGuest(workspace, operation, destination)
			await connect()
		} catch (error) { setError(failure(error)) }
	}
	return <main className="guest stack">
		<div className="row between">
			<a className="brand" href="/">D3</a>
			<span className="tag">Shared with you</span>
			<small>{status}{!!pending.length && " · " + pending.length + " pending"}</small>
		</div>
		{error && <p className="danger">{error}</p>}
		{copy?.associated && <small>Your guest invitations are linked to your D3 account.</small>}
		{!copy?.access.includes(invite) && <section className="card stack">
			<h2>Open invitation</h2>
			<p>Enter the separate code from the owner. This invitation is for one recipient. An expired or revoked link cannot be reopened.</p>
			<form className="row controls" onSubmit={(e) => { e.preventDefault(); void connect(code.trim()) }}>
				<input className="grow" type="password" autoComplete="off" value={code} onChange={(e) => setCode(e.target.value)} placeholder="Invitation code" />
				<button className="primary" disabled={busy || !code.trim()}>Accept invitation</button>
			</form>
		</section>}
		{copy && copy.access.length > 0 && <>
			<WorkspaceFullscreen />
			<InstallHelp />
			{copy.catalog.length > 1 && <select value={copy.last} onChange={(e) => choose(e.target.value)}>
				{copy.catalog.map((entry) => <option key={entry.key} value={entry.key}>
					{entry.title} · {entry.kind === "chat" ? "Conversation" : entry.kind === "template" ? "Template" : entry.kind === "view" ? "View" : "All records"}
				</option>)}
			</select>}
			{!selected && <p>No shared items are available yet.</p>}
			{selected && <section className="card stack" key={selected.key}>
				<div className="row controls between">
					<h2>{selected.title}</h2>
					<span className="tag">{selected.editUntil > Date.now() ? "Edit" : "View"}</span>
					<button onClick={() => choose(selected.key, true)}>
						{copy.pins.includes(selected.key) ? "Unpin" : "Keep offline"}
					</button>
				</div>
				{[...needed].some((key) => !copy.contents.some((c) => c.key === key)) &&
					<small>Some content is still waiting to be saved offline.</small>}
				{content?.template
					? <GuestTemplate key={content.tag} template={content.template} edit={selected.editUntil > Date.now()}
						create={!!editor} send={send} pending={busy || !!copy.edits.length} />
					: <Frame copy={copy} entry={selected} changed={() => void connect()} />}
				{selected.kind === "records" && <GuestViewEditor entry={selected} key={JSON.stringify(copy.personal[selected.key])}
					workspace={workspace} personal original={copy.personal[selected.key]} />}
				{selected.kind === "records" && copy.previousPersonal?.[selected.key] &&
					<button onClick={() => savePersonal(workspace, selected.key, copy.previousPersonal?.[selected.key])}>
						Restore previous personal view
					</button>}
				{editor && (selected.kind === "records" || content?.program) &&
					<GuestViewEditor key={selected.version} entry={selected} original={content?.program}
						workspace={workspace} send={send} />}
			</section>}
			{editor && <NewResource send={send} />}
			{copy.edits.some((e) => !e.error) && <small>Workspace changes will appear when the desktop confirms them.</small>}
			{pending.filter((write) => write.error).map((write) => <div key={write.operation} className="card stack">
				<b>Unsent edit · {write.error}</b>
				<pre className="app-payload">{JSON.stringify("mutation" in write ? write.mutation : write.action, null, 2)}</pre>
				{"destinations" in write && write.destinations && (write.destinations.length ?
					write.destinations.map((option) => <button key={option.id} disabled={busy}
						onClick={() => place(write.operation, option.id)}>Add to {option.label}</button>) :
					<button disabled={busy} onClick={() => place(write.operation)}>Check for destinations</button>)}
				<button onClick={() => discardGuest(workspace, write.operation)}>Discard this edit</button>
			</div>)}
			<details>
				<summary>Offline storage · {copy.contents.length} {copy.contents.length === 1 ? "item" : "items"} · {copy.pins.length} pinned</summary>
				<p>Keep your current selection, pins, their inputs and unsent work. Remove other recent copies from this device.</p>
				<button disabled={!copy.contents.some((item) => !needed.has(item.key))}
					onClick={() => clearGuestRecent(workspace).catch((e) => setError(failure(e)))}>Clear recent copies</button>
			</details>
			<button disabled={busy} onClick={() => connect()}>Refresh</button>
		</>}
		<small>{shellStatus}</small>
		<ManagedSignIn />
	</main>
}
