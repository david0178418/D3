import { createPortal } from "react-dom"
import { useState } from "react"
import { Modal } from "./Compose"

type Props = {
	presets: number[]
	close: () => void
	confirm: (until: number) => void
}

export const Snooze = function ({ presets, close, confirm }: Props) {
	const [until, setUntil] = useState("")
	return createPortal(
		<Modal title="When should this return?" close={close}>
			<div className="row">
				{[60, 1440, 10080, ...presets].map((minutes, i) => (
					<button key={i} onClick={() => confirm(Date.now() + minutes * 60000)}>
						{["In an hour", "Tomorrow", "In a week"][i] ?? minutes + " min"}
					</button>
				))}
			</div>
			<input type="datetime-local" value={until} onChange={(e) => setUntil(e.target.value)} />
			<button
				className="primary"
				disabled={!(Date.parse(until) > Date.now())}
				onClick={() => confirm(Date.parse(until))}
			>
				Snooze
			</button>
			<small>Add your own return times in Settings.</small>
		</Modal>,
		document.body,
	)
}
