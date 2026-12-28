import { useEffect, useState } from "react"
import { type PeerAction, peerStatus, type PeerStatus, type WorkspaceSummary } from "../peer-protocol"
import { call } from "./api"

type Review = { peer: string; workspace: WorkspaceSummary; merge?: WorkspaceSummary }
const contents = function (summary: WorkspaceSummary) {
	return summary.resources + " items · " + summary.records + " records · " +
		summary.conversations + " conversations · " + summary.grants + " invitations"
}

export const Peers = function ({ reload }: { reload?: () => Promise<void> }) {
	const [status, setStatus] = useState<PeerStatus>()
	const [review, setReview] = useState<Review>()
	const [removing, setRemoving] = useState<WorkspaceSummary>()
	const [detach, setDetach] = useState(false)
	const [busy, setBusy] = useState(false)
	const [error, setError] = useState("")
	const [saved, setSaved] = useState<string[]>([])
	useEffect(() => {
		const controller = new AbortController()
		const { signal } = controller
		const update = async function () {
			try {
				const next = peerStatus.parse(await call("/peers", { op: "status" }, signal))
				if (!signal.aborted) setStatus(next)
			} catch {
				if (!signal.aborted) setError("Could not check desktop synchronization. Reconnect and refresh.")
			}
		}
		if (busy) return
		void update()
		const timer = setInterval(update, 5000)
		return () => {
			clearInterval(timer)
			controller.abort()
		}
	}, [busy])
	const send = async function (action: PeerAction) {
		if (busy) return
		setBusy(true)
		setError("")
		try {
			setStatus(peerStatus.parse(await call("/peers", action)))
			if (action.op === "recover") setSaved((prior) => [...prior, action.revision + "/" + action.choice])
			setReview(undefined)
			setRemoving(undefined)
			if (action.op !== "refresh") await reload?.()
		} catch (error) {
			setError(error instanceof Error ? error.message : "Could not apply this change. Reconnect and refresh.")
		} finally {
			setBusy(false)
		}
	}
	const local = status?.local ?? []
	const peers = status?.peers ?? []
	return (
		<section className="card stack">
			<div className="row">
				<h2>Desktop synchronization</h2>
				<button disabled={busy} onClick={() => send({ op: "refresh" })}>Refresh</button>
			</div>
			<p>
				Keep a complete copy on each desktop you choose. Changes travel directly between connected desktops.
				Signing out keeps your local copies.
			</p>
			{error && <p className="danger">{error}</p>}
			{status && !peers.length && <small>Pair another desktop or sign in to find your other computers.</small>}
			{peers.map((peer) => (
				<div key={peer.id} className="stack">
					<h3>{peer.name} · {peer.status}</h3>
					{peer.workspaces.map((other) => {
						const copy = local.find((w) => w.id === other.id)
						return (
							<div key={other.id} className="row">
								<strong>{other.name}</strong>
								<small>{contents(other)}</small>
								{copy ? <small>{copy.revision === other.revision ? "In sync" : "Changes pending"}</small> :
									<button disabled={busy} onClick={() => {
										setReview({ peer: peer.id, workspace: other })
										setRemoving(undefined)
									}}>Review and sync</button>}
							</div>
						)
					})}
				</div>
			))}
			{review && (
				<div className="card stack">
					<h3>Sync {review.workspace.name} to this desktop</h3>
					<small>{contents(review.workspace)}</small>
					<label>
						<input type="radio" checked={!review.merge}
							onChange={() => setReview({ ...review, merge: undefined })} />
						Keep existing workspaces separate
					</label>
					{local.filter((w) => !w.empty).map((w) => (
						<label key={w.id}>
							<input type="radio" checked={review.merge?.id === w.id}
								onChange={() => setReview({ ...review, merge: w })} />
							Merge a copy of {w.name} into {review.workspace.name} · {contents(w)}
						</label>
					))}
					{review.merge && (
						<p className="warning">
							This adds all contents and permissions from {review.merge.name}. Workspace invitations can
							grant access to the combined contents. The original stays separate for safety.
						</p>
					)}
					<div className="row">
						<button disabled={busy} onClick={() => send({
							op: "join", peer: review.peer, id: review.workspace.id, revision: review.workspace.revision,
							merge: review.merge && { id: review.merge.id, revision: review.merge.revision },
						})}>{review.merge ? "Confirm merge and sync" : "Sync separately"}</button>
						<button disabled={busy} onClick={() => setReview(undefined)}>Cancel</button>
					</div>
				</div>
			)}
			{local.map((workspace) => (
				<div className="stack" key={workspace.id}>
					{workspace.conflicts.map(({ key, choices, revision, recoverable }) => (
						<div key={key} className="card stack">
							<h3>Review conflicting changes in {workspace.name}</h3>
							<p>Choose which version to keep on all desktops. Other changes continue to sync.</p>
							{!!recoverable.length && <>
								<p>The app, its layouts and entries stay together. Save any other version you want before choosing.</p>
								<small className="danger">Workspace guests can see saved copies. Copies have no outside connections.</small>
							</>}
							{choices.map((choice, index) => (
								<div key={index} className="stack">
									<small style={{ overflowWrap: "anywhere" }}>{choice}</small>
									{saved.includes(revision + "/" + index) ? <small>Saved as a separate app</small> :
										recoverable.includes(index) && (
											<button disabled={busy} onClick={() => send({
												op: "recover", id: workspace.id, key, revision, choice: index,
											})}>Save as a separate app</button>
										)}
									<button disabled={busy} onClick={() => send({
										op: "resolve", id: workspace.id, key, revision, choice: index,
									})}>{index === 0 ? "Keep current version" : "Use this version"}</button>
								</div>
							))}
						</div>
					))}
					{peers.some((peer) => peer.workspaces.some((w) => w.id === workspace.id)) && (
						<button disabled={busy} onClick={() => {
							setRemoving(workspace)
							setReview(undefined)
							setDetach(false)
						}}>Stop syncing {workspace.name} here…</button>
					)}
				</div>
			))}
			{removing && (
				<div className="card stack">
					<h3>Stop syncing {removing.name} on this desktop?</h3>
					<p>Remove the local copy only after another desktop confirms all changes.</p>
					<label>
						<input type="checkbox" checked={detach} onChange={(e) => setDetach(e.target.checked)} />
						Keep a detached copy with its own identity and no outgoing invitations
					</label>
					<div className="row">
						<button className="danger" disabled={busy} onClick={() =>
							send({ op: "remove", id: removing.id, revision: removing.revision, detach })
						}>{detach ? "Detach this copy" : "Remove local copy"}</button>
						<button disabled={busy} onClick={() => setRemoving(undefined)}>Cancel</button>
					</div>
				</div>
			)}
		</section>
	)
}
