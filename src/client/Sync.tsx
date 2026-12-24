import { z } from "zod"
import { useState } from "react"
import { backup, copySchema, currentRow, recover, resolveEntry, sourceOf, type Copy } from "./offline"
import { download, date } from "./api"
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
				const row = currentRow(copy.confirmed, e)
				const decide = async function (mine: boolean) {
					try {
						await resolveEntry(copy, e, mine)
						setError("")
					} catch (err) {
						setError(String(err))
					}
					await reload()
				}
				return (
					<div key={r.operation} className="stack">
						<b>
							{copy.confirmed.items.find((i) => i.id === sourceOf(r))?.title ?? "Workspace"} · {e.error}
						</b>
						{e.original && <small>Original · {JSON.stringify(e.original.values)}</small>}
						{e.original && <small>Desktop · {row ? JSON.stringify(row.values) : "Unavailable"}</small>}
						<small>Proposed · {JSON.stringify("mutation" in r ? r.mutation : r.action)}</small>
						<div className="row">
							<button onClick={() => decide(false)}>
								{e.fields?.length ? "Keep latest for " + e.fields.join(", ") : "Discard change"}
							</button>
							{row && e.conflict && (
								<button disabled={offline} onClick={() => decide(true)}>
									Apply mine to v{row.version}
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
export const Recovery = function ({ copy, reload }: Props) {
	const [stage, setStage] = useState<Copy>()
	const [error, setError] = useState("")
	const shell = useShellStatus()
	const read = async function (file: File) {
		setStage(undefined)
		try {
			const envelope = z
				.strictObject({ payload: z.string(), checksum: z.string() })
				.parse(JSON.parse(await file.text()))
			if ((await checksum(envelope.payload)) !== envelope.checksum) throw Error("Damaged file")
			const incoming = copySchema.parse(JSON.parse(envelope.payload))
			const ids = incoming.pending.map((e) => e.request.operation)
			if (
				new Set(ids).size !== ids.length ||
				incoming.pending.some((e) => e.request.workspaceId !== copy.confirmed.workspaceId)
			)
				throw Error("Invalid operations")
			if (incoming.confirmed.workspaceId !== copy.confirmed.workspaceId) throw Error("Different workspace")
			setStage(backup(incoming))
			setError("")
		} catch {
			setError("Invalid, incomplete or different workspace backup. No changes made.")
		}
	}
	return (
		<section className="card stack">
			<h2>Offline copy</h2>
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
					onChange={(event) => {
						const file = event.target.files?.[0]
						if (file) void read(file)
					}}
				/>
			</label>
			{stage && (
				<>
					<p>
						{stage.confirmed.items.length} backed-up items. Desktop history stays intact. Only the listed
						pending edits will be submitted when connected.
					</p>
					<details>
						<summary>Inspect saved data and history</summary>
						{stage.confirmed.items.map((i) => (
							<details key={i.id}>
								<summary>
									{i.title} · {i.kind}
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
					{copy.pending.length > 0 && <p>Resolve current pending edits before recovery.</p>}
					<button
						disabled={!!copy.pending.length || !stage.pending.length}
						onClick={async () => {
							try {
								await recover(copy, stage)
								setStage(undefined)
								await reload()
							} catch (err) {
								setError(String(err))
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
