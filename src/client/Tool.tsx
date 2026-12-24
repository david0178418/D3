import { useLayoutEffect, useRef, useState } from "react"
import type { Mutation } from "../applications"
import type { Choice, View } from "../shared"
import { ready, replySchema, type Input } from "./frame.protocol"

type Props = {
	view: View
	version?: number
	choice?: Choice
	busy?: boolean
	index?: { id: string; version: number }[]
	mutate?: (mutation: Mutation) => void
	onEdit?: (view: View) => void
	onChoose?: (choice: Choice) => void
}

// Parent polling may replace the object even if the contents are unchanged.
const unchanged = function (a: View, b: View) {
	if (a === b) return true
	if (a.kind === "compare" && b.kind === "compare") {
		return a.images[0] === b.images[0] && a.images[1] === b.images[1]
	}
	return JSON.stringify(a) === JSON.stringify(b)
}

export const Tool = function ({
	view,
	version,
	index,
	mutate,
	choice,
	onEdit,
	onChoose,
	busy = false,
}: Props) {
	const frame = useRef<HTMLIFrameElement>(null)
	// An iframe sandbox on the initial request bypasses the service worker.
	// Its cache-only route requires CSP sandbox allow-scripts from the start.
	// Reinstate the attribute before sending data to cover later navigations.
	const [cached] = useState(() => !!navigator.serviceWorker?.controller)
	const [height, setHeight] = useState(180)
	const [port, setPort] = useState<MessagePort>()
	const sent = useRef<{ port: MessagePort; input: Input; version?: number }>(undefined)

	// Only the expected opaque-origin frame can establish this private channel.
	useLayoutEffect(() => {
		const connect = function (event: MessageEvent<unknown>) {
			const channel = event.ports[0]
			if (
				!channel ||
				event.source !== frame.current?.contentWindow ||
				event.origin !== "null" ||
				event.data !== ready
			)
				return
			frame.current?.setAttribute("sandbox", "allow-scripts")
			setPort(channel)
		}
		window.addEventListener("message", connect)
		return () => window.removeEventListener("message", connect)
	}, [])

	useLayoutEffect(() => () => port?.close(), [port])
	useLayoutEffect(() => {
		if (!port) return
		const prev = sent.current
		const editable = !!(mutate || onEdit) && view.kind === "list"
		const decidable = !!onChoose && view.kind === "compare" && !choice
		if (
			!prev ||
			prev.port !== port ||
			version !== prev.version ||
			prev.input.busy !== busy ||
			prev.input.editable !== editable ||
			prev.input.decidable !== decidable ||
			prev.input.choice?.index !== choice?.index ||
			prev.input.choice?.note !== choice?.note ||
			JSON.stringify(prev.input.rowIds) !== JSON.stringify(index?.map((r) => r.id)) ||
			!unchanged(prev.input.view, view)
		) {
			const input = {
				view,
				rowIds: index?.map((r) => r.id),
				choice,
				editable,
				decidable,
				busy,
				revision: (prev?.input.revision ?? 0) + 1,
			}
			sent.current = { port, input, version }
			port.postMessage(input)
		}
		port.onmessage = function (event: MessageEvent<unknown>) {
			const reply = replySchema.safeParse(event.data)
			if (!reply.success) return
			const action = reply.data
			if (action.type === "height") {
				setHeight(Math.min(1400, action.height))
				return
			}
			if (busy || action.revision !== sent.current?.input.revision) return
			if (action.type === "choose" && decidable) onChoose?.(action.choice)
			if (
				(action.type === "item" || action.type === "remove") &&
				editable &&
				view.kind === "list" &&
				mutate &&
				index
			) {
				const row = index[action.index]
				const old = view.rows[action.index]
				if (action.type === "remove") {
					if (row && old) mutate({ op: "remove", name: "self", ...row })
				} else if (old && row) {
					const values = {
						...(old.label !== action.row.label ? { label: action.row.label } : {}),
						...(old.group !== action.row.group ? { group: action.row.group } : {}),
						...(old.done !== action.row.done ? { done: action.row.done } : {}),
					}
					if (Object.keys(values).length) mutate({ op: "update", name: "self", ...row, values })
				} else if (action.index === view.rows.length)
					mutate({ op: "insert", name: "self", values: action.row })
				return
			}
			if (action.type === "item" && editable && view.kind === "list" && action.index <= view.rows.length) {
				const rows = view.rows.slice()
				rows[action.index] = action.row
				onEdit?.({ kind: "list", rows })
			}
		}
	}, [port, view, version, choice, busy, onEdit, onChoose, index, mutate])

	return (
		<iframe
			title="Interactive reply"
			ref={frame}
			sandbox={cached ? undefined : "allow-scripts"}
			src={cached ? "/offline-frame.html" : "/frame.html"}
			style={{ display: "block", border: 0, width: "100%", height }}
		/>
	)
}
