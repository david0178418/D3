import { ArrowLeft, ChevronRight, Eye, Import, Layers, Link2, PanelsTopLeft, Pencil, type LucideIcon } from "lucide-react"
import { editableView, GuestInvitations, SharingConnection, supportsInvitations } from "./GuestInvitations"
import { itemNoun } from "./item-labels"
import { useSharingPause } from "./connection"
import { isDefault } from "../resource-views"
import { SourceInvitation } from "./SourceInvitation"
import type { ViewRef } from "../resource-views"
import type { Invitation as Grant } from "./subscriptions"
import { CopyField } from "./CopyField"
import { useEffect, useMemo, useState } from "react"
import { z } from "zod"
import { canEdit, resourceSource, records } from "../bindings"
import { directFrame, readInputs } from "../grants"
import {
	guestSchema,
	type Action,
	type Application,
	type Permission,
	type Guest,
	type Result,
	type ShareKind,
	type Task,
	type Workspace,
} from "../shared"
import { AppReview, GuestApplications, reviewFrames } from "./AppSharing"
import { Code } from "./Applications"
import { Isolated } from "./Isolated"

export const shareTitles = {
	application: "App",
	resource: "D3 import",
	conversation: "Selected messages",
} satisfies Record<ShareKind, string>

const rights = {
	application: "Use the shared app and approved live records.",
	resource: "Use the owner's default view and all current records.",
	conversation: "Read these selected messages. Side chats, files, activity and future messages stay private.",
} satisfies Record<ShareKind, string>

const Message = function ({ role, text }: { role: string; text: string }) {
	const author = role === "you" ? "Owner" : role === "assistant" ? "D3" : "Guest"
	return (
		<div style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
			<strong>{author}</strong> · {text}
		</div>
	)
}

const Content = function ({ guest }: { guest: Pick<Guest, "mode" | "title" | "snapshot"> }) {
	return (
		<div className="stack card">
			<h2>{guest.title}</h2>
			<p className="muted">{rights[guest.mode]}</p>
			{guest.snapshot?.map((m, i) => <Message key={i} {...m} />)}
		</div>
	)
}

type SharingProps = {
	workspace: Workspace
	item: Task | Application
	send: (action: Action) => Promise<Result | undefined>
}

const versionOf = function (item: Task | Application) {
	return item.kind === "task" ? item.messages.length : item.history.length
}

type Access = "read" | "edit"

const reviewResource = function (workspace: Workspace, item: string, access: Access) {
	try {
		const frame = directFrame(workspace.items, { mode: "resource", item, access })
		const source = resourceSource(workspace.items, item)
		const inputs = readInputs(workspace.items, frame.path, { mode: "resource", item, access })
			.map((input) => ({ ...input, writable: false }))
		return { ...frame, rows: records(source), inputs, canEdit: canEdit(source) }
	} catch {
		return undefined
	}
}

const ResourceReview = function ({
	preview,
	access,
	change,
}: {
	preview: ReturnType<typeof reviewResource>
	access: Access
	change: (value: Access) => void
}) {
	if (!preview) return <p className="danger">This item is unavailable.</p>
	const { program, rows, title, missing } = preview
	return (
		<>
			<label className="row">
				Access
				<select value={access} onChange={(e) => change(e.target.value === "edit" ? "edit" : "read")}>
					<option value="read">View</option>
					{preview.canEdit && <option value="edit">Edit</option>}
				</select>
			</label>
			<p>
				Share <b>every record</b> in <b>{title}</b>, including attached files, hidden items and all future changes
				to the records and default view.
				{access === "edit" && " Editors can add, change and delete records for everyone."}
			</p>
			<p>
				Browser guests use the default view. Recipients with D3 can keep an offline copy, create personal
				views and send data to an external provider. Only invite people you trust.
			</p>
			<small>
				Your conversations, history, credentials, personal views and other items stay private.
				Check the default view’s code for copied details. Revocation removes the D3 copy on reconnect.
				It cannot recall outside copies or data already sent to providers.
			</small>
			{missing.length > 0 && (
				<p className="danger">Connected items are excluded. Some parts of the view may be unavailable.</p>
			)}
			<section className="stack card">
				<h3>Default view · saving disabled</h3>
				<details>
					<summary>Review all records · {rows.length}</summary>
					<pre className="app-payload">{JSON.stringify(rows.map(({ values, file }) => file ? { values, file: file.name } : values), null, 2)}</pre>
				</details>
				<Code program={program} />
				<Isolated
					key={access}
					program={program}
					inputs={preview.inputs}
					mutate={async () => {
						throw Error("Saving disabled in previews.")
					}}
				/>
			</section>
		</>
	)
}

