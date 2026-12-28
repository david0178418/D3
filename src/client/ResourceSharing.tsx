import { useContext, useState } from "react"
import { createPortal } from "react-dom"
import { Link2, RefreshCw, Share2, Table2 } from "lucide-react"
import type { AppInput, AppRow, Field, Mutation, Values } from "../applications"
import { canEdit } from "../bindings"
import { inputFields } from "../delivery"
import { collectionOf, layoutDefinition } from "../layout-data"
import { isRoot, resolveView, viewRevision } from "../resource-views"
import type { Replica } from "../resource-protocol"
import type { Application, Resource } from "../shared"
import { date, type Panel } from "./api"
import { Modal } from "./Compose"
import { Runtime } from "./Runtime"
import { OfflineContext } from "./connection"
import { Sharing } from "./Sharing"

export const ReceiveResource = function ({ w, send }: Panel) {
	const [open, setOpen] = useState(false)
	const [link, setLink] = useState("")
	const [code, setCode] = useState("")
	const [busy, setBusy] = useState(false)
	const close = function () {
		if (busy) return
		setOpen(false)
		setLink("")
		setCode("")
	}
	if (!w.desktop) return (
		<details className="card">
			<summary>Open shared item</summary>
			<p>
				Open a single-recipient invitation in your browser and enter the separate code there.
				For a reusable D3 import link, choose Library → Resources → Open shared item on your desktop.
			</p>
		</details>
	)
	return (
		<div className="row">
			<button onClick={() => setOpen(true)}>
				<Link2 /> Open shared item
			</button>
			{open && (
				<Modal title="Open shared item" close={close}>
					<p>
						Paste a reusable D3 import link from someone you trust. Open a single-recipient invitation
						directly in your browser instead. Check the owner’s address before connecting.
					</p>
					<label>
						Invitation link
						<input
							type="url"
							autoComplete="off"
							value={link}
							onChange={(e) => setLink(e.target.value)}
							placeholder="https://desktop.example/#guest=…"
						/>
					</label>
					<label>
						Access code
						<input
							type="password"
							autoComplete="off"
							maxLength={64}
							value={code}
							onChange={(e) => setCode(e.target.value)}
						/>
					</label>
					<p>
						D3 saves the owner’s default view and all records here for offline use. Your personal views and
						provider choices stay here. Edits sync back when the owner is reachable.
					</p>
					<small>
						When D3 confirms expiry, removal or revocation, it deletes this copy, its personal views and
						pending edits. Conversations, separate work and data already sent to providers remain.
					</small>
					<button
						className="primary"
						disabled={busy || !link.trim() || !code.trim()}
						onClick={async () => {
							setBusy(true)
							try {
								if (await send({ op: "receive", link: link.trim(), code: code.trim() })) close()
							} finally {
								setBusy(false)
							}
						}}
					>
						{busy ? "Connecting…" : "Add to Library"}
					</button>
				</Modal>
			)}
		</div>
	)
}

