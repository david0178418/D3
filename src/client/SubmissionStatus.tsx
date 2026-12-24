import { clearSubmission, useSubmission } from "./connection"

export const SubmissionStatus = function () {
	const pending = useSubmission()
	if (!pending) return null
	return (
		<section className="card stack">
			<b>Submission unconfirmed</b>
			<p>
				{pending.status ??
					"Waiting to check desktop history. Your request won’t be sent again automatically."}
			</p>
			{pending.status && <button onClick={clearSubmission}>I’ve checked</button>}
		</section>
	)
}