type Choice = "view" | "edit" | "all" | "reusable" | "import"

const Option = function ({ icon: Icon, title, detail, choose, tone }: {
	icon: LucideIcon; title: string; detail: string; choose: () => void; tone?: "amber" | "purple"
}) {
	return <button className="share-option" onClick={choose}>
		<span className="share-symbol" data-tone={tone}><Icon /></span>
		<span><b>{title}</b><small>{detail}</small></span>
		<ChevronRight />
	</button>
}

export const Sharing = function ({ workspace, item, view, send }: SharingProps & { view?: Application }) {
	const [choice, setChoice] = useState<Choice>()
	if (item.kind === "task") return <ReusableLink workspace={workspace} item={item} send={send} />

	const active = view ?? item
	const invites = supportsInvitations(workspace)
	const reusable = isDefault(workspace.items, active)
	const full = workspace.items.some((i) => i.id === item.data && i.kind === "data" && !i.replica)
	const edit = invites && editableView(workspace, active)
	const noun = itemNoun(item)
	if (choice) {
		const all = choice === "all"
		const personal = all || choice === "view" || choice === "edit"
		const direct = choice === "import"
		return <div className="stack share-flow">
			<button className="plain" onClick={() => setChoice(undefined)}><ArrowLeft /> Sharing options</button>
			{invites && personal ? <GuestInvitations w={workspace} subject={{
				scope: all ? "resource" : "view",
				id: all ? item.id : active.id,
				access: choice === "edit" ? "edit" : "view",
			}} /> :
				<ReusableLink workspace={workspace} item={direct ? item : active} send={send}
					direct={direct} />}
		</div>
	}
	return <div className="stack share-flow share-menu">
		<SharingConnection w={workspace} kind={invites ? reusable || full ? "both" : "invitation" : "reusable"} />
		<h3>What should they be able to do?</h3>
		<div>
			{(invites || reusable) && <Option icon={Eye} title={"Let someone view my " + noun}
				detail={invites ? "Invite one person to see the contents and future changes."
					: "Create a reusable link and review what anyone with the link and code can see."}
				choose={() => setChoice("view")} />}
			{edit && <Option icon={Pencil} title={"Let someone edit my " + noun} tone="amber"
				detail="Invite one person to change the original data. Changes affect everyone."
				choose={() => setChoice("edit")} />}
			{!invites && !reusable && <p>Update the connected desktop to invite someone to this view.</p>}
		</div>
		{(invites || reusable || full) && <details className="share-advanced">
			<summary>Advanced options</summary>
			{invites && <Option icon={PanelsTopLeft} title="Just this view"
				detail={"Invite one person to use " + active.title + " and the data this view needs."}
				choose={() => setChoice("view")} />}
			{invites && full && <Option icon={Layers} title="All data and related views" tone="amber"
				detail="Give one person every record, including hidden entries, future changes and views they can open."
				choose={() => setChoice("all")} />}
			{reusable && <Option icon={Link2} title="Reusable link" tone="purple"
				detail="Anyone with the link and code can open it in a browser until it expires."
				choose={() => setChoice("reusable")} />}
			{full && <Option icon={Import} title="D3 import link" tone="purple"
				detail="Anyone with the link and code can keep a synced copy of all records and the default view in D3."
				choose={() => setChoice("import")} />}
		</details>}
		<small>You’ll review access before creating an invitation or link.</small>
	</div>
}