export const SyncStatus = function ({ id, replica, send }: Pick<Panel, "send"> & { id: string; replica: Replica }) {
	const offline = useContext(OfflineContext)
	const { access, pending, conflict, error, expires } = replica
	const online = replica.online && !offline
	const writable = access === "edit"
	const latestValues = conflict?.latest?.values
	const patch = conflict?.mutation.op === "update" ? conflict.mutation.values : undefined
	const resolve = function (apply: boolean, destination?: string) {
		if (!conflict) return
		return send({
			op: "resolveSync",
			id,
			operation: conflict.operation,
			version: conflict.latest?.version,
			destination,
			apply,
		})
	}
	return (
		<section className="card stack" style={{ width: "100%" }}>
			<div className="row between">
				<strong>Shared with you · {writable ? "Edit" : "View only"}</strong>
				<small>Expires {date(expires)}</small>
			</div>
			<div className="row controls">
				<span className="grow">
					{offline ? "Desktop unreachable · using local copy" : error ? "Sync paused" : online ? "Owner connected" : "Owner offline · using local copy"}
					{pending.length > 0 ? " · " + pending.length + " saved on desktop, pending with owner" : online && !error && " · Up to date"}
				</span>
				<button disabled={offline} onClick={() => send({ op: "sync", id })}>
					<RefreshCw /> Sync now
				</button>
			</div>
			<small>
				Changes travel through your desktop to the owner. Disconnected copies cannot be recalled
				immediately. Expiry or confirmed removal clears this copy and its pending edits.
			</small>
			{error && <p className="danger">{error}</p>}
			{!writable && pending.length > 0 && (
				<div>
					<p className="danger">
						The owner changed access to View. Your pending edits are blocked and will stay local.
					</p>
					<details>
						<summary>Review blocked edits</summary>
						<pre className="app-payload">
							{JSON.stringify(
								pending.map((entry) => entry.mutation),
								null,
								2,
							)}
						</pre>
					</details>
				</div>
			)}
			{writable && conflict?.rejected && (
				<div className="stack">
					<h3>The owner could not save this edit</h3>
					<p>{conflict.rejected}</p>
					<pre className="app-payload">{JSON.stringify(conflict.mutation, null, 2)}</pre>
					{conflict.mutation.op === "insert" && (
						<small>Discarding this new record also drops its later edits.</small>
					)}
					<div className="row">
						{conflict.destinations?.map((choice) => <button key={choice.id}
							disabled={!online} onClick={() => resolve(true, choice.id)}>
							Add to {choice.label}
						</button>)}
						{!conflict.destinations?.length && <button disabled={!online} onClick={() => resolve(true)}>
							Retry edit
						</button>}
						<button disabled={!online} onClick={() => resolve(false)}>
							Discard edit
						</button>
					</div>
				</div>
			)}
			{writable && conflict && !conflict.rejected && (
				<div className="stack">
					<h3>{conflict.latest ? "Resolve a conflicting edit" : "This record was deleted"}</h3>
					{!conflict.latest && <small>Keeping the deletion discards all pending edits to this record.</small>}
					{latestValues && (
						<details>
							<summary>Latest record</summary>
							<pre className="app-payload">{JSON.stringify(latestValues, null, 2)}</pre>
						</details>
					)}
					{latestValues && patch ? (
						<>
							<div className="data-table">
								<table>
									<thead>
										<tr>
											<th>Field</th>
											<th>Latest</th>
											<th>Your change</th>
										</tr>
									</thead>
									<tbody>
										{conflict.fields.map((name) => (
											<tr key={name}>
												<th>{name}</th>
												<td>{JSON.stringify(latestValues[name])}</td>
												<td>{JSON.stringify(patch[name])}</td>
											</tr>
										))}
									</tbody>
								</table>
							</div>
							<small>Your other changes will still sync.</small>
						</>
					) : (
						<pre className="app-payload">
							Your change ·{" "}
							{conflict.mutation.op === "remove" ? "Delete record" : JSON.stringify(conflict.mutation.values)}
						</pre>
					)}
					{!online && <small>Reconnect to the owner before resolving this edit.</small>}
					<div className="row controls">
						<button disabled={!online} onClick={() => resolve(false)}>
							Keep latest
						</button>
						{conflict.latest && (
							<button disabled={!online} onClick={() => resolve(true)}>
								Apply my change
							</button>
						)}
					</div>
				</div>
			)}
		</section>
	)
}

type EditorProps = {
	fields: Field[]
	input: AppInput
	inputs: AppInput[]
	mutate: (change: Mutation) => Promise<void>
	builtin?: Replica["builtin"]
}

