import { DesktopSettings } from "./DesktopSettings"
import { shareTitles } from "./Sharing"
import { GuestInvitations } from "./GuestInvitations"
import { ManagedSettings } from "./Managed"
import { WorkspaceSettings, LocalLinks, InstallHelp } from "./Companion"
import { Peers } from "./Peers"
import { prepare, discard, usePreparedPolicy } from "./PreparedActions"
import { isLocal } from "./offline"
import { useShellStatus } from "./connection"
import { Providers } from "./Providers"
import { RemoteHosts } from "./RemoteAI"
import { useState, type ReactNode } from "react"
import { Check, Download, Smartphone } from "lucide-react"
import { policySchema, subjects, type Result } from "../shared"
import { refresh } from "../lifecycle"
import { call, date, download, type Panel } from "./api"

export const Settings = function ({
	w,
	send,
	reload,
	children,
}: Panel & { children?: ReactNode; reload: () => Promise<void> }) {
	const shell = useShellStatus()
	const [minutes, setMinutes] = useState("90")
	const [invite, setInvite] = useState<Result>()
	const draft = usePreparedPolicy(w)
	const initial = draft?.policy ?? w.policy
	const [timed, setTimed] = useState(initial.archiveDays !== undefined)
	const [archive, setArchive] = useState(String(initial.archiveDays ?? 30))
	const [expire, setExpire] = useState(!!initial.deleteDays)
	const [days, setDays] = useState(String(initial.deleteDays ?? 90))
	const [existing, setExisting] = useState(draft?.existing ?? false)
	const [preview, setPreview] = useState("")
	const [saved, setSaved] = useState("")
	// A discarded reminder must also clear its preview in an open Settings tab.
	const source = JSON.stringify(draft ?? w.policy)
	const [loaded, setLoaded] = useState(source)
	if (source !== loaded) {
		setLoaded(source)
		setTimed(initial.archiveDays !== undefined)
		setArchive(String(initial.archiveDays ?? 30))
		setExpire(!!initial.deleteDays)
		setDays(String(initial.deleteDays ?? 90))
		setExisting(draft?.existing ?? false)
		setPreview("")
		setSaved(draft ? "Saved for review. The policy has not changed." : "")
	}
	const policy = policySchema.safeParse({
		archiveDays: timed ? (archive ? Number(archive) : NaN) : undefined,
		deleteDays: expire ? Number(days) : undefined,
	})
	const scope = (isLocal(w) ? "offline/" : "connected/") + w.revision + JSON.stringify(policy.data) + existing
	const valid = preview === scope
	const now = Date.now()
	const library = w.index ?? w.items
	const entries = w.index?.flatMap(row => row.retention ? [{
		id: row.id, life: row.life, permanent: row.kind !== "task", ...row.retention,
	}] : [])
	const incomplete = entries && entries.length !== library.length
	const schedule = refresh(entries ?? subjects(w, now), now, valid && existing ? policy.data : undefined)
	return (
		<div className="stack">
			<h1>Settings</h1>
			{(!w.features || w.features.includes("workspaces")) && <WorkspaceSettings w={w} reload={reload} />}
			{w.desktop ? <ManagedSettings companionOrigin={w.companionOrigin} /> : <InstallHelp settings />}
			<GuestInvitations w={w} />
			{w.desktop && (!w.features || w.features.includes("replication")) && <><LocalLinks /><Peers reload={reload} /></>}
			{!children && <small>{shell}</small>}
			{!w.desktop && (
				<section className="card stack">
					<h2>Paired owner</h2>
					<p>
						To invite or revoke a device, open Settings → Owner devices on your desktop. Only the desktop can
						stop the host.
					</p>
					<p>
						Sign in or change models and effort under Providers on your desktop. Return here to see updated
						connections and choose a model in your draft.
					</p>
					<button onClick={reload}>Refresh connections</button>
				</section>
			)}
			<Providers w={w} reload={reload} />
			<RemoteHosts w={w} />
			{w.background && (
				<section className="card stack">
					<DesktopSettings />
					<button
						className="danger"
						onClick={async () => {
							if (confirm("Quit D3? This disconnects all devices and interrupts running requests."))
								await call("/shutdown", {})
						}}
					>
						Quit D3
					</button>
				</section>
			)}
			<section className="card stack">
				<h2>Personal controls</h2>
				<label>
					<input
						type="checkbox"
						checked={w.detailed}
						onChange={(e) => send({ op: "options", detailed: e.target.checked })}
					/>{" "}
					Always show detailed activity for my conversations
				</label>
				<h3>Snooze presets</h3>
				<p className="muted">Adds shortcuts to the return menu. Snoozing never starts a model run.</p>
				<div className="row">
					{w.presets.map((n) => (
						<button
							key={n}
							onClick={() => send({ op: "options", presets: w.presets.filter((m) => m !== n) })}
						>
							{n} min ×
						</button>
					))}
				</div>
				<div className="row">
					<input
						className="small"
						type="number"
						min="1"
						value={minutes}
						onChange={(e) => setMinutes(e.target.value)}
					/>{" "}
					minutes
					<button
						disabled={w.presets.length >= 8}
						onClick={() => send({ op: "options", presets: [...w.presets, Number(minutes)] })}
					>
						Add preset
					</button>
					<button onClick={() => send({ op: "options", presets: [] })}>Clear presets</button>
				</div>
			</section>
			<section className="card stack">
				<h2>Archive & deletion</h2>
				{isLocal(w) && (
					<p>Offline schedules are estimates. Reconnect to review active shares and confirm changes.</p>
				)}
				<p>
					Settled conversations stay in history indefinitely by default. Reply to resume one.
					Archiving or deleting a conversation always leaves its apps in place.
				</p>
				<label>
					<input type="checkbox" checked={timed} onChange={(e) => setTimed(e.target.checked)} /> Automatically archive settled conversations
				</label>
				{timed && <label>
					Days before archiving{" "}
					<input
						type="number"
						min="0"
						className="small"
						value={archive}
						onChange={(e) => setArchive(e.target.value)}
					/>
				</label>}
				<label>
					<input type="checkbox" checked={expire} onChange={(e) => setExpire(e.target.checked)} /> Permanently
					delete eligible conversations after archiving
				</label>
				{expire && (
					<label>
						Days to keep in archive{" "}
						<input
							type="number"
							min="1"
							className="small"
							value={days}
							onChange={(e) => setDays(e.target.value)}
						/>
					</label>
				)}
				<label>
					<input type="checkbox" checked={existing} onChange={(e) => setExisting(e.target.checked)} /> Replace
					timers on previously settled work too
				</label>
				{!existing && (
					<p className="muted">
						Existing schedules continue unchanged. Select the box above to cancel old deletion timers when
						disabling deletion.
					</p>
				)}
				{policy.success ? (
					<p>
						{policy.data.archiveDays === undefined
							? "Archive manually. " + (expire ? "Delete eligible conversations " + days + " days after archiving." : "Keep indefinitely.")
							: <>If settled now, archive {date(now + policy.data.archiveDays * 86400000)}.{" "}
								{expire
									? "Delete if eligible " + date(now + (policy.data.archiveDays + Number(days)) * 86400000) + "."
									: "Keep indefinitely."}</>}
					</p>
				) : (
					<p className="danger">Use whole days. Deletion requires at least one day.</p>
				)}
				<h3>{valid && existing ? "Proposed schedules" : "Current schedules"}</h3>
				{!library.some((i) => i.life.settledAt) && <p className="muted">No settled work.</p>}
				{incomplete && <p>Update the desktop to preview changes to existing schedules.</p>}
				{library
					.filter((i) => i.life.settledAt)
					.map((i) => {
						const review = schedule[i.id]
						return (
							review && (
								<div key={i.id}>
									<b>{i.title}</b>
									<p>
										Archive {date(review.life.archiveAt)} · Delete {date(review.life.deleteAt)}
									</p>
									<small>{review.reasons.join(" · ")}</small>
								</div>
							)
						)
					})}
				<div className="row">
					<button
						onClick={() => {
							setTimed(false)
							setExpire(false)
							setExisting(true)
							setPreview("")
						}}
					>
						Restore defaults
					</button>
					{policy.success && !(existing && incomplete) &&
						(valid ? (
							<button
								className={expire ? "danger" : "primary"}
								onClick={async () => {
									const reminder = { kind: "policy", policy: policy.data, existing } as const
									if (isLocal(w)) {
										setSaved(
											prepare(w, reminder)
												? "Saved for review. The policy has not changed."
												: "Could not save. Check browser storage.",
										)
										setPreview("")
										return
									}
									if (await send({ op: "policy", policy: policy.data, existing, revision: w.revision })) {
										discard(w, reminder)
										setSaved("Policy saved.")
										setPreview("")
									}
								}}
							>
								{isLocal(w)
									? "Save policy for review"
									: existing
										? "Apply to all settled work"
										: "Apply to future settlements"}
							</button>
						) : (
							<button
								className="primary"
								onClick={() => {
									setPreview(scope)
									setSaved("")
								}}
							>
								Preview policy
							</button>
						))}
					{saved}
				</div>
			</section>
			<section className="card stack">
				<h2>Agent & permissions</h2>
				<p>{w.sandbox}</p>
				<h3>Remembered requests</h3>
				<p className="muted">
					Older clients can use saved Ollama approvals. Sending a message here doesn’t require a saved approval.
				</p>
				{w.items.map(
					(i) =>
						i.kind === "task" &&
						i.grant && (
							<div key={i.id} className="row">
								<div className="grow">
									{i.title} · {i.grant}
									<small style={{ display: "block" }}>
										{i.grantIncludesHistory
											? "Includes recent messages"
											: "Excludes conversation history"}
									</small>
								</div>
								<button onClick={() => send({ op: "forget", id: i.id })}>Revoke</button>
							</div>
						),
				)}
				<h3>Reusable links</h3>
				{!w.shares.length && <p className="muted">No active links.</p>}
				{w.shares.some((s) => s.mode === "resource") && (
					<small>
						Changing Edit to View blocks pending edits. Revoking access removes the shared copy, personal views
						and pending edits when the recipient’s D3 connects. Outside copies and data sent to providers
						cannot be recalled.
					</small>
				)}
				{w.shares.map((s) => (
					<div key={s.id} className="row">
						<div className="grow">
							{w.items.find((i) => i.id === s.item)?.title} · {s.recipient ?? shareTitles[s.mode]}
							{s.mode === "resource" && (s.access === "edit" ? " · Edit" : " · View")}
							<small style={{ display: "block" }}>
								{s.id.slice(-6)} until {date(s.expires)}
							</small>
						</div>
						{s.mode === "resource" && s.access === "edit" && (
							<button onClick={() => send({ op: "downgrade", id: s.id })}>Change to View</button>
						)}
						<button onClick={() => send({ op: "revoke", id: s.id })}>Revoke</button>
					</div>
				))}
			</section>
			{w.desktop && (
				<section className="card stack">
					<h2>Owner devices</h2>
					<p>
						Pair only your own device. Approval grants full access to work, permissions, deletion and agent
						requests. Compare the number shown on both devices before approving.
					</p>
					<p className="muted">
						Keep D3 running and the computer awake.{" "}
						{w.base === location.origin
							? "This address only works on this computer. Configure private HTTPS to use a phone."
							: w.base}
					</p>
					<button
						disabled={w.base === location.origin}
						onClick={async () => setInvite(await send({ op: "invite" }))}
					>
						<Smartphone /> Create 5-minute invitation
					</button>
					{invite?.link && (
						<div>
							<p>Open privately on your phone</p>
							<input readOnly onFocus={(e) => e.target.select()} value={invite.link} />
						</div>
					)}
					{w.devices.map((d) => (
						<div key={d.id} className="row">
							{d.name} · {d.state} {d.code}
							{d.state === "requested" && (
								<button className="primary" onClick={() => send({ op: "device", id: d.id, approve: true })}>
									<Check /> Approve device
								</button>
							)}
							<button onClick={() => send({ op: "device", id: d.id, approve: false })}>Revoke</button>
						</div>
					))}
				</section>
			)}
			{children}
			<section className="card stack">
				<h2>Workspace data</h2>
				<p>
					Export includes all messages, side chats, activity, saved versions, templates, images and settings. Keep the
					file private.
				</p>
				<div className="row">
					<button
						onClick={() =>
							download(
								"D3-export.json",
								JSON.stringify(
									{ items: w.items, templates: w.templates, appPreferences: w.appPreferences, policy: w.policy, presets: w.presets, detailed: w.detailed },
									null,
									2,
								),
							)
						}
					>
						<Download /> {w.index ? "Export saved items" : "Export data"}
					</button>
					{w.desktop && !w.background && (
						<button
							className="danger"
							onClick={async () => {
								if (confirm("Stop D3 for all devices? Running requests will be interrupted.")) {
									await call("/shutdown", {})
									location.reload()
								}
							}}
						>
							Stop desktop host
						</button>
					)}
				</div>
				<a href="/notices.txt" target="_blank">
					Third-party notices
				</a>
			</section>
		</div>
	)
}
