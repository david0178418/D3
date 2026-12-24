import { useState } from "react"
import { viewSchema, type View } from "../shared"
import type { Panel } from "./api"
import { Modal } from "./Compose"

type Props = Pick<Panel, "send"> & {
	id: string
	view: Extract<View, { kind: "chart" | "document" }>
	version: number
	busy: boolean
	close: () => void
}

export const ContentEditor = function ({ id, view, version, busy, send, close }: Props) {
	const [base] = useState(version)
	const [text, setText] = useState(view.kind === "document" ? view.text : "")
	const [bars, setBars] = useState(() =>
		view.kind === "chart" ? view.bars.map(({ label, value }) => ({ label, value: String(value) })) : [],
	)
	const next = viewSchema.safeParse(
		view.kind === "document"
			? { kind: "document", text }
			: {
					kind: "chart",
					bars: bars.map(({ label, value }) => ({ label, value: value ? Number(value) : NaN })),
				},
	)
	const stale = version !== base
	return (
		<Modal title={"Edit " + view.kind + " · v" + base} close={close}>
			{view.kind === "document" ? (
				<textarea rows={12} maxLength={100000} value={text} onChange={(e) => setText(e.target.value)} />
			) : (
				<>
					{bars.map((bar, i) => (
						<div key={i} className="row controls">
							<input
								className="grow"
								placeholder="Label"
								maxLength={200}
								value={bar.label}
								onChange={(e) => setBars(bars.with(i, { ...bar, label: e.target.value }))}
							/>
							<input
								className="small"
								type="number"
								step="any"
								placeholder="Value"
								value={bar.value}
								onChange={(e) => setBars(bars.with(i, { ...bar, value: e.target.value }))}
							/>
							<button onClick={() => setBars(bars.toSpliced(i, 1))}>Remove</button>
						</div>
					))}
					<button disabled={bars.length >= 500} onClick={() => setBars([...bars, { label: "", value: "" }])}>
						Add bar
					</button>
					{!next.success && <small>Enter a label and number for each bar.</small>}
				</>
			)}
			{stale && (
				<p className="danger">This resource changed. Copy your edits and reopen the latest version.</p>
			)}
			<button
				className="primary"
				disabled={busy || stale || !next.success}
				onClick={async () => {
					if (next.success && (await send({ op: "edit", id, version: base, view: next.data }))) close()
				}}
			>
				Save as version {base + 1}
			</button>
		</Modal>
	)
}