const ReusableLink = function ({ workspace, item, send, direct }: SharingProps & { direct?: boolean }) {
	const [review, setReview] = useState(item)
	const pause = useSharingPause()
	const [revision, setRevision] = useState<string | undefined>(workspace.revision)
	if (pause && revision !== undefined) setRevision(undefined)
	const [recipient, setRecipient] = useState("")
	const [access, setAccess] = useState<Access>("read")
	const [permissions, setPermissions] = useState<Permission[]>([])
	const [hours, setHours] = useState(24)
	const [selected, setSelected] = useState<number[]>([])
	const [created, setCreated] = useState<Result>()
	const [busy, setBusy] = useState(false)
	const mode = direct ? "resource" : review.kind === "application" ? "application" : "conversation"
	const replacement =
		direct && review.kind !== "task" && review.defaultView
			? workspace.items.find((i) => i.id === review.defaultView && i.kind === "application")
			: undefined
	const version = replacement?.kind === "application" ? replacement.history.length : versionOf(review)
	const stale =
		revision === undefined ||
		item.id !== review.id ||
		((direct || review.kind === "application") && revision !== workspace.revision) ||
		versionOf(review) !== versionOf(item)
	const snapshot = review.kind === "task" ? review.messages.filter((_, i) => selected.includes(i)) : undefined
	const title = mode === "conversation" ? "Selected messages" : review.title
	const frames = useMemo(() => {
		if (!direct && review.kind === "application" && !stale && !created)
			return reviewFrames(workspace.items, review, permissions)
	}, [review, stale, created, permissions, workspace.items, direct])
	const preview = useMemo(() => {
		if (direct && !stale && !created) return reviewResource(workspace, review.id, access)
	}, [direct, stale, created, workspace, review.id, access])
	const links = workspace.shares.filter(
		(share) => share.item === item.id && (share.mode === "resource") === !!direct,
	)
	const needsRecipient = direct || mode === "application"
	const create = async function () {
		if (pause || stale) return
		setBusy(true)
		try {
			const result = await send({
				op: "share",
				mode,
				id: item.id,
				version,
				selected,
				hours,
				revision: workspace.revision,
				...(mode === "application" ? { permissions, recipient: recipient.trim() } : {}),
				...(direct ? { access, recipient: recipient.trim(), reviewedView: preview?.path[0]?.id } : {}),
			})
			if (result?.link && result.code) setCreated(result)
		} finally {
			setBusy(false)
		}
	}
	return (
		<div className="stack">
			<h3>{direct ? "Reusable D3 import link" : "Reusable link"}</h3>
			<SharingConnection w={workspace} kind="reusable" />
			{created?.link && created.code ? (
				<>
					<p>
						Send the link and code separately. Anyone with both can open this invitation until it expires.
						This is the only time the code is shown.
					</p>
					<CopyField label="Link" value={created.link} />
					<CopyField label="Access code" value={created.code} />
					{direct && (
						<p>Open the link in a browser or go to Apps → Open shared item in D3 and paste both.</p>
					)}
					<button
						onClick={() => {
							setCreated(undefined)
							setRecipient("")
							setPermissions([])
							setAccess("read")
							if (direct || item.kind === "application") {
								setReview(item)
								setRevision(workspace.revision)
							}
						}}
					>
						Create another invitation
					</button>
				</>
			) : pause ? <p className="danger">{pause}</p> : (
				<>
					<div className="row">
						{needsRecipient && (
							<label>
								Recipient
								<input
									placeholder="Name for this invitation"
									maxLength={200}
									value={recipient}
									onChange={(e) => setRecipient(e.target.value)}
								/>
							</label>
						)}
						<label className="row">
							Expires in
							<select value={hours} onChange={(e) => setHours(Number(e.target.value))}>
								<option value={1}>1 hour</option>
								<option value={24}>1 day</option>
								<option value={168}>7 days</option>
								<option value={720}>30 days</option>
							</select>
						</label>
					</div>
					{review.kind === "task" &&
						review.messages.map((message, index) => (
							<label key={index} className="row">
								<input
									type="checkbox"
									checked={selected.includes(index)}
									disabled={selected.length >= 100 && !selected.includes(index)}
									onChange={(e) =>
										setSelected(e.target.checked ? [...selected, index] : selected.filter((i) => i !== index))
									}
								/>
								<Message {...message} />
							</label>
						))}
					{stale ? (
						<div className="stack">
							<b>
								{review.kind === "application"
									? "The workspace changed. Review permissions again before sharing."
									: "This item changed. Review it again before sharing."}
							</b>
							<button
								onClick={() => {
									setReview(item)
									setSelected([])
									setPermissions([])
									setRevision(workspace.revision)
								}}
							>
								Refresh preview
							</button>
						</div>
					) : (
						<>
							{direct ? (
								<ResourceReview preview={preview} access={access} change={setAccess} />
							) : review.kind === "application" && frames !== undefined ? (
								<AppReview
									items={workspace.items}
									app={review}
									permissions={permissions}
									change={setPermissions}
									frames={frames}
								/>
							) : (
								<>
									<strong>Guest preview</strong>
									<Content guest={{ mode, title, snapshot }} />
								</>
							)}
							{needsRecipient && (
								<p>The recipient name is a private label. D3 does not verify identity.</p>
							)}
							<p>
								Anyone with the link and separate code has this access. Keep D3 running and the computer awake
								and reachable.
							</p>
							<button
								className="primary"
								disabled={
									busy ||
									(needsRecipient && !recipient.trim()) ||
									(direct && !preview) ||
									snapshot?.length === 0 ||
									(mode === "application" && !Array.isArray(frames))
								}
								onClick={create}
							>
								Create link and code
							</button>
						</>
					)}
				</>
			)}
			{links.length > 0 && <h3>Active invitations</h3>}
			{direct && links.length > 0 && (
				<small>
					Revoke to remove the recipient’s D3 copy, personal views and pending edits on reconnect.
					To keep read access, change Edit to View in Settings → Reusable links.
				</small>
			)}
			{links.map((link) => (
				<div className="row" key={link.id}>
					<div className="grow">
						{link.recipient ?? shareTitles[link.mode]} · {link.id.slice(-6)} · expires{" "}
						{new Date(link.expires).toLocaleString()}
						{link.mode === "resource" && (link.access === "edit" ? " · Edit" : " · View")}
						{link.permissions && (
							<details>
								<summary>Shared items · {link.permissions.length}</summary>
								{link.permissions.map(({ id, access }) => (
									<p key={id}>
										{workspace.items.find((i) => i.id === id)?.title ?? "Unavailable"} ·{" "}
										{access === "edit"
											? "View and edit records"
											: access === "read"
												? "View records"
												: "View code"}
									</p>
								))}
							</details>
						)}
					</div>
					<button
						className="danger"
						onClick={async () => {
							if ((await send({ op: "revoke", id: link.id })) && created?.link?.endsWith(link.id))
								setCreated(undefined)
						}}
					>
						Revoke
					</button>
				</div>
			))}
		</div>
	)
}