// Use the original row version and only changed fields. Runtime owns the
// operation ID, retry and conflict flow, just as it does for generated views.
export const Records = function ({ fields, input, inputs, mutate, builtin }: EditorProps) {
	const [draft, setDraft] = useState<AppRow | "new">()
	const [busy, setBusy] = useState(false)
	const single = builtin === "document"
	const labeled = builtin === "list" || builtin === "chart"
	const choices = new Map(fields.flatMap(({ references }) => {
		if (!references) return []
		const rows = inputs.find((i) => i.name === references)?.rows ?? []
		const labels = new Map(rows.map(({ id, values }, index) => {
			const title = Object.values(values).find((v) => typeof v === "string" && v.trim())
			return [id, (index + 1) + ". " + String(title || references).slice(0, 220)]
		}))
		return [[references, labels] as const]
	}))
	const save = async function (change: Mutation) {
		setBusy(true)
		try {
			await mutate(change)
			setDraft(undefined)
		} catch {
			// Runtime displays denials and unconfirmed writes alongside the draft.
		} finally {
			setBusy(false)
		}
	}
	if (input.writable && draft) {
		const before = draft === "new" ? undefined : draft
		const submit = function (form: FormData) {
			const values: Values = {}
			for (const { name, type, optional } of fields) {
				const key = "field_" + name
				const raw = form.get(key)
				const current = before?.values[name]
				if (optional && raw === "" && current === undefined) continue
				const value = type === "boolean" ? (optional ? raw === "true" : form.has(key)) :
					type === "number" ? Number(raw) : String(raw)
				// Textareas normalize line endings, even for untouched fields.
				if (typeof current === "string" && current.replace(/\r\n?/g, "\n") === value) continue
				if (current !== value) values[name] = value
			}
			if (!before) return save({ op: "insert", name: input.name, values })
			if (!Object.keys(values).length) return setDraft(undefined)
			return save({ op: "update", name: input.name, id: before.id, version: before.version, values })
		}
		return (
			<form
				className="stack"
				onSubmit={(event) => {
					event.preventDefault()
					void submit(new FormData(event.currentTarget))
				}}
			>
				{fields.map(({ name, type, optional, default: initial, references }) => (
					<label key={name}>
						{name}{" "}
						{references ? (
							<select name={"field_" + name} defaultValue={String(before?.values[name] ?? "")}
								required={!optional || before?.values[name] !== undefined}>
								<option value="">{choices.get(references)?.size ? "Choose an entry" : "Add an entry to " + references + " first"}</option>
								{Array.from(choices.get(references) ?? [], ([id, label]) =>
									<option key={id} value={id}>{label}</option>)}
							</select>
						) : type === "boolean" && optional ? (
							<select name={"field_" + name} defaultValue={String((before ? before.values[name] : initial) ?? "")}>
								{before?.values[name] === undefined && <option value="">Unknown</option>}
								<option value="true">Yes</option><option value="false">No</option>
							</select>
						) : type === "boolean" ? (
							<input type="checkbox" name={"field_" + name} defaultChecked={(before ? before.values[name] : initial) === true} />
						) : type === "number" ? (
							<input
								name={"field_" + name}
								type="number"
								step="any"
								required={!optional || before?.values[name] !== undefined}
								defaultValue={String((before ? before.values[name] : initial) ?? "")}
							/>
						) : (
							<textarea
								name={"field_" + name}
								maxLength={labeled ? 200 : 100_000}
								required={labeled && name === "label"}
								rows={single ? 10 : 2}
								defaultValue={String((before ? before.values[name] : initial) ?? "")}
							/>
						)}
					</label>
				))}
				<div className="row controls">
					<button className="primary" disabled={busy}>
						Save changes
					</button>
					<button type="button" disabled={busy} onClick={() => setDraft(undefined)}>
						Cancel
					</button>
					{before && !single && (
						<button
							className="danger"
							type="button"
							disabled={busy}
							onClick={() => {
								if (confirm("Delete this record for everyone?"))
									void save({ op: "remove", name: input.name, id: before.id, version: before.version })
							}}
						>
							Delete record
						</button>
					)}
				</div>
			</form>
		)
	}
	return (
		<>
			<div className="row between">
				<small>
					{input.rows.length} {input.rows.length === 1 ? "record" : "records"}
				</small>
				{input.writable && !single && (
					<button disabled={input.rows.length >= 500} onClick={() => setDraft("new")}>
						Add record
					</button>
				)}
			</div>
			<div className="data-table">
				<table>
					<thead>
						<tr>
							{input.writable && <th />}
							{fields.map((f) => (
								<th key={f.name}>{f.name}</th>
							))}
						</tr>
					</thead>
					<tbody>
						{input.rows.map((row) => (
							<tr key={row.id}>
								{input.writable && (
									<td>
										<button onClick={() => setDraft(row)}>Edit</button>
									</td>
								)}
								{fields.map((f) => (
									<td key={f.name}>{f.references
										? choices.get(f.references)?.get(String(row.values[f.name])) ?? "Unknown"
										: String(row.values[f.name] ?? "Unknown")}</td>
								))}
							</tr>
						))}
					</tbody>
				</table>
			</div>
		</>
	)
}

