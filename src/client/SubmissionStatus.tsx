import { useContext, useEffect } from "react"
import type { Workspace } from "../shared"
import { checkSubmission, dismissSubmission, OfflineContext, readStatus, useSubmission } from "./connection"

type Props = { w: Workspace; open: (id: string) => void }
export const SubmissionStatus = function ({ w, open }: Props) {
	const pending = useSubmission()
	const offline = useContext(OfflineContext)
	const status = pending?.status
	useEffect(() => {
		checkSubmission(w)
		const changed = function (event: StorageEvent) {
			if (event.key?.startsWith("d3-submission/")) checkSubmission(w)
		}
		window.addEventListener("storage", changed)
		return () => window.removeEventListener("storage", changed)
	}, [w])
	useEffect(() => {
		if (!pending || offline || (status && status.status !== "working")) return
		let stopped = false
		const retry = async function () {
			await readStatus(w, pending).catch(() => {})
			if (!stopped) timer = window.setTimeout(retry, 2000)
		}
		let timer = window.setTimeout(retry, status ? 1000 : 100)
		return () => {
			stopped = true
			clearTimeout(timer)
		}
	}, [pending, offline, status, w])
	if (!pending) return null
	const task = w.items.find((item) => item.id === status?.task)
	return (
		<section className="card stack">
			<b>Previous model request</b>
			<p>
				{status ? "Desktop status · " + status.status : "Waiting to check the desktop."} D3 won’t resend this
				request.
			</p>
			{task && <button onClick={() => open(task.id)}>Open {task.title}</button>}
			{status && status.status !== "working" && (
				<button onClick={() => dismissSubmission(w)}>I’ve checked</button>
			)}
		</section>
	)
}