const storageKey = function (id: string) {
	return "d3-guest-" + id
}

const remember = function (id: string, value: string) {
	try {
		if (value) sessionStorage.setItem(storageKey(id), value)
		else sessionStorage.removeItem(storageKey(id))
	} catch {
		// The guest can still use the invitation with browser storage disabled.
	}
}

const sourceKey = (view: string) => "d3-source-" + view
const rememberSource = function (view: string, invitation: Grant) {
	remember(invitation.id, invitation.code)
	try {
		sessionStorage.setItem(sourceKey(view), invitation.id)
	} catch {
		// Keep the invitation in the current page only.
	}
}
const connected = function (view: string) {
	try {
		const id = sessionStorage.getItem(sourceKey(view))
		const code = id && sessionStorage.getItem(storageKey(id))
		if (id && code) return { id, code }
	} catch {
		return
	}
}
const Unavailable = function ({ expected, accept }: { expected: ViewRef; accept: (grant: Grant) => void }) {
	const [open, setOpen] = useState(false)
	return (
		<div className="stack">
			<p className="danger">Shared item unavailable</p>
			<button onClick={() => setOpen(true)}>Open source invitation</button>
			{open && (
				<SourceInvitation
					expected={expected}
					done={(result) => {
						setOpen(false)
						if (result) accept(result.invitation)
					}}
				/>
			)}
		</div>
	)
}

