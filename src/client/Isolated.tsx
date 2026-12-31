import { createContext, useContext, useLayoutEffect, useRef, useState, type ReactNode } from "react"
import { z } from "zod"
import { mutationSchema, type AppInput, type Mutation, type Program } from "../applications"
import { viewRefSchema } from "../resource-protocol"
import type { ViewRef } from "../resource-views"
import type { ToApplication } from "./app.frame"

export type EmbedOptions = {
	picker?: (choose: (ref: ViewRef | null) => void) => ReactNode
	embedded?: boolean
	renderEmbed?: (target: ViewRef | string, legacy?: boolean) => ReactNode
	legacy?: string[]
}

type Props = {
	program: Program
	inputs: AppInput[]
	mutate: (mutation: Mutation) => Promise<void>
	onClosed?: (closed: boolean) => void
} & EmbedOptions

const reference = z.union([viewRefSchema, z.string().regex(/^source[1-9][0-9]?$/)])
const box = z.strictObject({
	id: z.int().positive(),
	target: z.unknown(),
	x: z.number(),
	y: z.number(),
	width: z.number().nonnegative(),
	height: z.number().nonnegative(),
	clip: z.array(z.number().nonnegative()).length(4),
})
type Box = z.infer<typeof box>

// Bound fan-out over the entire tree, including independent repeated uses of
// the same view. A removed slot makes room for the next waiting one.
type Slots = Set<(allowed: boolean) => void>
const ParentSlots = createContext<Slots | undefined>(undefined)
const maxSlots = 64
const Child = function ({
	target,
	renderEmbed,
	legacy,
}: Pick<Props, "renderEmbed"> & {
	target: unknown
	legacy?: boolean
}) {
	const slots = useContext(ParentSlots)
	const [allowed, allow] = useState<boolean>()
	useLayoutEffect(() => {
		if (!slots) return
		slots.add(allow)
		allow(slots.size <= maxSlots)
		return () => {
			slots.delete(allow)
			Array.from(slots)[maxSlots - 1]?.(true)
		}
	}, [slots])
	if (allowed === undefined) return null
	if (!allowed) return <small>Too many open views.</small>
	const ref = reference.safeParse(target)
	if (!ref.success || !renderEmbed) return <p className="danger">This item is unavailable</p>
	return renderEmbed(ref.data, legacy)
}

const maxActiveWrites = 8
const eventSchema = z.discriminatedUnion("type", [
	z.strictObject({ type: z.literal("height"), height: z.int().nonnegative() }),
	z.strictObject({ type: z.literal("started"), composing: z.boolean() }),
	z.strictObject({ type: z.literal("layout"), boxes: z.array(box).max(32) }),
	z.strictObject({ type: z.literal("pick") }),
	z.strictObject({ type: z.literal("drag"), active: z.boolean() }),
	z.strictObject({ type: z.literal("failure"), error: z.string().min(1).max(500) }),
	z.strictObject({ type: z.literal("write"), request: z.int().positive(), mutation: z.unknown() }),
])

const send = function (port: MessagePort, data: ToApplication) {
	port.postMessage(data)
}

const Running = function (props: Props & { stop: (reason: string) => void }) {
	const frame = useRef<HTMLIFrameElement>(null)
	const parentSlots = useContext(ParentSlots)
	const [slots] = useState<Slots>(() => parentSlots ?? new Set())
	const [boxes, setBoxes] = useState<Box[]>([])
	const [composing, setComposing] = useState(false)
	const [dragging, setDragging] = useState(false)
	const [picking, setPicking] = useState(false)
	const choose = function (ref: ViewRef | null) {
		setPicking(false)
		if (channel.current) send(channel.current, { type: "selection", ref })
	}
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
		const release = function () {
			setDragging(false)
		}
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
					setComposing(data.composing)
					setReady(true)
					return
				}
				if (data.type === "layout") {
					setComposing(true)
					setBoxes(data.boxes)
					return
				}
				if (data.type === "drag") return setDragging(data.active)
				if (data.type === "pick") {
					if (navigator.userActivation.isActive) setPicking(true)
					if (!latest.current.picker || !navigator.userActivation.isActive)
						send(port, { type: "selection", ref: null })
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
						throw Error("Invalid change. Check the input name, record ID, version and fields.")
					const input = latest.current.inputs.find((i) => i.name === parsed.data.name)
					if (!input?.writable || input.error)
						throw Error("Access denied. Check permission to edit this item.")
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
		for (const event of ["pointerup", "pointercancel", "blur"]) window.addEventListener(event, release)
		return () => {
			window.removeEventListener("message", connect)
			for (const event of ["pointerup", "pointercancel", "blur"]) window.removeEventListener(event, release)
			clearTimeout(timeout)
			channel.current?.close()
			channel.current = undefined
		}
	}, [])

	return (
		<ParentSlots.Provider value={slots}>
			<div className="isolated-bounds" style={{ height: props.embedded ? "100%" : height }}>
				<iframe
					ref={frame}
					title="Generated application"
					sandbox={cached ? undefined : "allow-scripts"}
					referrerPolicy="no-referrer"
					src={cached ? "/offline-isolated.html" : "/isolated.html"}
					onLoad={() => {
						if (loaded.current) stop("The application tried to navigate away.")
						loaded.current = true
					}}
				/>
				{boxes.map(({ id, x, y, width, height, target, clip }) => (
					<div
						className="embed-slot"
						key={id}
						style={{
							left: x,
							top: y,
							width,
							height,
							pointerEvents: dragging ? "none" : undefined,
							clipPath: "inset(" + clip.join("px ") + "px)",
						}}
					>
						<Child target={target} renderEmbed={props.renderEmbed} />
					</div>
				))}
			</div>
			{picking && (props.picker ? props.picker(choose) : (
				<div className="row controls">
					<small>The view picker is unavailable in this preview. Open the saved app to choose a view.</small>
					<button onClick={() => setPicking(false)}>Dismiss</button>
				</div>
			))}
			{!props.embedded && (
				<div className={ready ? "row controls app-close" : "row controls"}>
					{!ready && <small>Opening…</small>}
					<button onClick={() => stop("")}>Close app</button>
				</div>
			)}
			{ready &&
				!composing &&
				props.legacy?.map((name) => (
					<Child key={name} target={name} renderEmbed={props.renderEmbed} legacy />
				))}
		</ParentSlots.Provider>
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
				<button onClick={() => close()}>Reopen app</button>
			</div>
		</div>
	)
}
