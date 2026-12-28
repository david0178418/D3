import { itemType } from "./item-labels"
import type { Workspace } from "../shared"
import { restoreSchema } from "../recovery"
import { z } from "zod"
import type { Values } from "../applications"
import { reviewTarget } from "./reconciliation"
import { useState } from "react"
import { backup, copySchema, recover, resolveEntry, sourceOf, type Copy } from "./offline"
import { call, download, date } from "./api"
import { useShellStatus } from "./connection"

// Detect torn downloads and accidental damage, including inline attachments.
const checksum = async function (payload: string) {
	const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(payload))
	return Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, "0")).join("")
}
const saveFile = async function (copy: Copy) {
	const payload = JSON.stringify(backup(copy))
	download("D3-recovery.json", JSON.stringify({ payload, checksum: await checksum(payload) }))
}
type Props = { copy: Copy; reload: () => Promise<void> }
export const Sync = function ({ copy, reload, offline }: { offline: boolean } & Props) {
	const [error, setError] = useState("")
	const count = copy.pending.length
	return (
		<section className="card stack">
			<b>
				{offline ? "Desktop unreachable" : "Desktop connected"} ·{" "}
				{count ? count + " pending on this device" : "No pending edits"}
			</b>
			<small>
				Changes saved here sync when this browser and desktop are both online. Prompts require the desktop.
			</small>
			{copy.pending.map((e) => {
				if (!e.error) return null
				const r = e.request
				const target = reviewTarget(copy.confirmed, e)
				const row = target?.row
				const m = "mutation" in r ? r.mutation : undefined
				const unchanged =
					target?.writable && !target.schemaChanged && !target.viewChanged && !e.historyMissing
				const conflict = unchanged && row && e.conflict && (m?.op === "remove" || !!e.fields?.length)
				const decide = async function (choice: Parameters<typeof resolveEntry>[2]) {
					try {
						await resolveEntry(copy, e, choice)
						setError("")
					} catch (err) {
						setError(String(err))
					}
					await reload()
				}
				return (
					<div key={r.operation + JSON.stringify(target)} className="stack">
						<b>
							{copy.confirmed.items.find((i) => i.id === sourceOf(r))?.title ?? "Workspace"} · {e.error}
						</b>
						{e.original && <small>Original · {JSON.stringify(e.original.values)}</small>}
						{m && m.op !== "insert" && (
							<small>
								Desktop · {row ? "v" + row.version + " " + JSON.stringify(row.values) : "Record unavailable"}
							</small>
						)}
						<small>
							Proposed ·{" "}
							{"action" in r
								? JSON.stringify(r.action)
								: r.mutation.op === "remove"
									? "Delete this record"
									: JSON.stringify(r.mutation.values)}
						</small>
						{m && !target?.writable && (
							<small>
								You can no longer edit the original item here. Check access or reopen it.
								This edit will not move to another item.
							</small>
						)}
						{target?.viewChanged && target.writable && !target.destinations && (
							<small>The view changed. Check this input on the original app before applying.</small>
						)}
						{target?.schemaChanged && !target.destinations && (
							<small>
								Fields changed. Current fields ·{" "}
								{target.fields.map((f) => f.name + " (" + f.type + ")").join(", ")}
							</small>
						)}
						{m?.op === "insert" && target?.destinations ? (
							<div className="row controls">
								{target.destinations.map((choice) =>
									<button key={choice.id} disabled={offline} onClick={() => decide(`place:${choice.id}`)}>
										Add to {choice.label}
									</button>)}
							</div>
						) : m?.op === "insert" && (
							<small>
								Check the desktop for this record first. A previous delivery may have succeeded. If needed,
								re-enter it manually after discarding.
							</small>
						)}
						{!m && <small>Check the current workspace and re-enter this action if needed.</small>}
						{target?.writable && row && m?.op === "update" && (
							<details>
								<summary>Correct fields</summary>
								<form
									className="stack"
									onSubmit={(event) => {
										event.preventDefault()
										const data = new FormData(event.currentTarget)
										const values: Values = {}
										for (const f of target.fields) {
											if (!data.has("apply-" + f.name)) continue
											const value = String(data.get(f.name))
											if (f.type === "number" && (!value.trim() || !Number.isFinite(Number(value)))) {
												setError("Enter a number for " + f.name)
												return
											}
											values[f.name] =
												f.type === "number" ? Number(value) : f.type === "boolean" ? value === "true" : value
										}
										void decide(values)
									}}
								>
									<small>
										Only checked fields will replace desktop values. Unchecked proposals will be dropped.
									</small>
									{target.fields.map((f) => {
										const proposed = Object.hasOwn(m.values, f.name) && typeof m.values[f.name] === f.type
										const value = String(proposed ? m.values[f.name] : row.values[f.name])
										return (
											<label key={f.name}>
												<input type="checkbox" name={"apply-" + f.name} defaultChecked={proposed} />
												{f.name}
												{f.type === "boolean" ? (
													<select name={f.name} defaultValue={value}>
														<option>true</option>
														<option>false</option>
													</select>
												) : (
													<textarea name={f.name} defaultValue={value} />
												)}
											</label>
										)
									})}
									<button disabled={offline}>Apply selected fields to v{row.version}</button>
								</form>
							</details>
						)}
						<div className="row">
							{conflict ? (
								<button disabled={offline} onClick={() => decide("latest")}>
									{e.fields?.length ? "Keep latest for " + e.fields.join(", ") : "Keep latest"}
								</button>
							) : (
								<button onClick={() => decide("discard")}>Discard change</button>
							)}
							{row && unchanged && m?.op === "update" && (
								<button disabled={offline} onClick={() => decide("mine")}>
									Apply mine to v{row.version}
								</button>
							)}
							{row && target?.writable && m?.op === "remove" && (
								<button disabled={offline} onClick={() => decide("delete")}>
									Delete reviewed record v{row.version}
								</button>
							)}
							{target?.retryInsert && (
								<button disabled={offline} onClick={() => decide("retry")}>
									Retry original delivery
								</button>
							)}
						</div>
					</div>
				)
			})}
			{error && <p className="danger">{error}</p>}
			<button onClick={() => void reload()}>Retry connection</button>
		</section>
	)
}
const validateImages = async function (copy: Copy) {
	const images = new Set<string>()
	for (const item of copy.confirmed.items) {
		if (item.kind === "task")
			for (const msg of item.messages) for (const image of msg.images ?? []) images.add(image)
		if (item.kind === "resource")
			for (const view of item.history)
				if (view.kind === "compare") for (const image of view.images) images.add(image)
	}
	for (const { request } of copy.pending) {
		if (!("action" in request)) continue
		const a = request.action
		if (a.op === "run") for (const image of a.images ?? []) images.add(image)
		if (a.op === "edit" && a.view.kind === "compare") for (const image of a.view.images) images.add(image)
	}
	for (const src of images) {
		const image = new Image()
		image.src = src
		await image.decode()
	}
}
export const Recovery = function ({ copy, reload, live }: Props & { live: Workspace }) {
	const [reviewed, setReviewed] = useState("")
	const [settings, setSettings] = useState(false)
	const [message, setMessage] = useState("")
	const [busy, setBusy] = useState(false)
	const [stage, setStage] = useState<Copy>()
	const [error, setError] = useState("")
	const shell = useShellStatus()
	const read = async function (file: File) {
		setStage(undefined)
		setReviewed(live.revision)
		setSettings(false)
		setMessage("")
		setBusy(true)
		try {
			const envelope = z
				.strictObject({ payload: z.string(), checksum: z.string() })
				.parse(JSON.parse(await file.text()))
			if ((await checksum(envelope.payload)) !== envelope.checksum) throw Error("Damaged file")
			const incoming = copySchema.parse(JSON.parse(envelope.payload))
			const ids = incoming.pending.map((e) => e.request.operation)
			if (
				new Set(ids).size !== ids.length ||
				incoming.pending.some(
					(e) =>
						e.request.workspaceId !== incoming.confirmed.workspaceId ||
						e.request.deviceId !== incoming.confirmed.deviceId,
				)
			)
				throw Error("Invalid operations")
			if (!incoming.confirmed.workspaceId || !incoming.confirmed.checkpoint || !incoming.confirmed.deviceId)
				throw Error("Missing identity")
			if (
				incoming.confirmed.workspaceId !== copy.confirmed.workspaceId &&
				(!live.desktop || !(live.canImport ?? !live.items.length))
			)
				throw Error("Different workspace")
			await validateImages(incoming)
			setStage(backup(incoming))
			setError("")
		} catch {
			setError("Invalid, incomplete or different workspace backup. No changes made.")
		} finally {
			setBusy(false)
		}
	}
	return (
		<section className="card stack">
			<h2>Offline copy</h2>
			{message && <p>{message}</p>}
			<p>
				{shell} {copy.confirmed.items.length} items saved here. Clearing browser data removes the only copy of
				unconfirmed edits unless backed up. Reconnect and pair again to rebuild confirmed data.
			</p>
			<button onClick={() => saveFile(copy).catch(() => setError("Recovery file could not be prepared."))}>
				Download private recovery file
			</button>
			<label>
				Review recovery file
				<input
					type="file"
					accept=".json"
					disabled={busy}
					onChange={(event) => {
						const file = event.target.files?.[0]
						event.currentTarget.value = ""
						if (file) void read(file)
					}}
				/>
			</label>
			{stage && (
				<>
					<p>
						{stage.confirmed.items.length} backed-up items. Desktop history stays intact. Restore pending
						edits separately to submit them on reconnect.
					</p>
					<details>
						<summary>Inspect saved data and history</summary>
						{stage.confirmed.items.map((i) => (
							<details key={i.id}>
								<summary>
									{i.title} · {itemType(i)}
								</summary>
								<button onClick={() => download("D3-item-" + i.id + ".json", JSON.stringify(i))}>
									Extract item with attachments
								</button>
								{i.kind === "task"
									? i.messages.map((m, n) => (
											<p key={n}>
												{m.text}
												{m.images?.map((image, j) => (
													<img key={j} style={{ maxWidth: "100%" }} src={image} />
												))}
											</p>
										))
									: "history" in i
										? i.history.map((v, n) => (
												<details key={n}>
													<summary>Version {n + 1}</summary>
													{"kind" in v && v.kind === "compare"
														? v.images.map((image, j) => (
																<img key={j} style={{ maxWidth: "100%" }} src={image} />
															))
														: JSON.stringify(v)}
												</details>
											))
										: i.source}
							</details>
						))}
					</details>
					{stage.pending.map((e) => (
						<details key={e.request.operation}>
							<summary>
								{date(e.time)} · {sourceOf(e.request)}
							</summary>
							{JSON.stringify(e.request)}
						</details>
					))}
					{live.desktop ? (
						<section className="stack">
							<b>Recover confirmed data as separate copies</b>
							<p>
								New copies have their own IDs and links to each other. Active shares, model permissions and
								deletion timers stay off. Only restore files you trust.
							</p>
							{stage.confirmed.workspaceId !== live.workspaceId && (
								<p>
									This is a different workspace. Only confirmed data can be imported into this empty desktop.
									Pending edits stay in the file.
								</p>
							)}
							<label>
								<input type="checkbox" checked={settings} onChange={(e) => setSettings(e.target.checked)} />{" "}
								Replace activity preferences, snooze presets and future retention settings with those from the
								file ({stage.confirmed.policy.archiveDays === undefined ? "manual archive" : stage.confirmed.policy.archiveDays + " days to archive"},{" "}
								{stage.confirmed.policy.deleteDays ?? "never"} to delete)
							</label>
							{reviewed !== live.revision && <p>Workspace changed. Select the file again to review.</p>}
							<button
								disabled={busy || reviewed !== live.revision || !!copy.pending.length}
								onClick={async () => {
									const { workspaceId, checkpoint, items, templates, policy, presets, detailed } = stage.confirmed
									setBusy(true)
									try {
										const request = restoreSchema.parse({
											workspaceId,
											checkpoint,
											items,
											templates,
											policy,
											presets,
											detailed,
											revision: reviewed,
											settings,
										})
										const result = z.object({ count: z.int() }).parse(await call("/restore-owner", request))
										setMessage("Recovered " + result.count + " items as separate copies.")
										setStage(undefined)
										setError("")
										await reload()
									} catch (err) {
										setError(String(err))
									} finally {
										setBusy(false)
									}
								}}
							>
								Recover confirmed copies
							</button>
						</section>
					) : (
						<p>Open this file in desktop Settings to recover confirmed items as separate copies.</p>
					)}
					{copy.pending.length > 0 && <p>Resolve current pending edits before recovery.</p>}
					<button
						disabled={
							busy ||
							!!copy.pending.length ||
							!stage.pending.length ||
							stage.confirmed.workspaceId !== live.workspaceId
						}
						onClick={async () => {
							try {
								setBusy(true)
								await recover(copy, stage)
								setStage(undefined)
								await reload()
							} catch (err) {
								setError(String(err))
							} finally {
								setBusy(false)
							}
						}}
					>
						Restore {stage.pending.length} pending edits
					</button>
					<button onClick={() => setStage(undefined)}>Cancel</button>
				</>
			)}
			{error && <p className="danger">{error}</p>}
		</section>
	)
}