const Invitation = function ({
	id,
	embedded,
}: {
	id: string
	embedded?: { ref: ViewRef; grant: Grant; replace: (grant: Grant) => void }
}) {
	const [code, setCode] = useState(() => {
		if (embedded) return embedded.grant.code
		try {
			return sessionStorage.getItem(storageKey(id)) ?? ""
		} catch {
			return ""
		}
	})
	const invitation = useMemo(() => ({ id, code }), [id, code])
	const [access, setAccess] = useState(new Map<string, Grant>())
	const accept = function (view: string, grant: Grant) {
		rememberSource(view, grant)
		setAccess((previous) => new Map(previous).set(view, grant))
	}
	const [settled, setSettled] = useState(() => {
		try {
			return localStorage.getItem(storageKey(id)) === "settled"
		} catch {
			return false
		}
	})
	const [draft, setDraft] = useState("")
	const [guest, setGuest] = useState<Guest>()
	const [error, setError] = useState("")
	const [offline, setOffline] = useState(false)

	useEffect(() => {
		if (!code || settled) return
		const controller = new AbortController()
		let timer: number | undefined
		let revision: string | undefined
		const update = async function () {
			try {
				const response = await fetch("/guest", {
					method: "POST",
					credentials: "omit",
					redirect: "error",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ id, code, revision }),
					signal: AbortSignal.any([controller.signal, AbortSignal.timeout(60000)]),
				})
				if (response.status >= 500) throw Error("Host unavailable")
				if (response.status === 204) {
					if (!controller.signal.aborted) setOffline(false)
					return
				}
				const body: unknown = await response.json()
				if (controller.signal.aborted) return
				if (!response.ok) {
					const failure = z.object({ error: z.string() }).safeParse(body)
					setError(failure.data?.error ?? "This invitation could not be opened.")
					setOffline(false)
					remember(id, "")
					setGuest(undefined)
					setCode("")
					return
				}
				const result = guestSchema.parse(body)
				revision = response.headers.get("x-d3-revision") ?? undefined
				setGuest(result)
				setOffline(false)
				remember(id, code)
				const source = result.frames?.[0]?.path[0]?.id
				if (source && (result.mode === "resource" || result.mode === "application"))
					rememberSource(source, { id, code })
			} catch {
				if (controller.signal.aborted) return
				setOffline(true)
			} finally {
				if (!controller.signal.aborted) timer = window.setTimeout(update, 1200)
			}
		}
		void update()
		return () => {
			controller.abort()
			window.clearTimeout(timer)
		}
	}, [id, code, settled])

	const putAway = function (next: boolean) {
		setSettled(next)
		setGuest(undefined)
		setError("")
		setOffline(false)
		try {
			if (next) localStorage.setItem(storageKey(id), "settled")
			else localStorage.removeItem(storageKey(id))
		} catch {
			// In private browsing this choice may last only until refresh.
		}
	}
	const submit = function () {
		setError("")
		setCode(draft.trim())
		setDraft("")
	}

	const applications = guest && (
		<GuestApplications
			frames={guest.frames ?? []}
			guest={invitation}
			embedded={!!embedded}
			picker={(choose) => (
				<SourceInvitation
					done={(result) => {
						if (result) accept(result.ref.viewId, result.invitation)
						choose(result?.ref ?? null)
					}}
				/>
			)}
			connect={(ref) => {
				const grant = access.get(ref.viewId) ?? connected(ref.viewId)
				const replace = (next: Grant) => accept(ref.viewId, next)
				return grant ? (
					<Invitation key={grant.id} id={grant.id} embedded={{ ref, grant, replace }} />
				) : (
					<Unavailable expected={ref} accept={replace} />
				)
			}}
		/>
	)
	if (embedded) {
		if (offline) return <p className="danger">Connection error · reconnecting…</p>
		const first = guest?.frames?.[0]
		if (
			first?.path[0]?.id === embedded.ref.viewId &&
			(first.resourceId ?? first.path[0].id) === embedded.ref.resourceId
		)
			return applications
		if (code && !error && !settled) return <small>Checking access…</small>
		return <Unavailable expected={embedded.ref} accept={embedded.replace} />
	}

	return (
		<div className="guest stack">
			<h1>D3 · Shared with you</h1>
			{error && (
				<div className="card stack">
					{error}
					<button onClick={() => setError("")}>Dismiss</button>
				</div>
			)}
			{settled ? (
				<>
					<p>Closed on this browser. The original is unchanged.</p>
					<button className="primary" onClick={() => putAway(false)}>
						Reopen
					</button>
				</>
			) : !code ? (
				<>
					<label>
						Enter the access code sent separately
						<input
							autoComplete="off"
							autoCapitalize="off"
							maxLength={64}
							value={draft}
							placeholder="Access code"
							onChange={(e) => setDraft(e.target.value)}
							onKeyDown={(e) => {
								if (e.key === "Enter" && draft.trim()) submit()
							}}
						/>
					</label>
					<button className="primary" onClick={submit} disabled={!draft.trim()}>
						Open invitation
					</button>
				</>
			) : (
				<>
					{offline ? (
						<b>Desktop disconnected. Reconnecting…</b>
					) : guest ? (
						<p className="muted">Connected · expires {new Date(guest.expires).toLocaleString()}</p>
					) : (
						<p>Connecting…</p>
					)}
					{guest && (
						<>
							{guest.mode === "resource" && (
								<p className="muted">
									Using the owner’s default view. For offline access and personal views, enter the invitation
									link and code in your own D3 under Apps → Open shared item.
								</p>
							)}
							{guest.mode === "conversation" ? <Content guest={guest} /> : applications}
							<button onClick={() => putAway(true)}>
								Close on this browser
							</button>
						</>
					)}
				</>
			)}
		</div>
	)
}

export const GuestPage = function ({ id }: { id: string }) {
	return <Invitation key={id} id={id} />
}