type Shareable = Application | Resource

export const ShareItem = function ({ w, send, busy, item, view }: Panel & { busy: boolean; item: Shareable; view?: Shareable }) {
	const [open, setOpen] = useState(false)
	const [saving, setSaving] = useState(false)
	const offline = useContext(OfflineContext)
	const root = isRoot(item) ? item : w.items.find((candidate) => candidate.id === item.personalFor)
	if (!isRoot(root) || (root.kind === "application" && root.received)) return null
	const current = resolveView(w.items, {
		resourceId: root.id,
		viewId: view?.id ?? item.defaultView ?? item.id,
	})
	if (!current) return null
	const share = async function () {
		if (root.temporary) {
			setSaving(true)
			try {
				if (!await send({ op: "keep", id: root.id, version: root.history.length })) return
			} finally {
				setSaving(false)
			}
		}
		setOpen(true)
	}
	return <>
		<button className="item-share" disabled={saving || busy || offline} title={offline ? "Reconnect to share" : undefined} onClick={share}>
			<Share2 /> {saving ? "Saving…" : root.temporary ? "Save and share" : "Share"}
		</button>
		{open && !root.temporary && createPortal(
			<Modal title={"Share " + root.title} close={() => setOpen(false)}>
				<Sharing key={current.id} workspace={w} item={root} view={current} send={send} />
			</Modal>,
			document.body,
		)}
	</>
}

type SharingProps = Panel & { item: Shareable; reload: () => Promise<void> }

export const ResourceSharing = function ({ w, send, item, reload }: SharingProps) {
	const [dialog, setDialog] = useState(false)
	const close = function () {
		setDialog(false)
	}
	if (item.kind !== "application" || item.personalFor || item.temporary) return null
	const data = w.items.find((i) => i.id === item.data)
	if (data?.kind !== "data" || (item.received && !data.replica)) return null
	const view = item.defaultView
		? w.items.find((i) => i.id === item.defaultView && i.kind === "application")
		: item
	if (view?.kind !== "resource" && view?.kind !== "application") return null
	const replica = data.replica
	return (
		<>
			<button onClick={() => setDialog(true)}>
				<Table2 /> {canEdit(data) ? "Manage records" : "View records"}
			</button>
			{dialog && createPortal(
				<Modal title={item.title} close={close}>
					<Runtime
						workspace={w}
						key={JSON.stringify(viewRevision(view))}
						path={[viewRevision(view)]}
						reload={reload}
						render={(inputs, mutate) =>
							inputs.filter((input) => !input.error && (input.name === "self" || collectionOf(input.name))).map((input) =>
								<div key={input.name}>
									{input.name !== "self" && <h3>{input.name}</h3>}
									<Records fields={inputFields(data, input.name,
										view.kind === "application" ? layoutDefinition(view, data, "self") : undefined)}
										input={input} inputs={inputs} mutate={mutate} builtin={replica?.builtin} />
								</div>
							)}
					/>
				</Modal>,
				document.body,
			)}
		</>
	)
}
