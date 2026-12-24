import { useLayoutEffect, useRef, useState } from "react"
import { z } from "zod"
import { mutationSchema, type AppInput, type Mutation, type Program } from "../applications"
import type { ToApplication } from "./app.frame"

type Props = {
	program: Program
	inputs: AppInput[]
	mutate: (mutation: Mutation) => Promise<void>
	onClosed?: (closed: boolean) => void
}

const maxActiveWrites = 8
const eventSchema = z.discriminatedUnion("type", [
	z.strictObject({ type: z.literal("height"), height: z.int().nonnegative() }),
	z.strictObject({ type: z.literal("started") }),
	z.strictObject({ type: z.literal("failure"), error: z.string().min(1).max(500) }),
	z.strictObject({ type: z.literal("write"), request: z.int().positive(), mutation: z.unknown() }),
])

const send = function (port: MessagePort, data: ToApplication) {
	port.postMessage(data)
}

const Running = function (props: Props & { stop: (reason: string) => void }) {
	const frame = useRef<HTMLIFrameElement>(null)
	// An iframe sandbox on the initial request bypasses the service worker.
	// Its cache-only route requires CSP sandbox allow-scripts from the start.
	// Reinstate the attribute before sending data to cover later navigations.
	const [cached] = useState(() => !!navigator.serviceWorker?.controller)
	const loaded = useRef(false)
	const stopped = useRef(false)
	const latest = useRef(props)
	const channel = useRef<MessagePort>(undefined)
	const [height, setHeight] = useState(180)
	const [ready, setReady] = useState(false)
	const stop = function (reason: string) {
		if (stopped.current) return
		stopped.current = true
		channel.current?.close()
		channel.current = undefined
		latest.current.stop(reason)
	}

	// Keep event handlers current without re-running the application when
	// workspace polling replaces the props or an unrelated item changes.
	useLayoutEffect(() => {
		const previous = latest.current
		latest.current = props
		if (!channel.current || previous.inputs === props.inputs) return
		if (JSON.stringify(previous.inputs) !== JSON.stringify(props.inputs))
			send(channel.current, { type: "inputs", inputs: props.inputs })
	})

	useLayoutEffect(() => {
		let activeWrites = 0
		const timeout = window.setTimeout(() => stop("Application did not start."), 15000)
		const connect = function (event: MessageEvent<unknown>) {
			if (stopped.current || channel.current) return
			if (event.source !== frame.current?.contentWindow || event.origin !== "null") return
			if (event.data === "d3-app-unavailable") {
				stop(
					"Network isolation unavailable. Use D3 desktop or current Chromium and preserve the Connection-Allowlist header.",
				)
				return
			}
			const port = event.ports[0]
			if (event.data !== "d3-app-ready" || event.ports.length !== 1 || !port) return
			window.removeEventListener("message", connect)
			frame.current?.setAttribute("sandbox", "allow-scripts")
			channel.current = port
			port.onmessage = async function (event: MessageEvent<unknown>) {
				if (channel.current !== port) return
				const message = eventSchema.safeParse(event.data)
				if (!message.success) return
				const data = message.data
				if (data.type === "started") {
					clearTimeout(timeout)
					setReady(true)
					return
				}
				if (data.type === "failure") return stop(data.error)
				if (data.type === "height") return setHeight(Math.max(100, Math.min(1400, data.height)))

				const { request } = data
				if (activeWrites >= maxActiveWrites) {
					send(port, {
						type: "reply",
						request,
						error: "Too many pending changes. Wait for them to finish and retry.",
					})
					return
				}
				activeWrites++
				try {
					const parsed = mutationSchema.safeParse(data.mutation)
					if (!parsed.success)
						throw Error("Invalid change. Check the resource name, record ID, version and fields.")
					const input = latest.current.inputs.find((i) => i.name === parsed.data.name)
					if (!input?.writable || input.error)
						throw Error("Access denied. Check the resource's edit permission.")
					await latest.current.mutate(parsed.data)
					if (channel.current === port) send(port, { type: "reply", request })
				} catch (e) {
					const error = e instanceof Error ? e.message : "The change could not be saved."
					if (channel.current === port) send(port, { type: "reply", request, error })
				} finally {
					activeWrites--
				}
			}
			const { program, inputs } = latest.current
			send(port, { type: "start", program, inputs })
		}
		window.addEventListener("message", connect)
		return () => {
			window.removeEventListener("message", connect)
			clearTimeout(timeout)
			channel.current?.close()
			channel.current = undefined
		}
	}, [])

	return (
		<>
			<iframe
				ref={frame}
				title="Generated application"
				sandbox={cached ? undefined : "allow-scripts"}
				referrerPolicy="no-referrer"
				src={cached ? "/offline-isolated.html" : "/isolated.html"}
				style={{ display: "block", border: 0, width: "100%", height }}
				onLoad={() => {
					if (loaded.current) stop("The application tried to navigate away.")
					loaded.current = true
				}}
			/>
			<div className="row controls">
				{!ready && <small>Opening isolated view…</small>}
				<button onClick={() => stop("")}>Close application</button>
			</div>
		</>
	)
}

export const Isolated = function (props: Props) {
	const [closed, setClosed] = useState<string>()
	const close = function (reason?: string) {
		setClosed(reason)
		props.onClosed?.(reason !== undefined)
	}
	if (closed === undefined) return <Running {...props} stop={close} />
	return (
		<div className="stack">
			{closed && <p className="danger">Application stopped · {closed}</p>}
			<div className="row controls">
				<button onClick={() => close()}>Reopen application</button>
			</div>
		</div>
	)
}
