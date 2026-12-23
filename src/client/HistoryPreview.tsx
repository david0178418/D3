import type { History } from "../conversation"

export const HistoryPreview = function ({
	history,
	label = "Previous messages",
}: {
	history?: History
	label?: string
}) {
	if (!history || !history.messages.length) return null
	const { messages, omitted } = history
	return (
		<details>
			<summary>
				{label} · {messages.length} included{omitted > 0 && ` · ${omitted} earlier omitted`}
			</summary>
			<div className="stack message-preview">
				{messages.map((m, index) => (
					<p key={index}>
						<b>{m.role === "assistant" ? "D3" : m.role === "you" ? "You" : "Guest"}</b>
						{"\n"}
						{m.text}
					</p>
				))}
			</div>
		</details>
	)
}
