import type { AppInput, AppRow, Mutation, Program, Values } from "../applications"
import type { ViewRef } from "../resource-views"

// Only the host renderer holds the other end. References identify views to
// display. They never identify an input, credential or writable host path.
export type ToApplication =
	| { type: "start"; inputs: AppInput[]; program: Program }
	| { type: "inputs"; inputs: AppInput[] }
	| { type: "selection"; ref: ViewRef | null }
	| { type: "reply"; request: number; error?: string }

// Preserve the full viewport size of a partially scrolled view. Clip its
// visible part to the parent program's scrolling containers.
const geometry = function (element: Element) {
	const { x, y, width, height } = element.getBoundingClientRect()
	let top = 0,
		right = 0,
		bottom = 0,
		left = 0
	if (getComputedStyle(element).visibility !== "visible") top = height
	for (let node = element.parentElement; node; node = node.parentElement) {
		const { overflowX, overflowY } = getComputedStyle(node)
		if (overflowX === "visible" && overflowY === "visible") continue
		const rect = node.getBoundingClientRect()
		if (overflowX !== "visible") {
			left = Math.max(left, rect.left - x)
			right = Math.max(right, x + width - rect.right)
		}
		if (overflowY !== "visible") {
			top = Math.max(top, rect.top - y)
			bottom = Math.max(bottom, y + height - rect.bottom)
		}
	}
	return { x, y, width, height, clip: [top, right, bottom, left] }
}

// The child is a separate host-owned frame. The program supplies its box,
// never receives a handle to the child, and can move the box without
// restarting that view. Only report actual changes, including position-only
// changes during grid reflow, scrolling and dragging.
const embedding = function (send: (message: unknown) => void) {
	const slots = new Map<Element, { id: number; target: ViewRef | string }>()
	let nextId = 0
	let scheduled = false
	let previous = "[]"
	// Keep a drag that began here in this frame as it crosses a sibling.
	// Chromium may otherwise redirect pointerup even after setPointerCapture.
	let dragging = false
	const release = function () {
		if (dragging) send({ type: "drag", active: false })
		dragging = false
	}
	window.addEventListener(
		"pointerdown",
		(event) => {
			if (!event.isTrusted || !event.isPrimary || !slots.size) return
			dragging = true
			send({ type: "drag", active: true })
		},
		true,
	)
	for (const event of ["pointerup", "pointercancel", "lostpointercapture"])
		window.addEventListener(event, release, true)
	window.addEventListener("blur", release)
	window.addEventListener(
		"pointermove",
		(event) => {
			if (!event.buttons) release()
		},
		true,
	)
	const schedule = function () {
		if (scheduled || (!slots.size && previous === "[]")) return
		scheduled = true
		requestAnimationFrame(layout)
	}
	const resized = new ResizeObserver(schedule)
	const changed = new MutationObserver(schedule)
	for (const event of ["scroll", "resize", "transitionrun", "animationstart", "load"])
		window.addEventListener(event, schedule, true)
	const layout = function () {
		scheduled = false
		const boxes = []
		for (const [element, slot] of slots) {
			if (!element.isConnected) {
				slots.delete(element)
				resized.unobserve(element)
				continue
			}
			boxes.push({ ...slot, ...geometry(element) })
		}
		const current = JSON.stringify(boxes)
		if (previous !== current) {
			send({ type: "layout", boxes })
			previous = current
		}
		if (!slots.size) {
			resized.disconnect()
			changed.disconnect()
		} else if (document.getAnimations().some((animation) => animation.playState === "running")) schedule()
	}
	const embed = function (element: Element, target: ViewRef | string) {
		if (!(element instanceof Element)) throw Error("Choose an element to contain the view.")
		if (slots.size >= 32 && !slots.has(element)) throw Error("A view can contain up to 32 embedded views.")
		const slot = {
			id: ++nextId,
			target: typeof target === "string" ? target : { resourceId: target.resourceId, viewId: target.viewId },
		}
		if (!slots.size) {
			resized.observe(document.body)
			changed.observe(document.body, {
				childList: true,
				characterData: true,
				attributes: true,
				subtree: true,
			})
		}
		slots.set(element, slot)
		resized.observe(element)
		schedule()
		return function () {
			if (slots.get(element) !== slot) return
			slots.delete(element)
			resized.unobserve(element)
			schedule()
		}
	}
	return { embed, active: () => slots.size > 0 }
}

const isolated = async function () {
	// Browsers can silently ignore Connection-Allowlist. Without any ICE
	// servers or remote peer, a normal offer stays "new". The allowlist
	// instead forces it to "failed". Require that signal before asking
	// for code or data, including behind an HTTPS proxy.
	if (window.origin !== "null" || window === parent) return false
	// Chromium can reject the local offer with OperationError during a
	// view switch. Retry setup with a fresh peer, never an isolation result.
	for (let attempt = 0; attempt < 3; attempt++) {
		const probe = new RTCPeerConnection({ iceTransportPolicy: "relay" })
		try {
			probe.createDataChannel("check")
			await probe.setLocalDescription()
			return probe.iceConnectionState === "failed"
		} catch (error) {
			if (!(error instanceof DOMException) || error.name !== "OperationError") throw error
		} finally {
			probe.close()
		}
	}
	return false
}

const connect = function (safe: boolean) {
	if (!safe) {
		parent.postMessage("d3-app-unavailable", location.origin)
		return
	}
	const { port1: port, port2 } = new MessageChannel()
	const send = port.postMessage.bind(port)
	// Only the private channel carries data. Discard window messages from
	// sibling views, even if a program changes the event prototype or tries
	// to erase listeners by replacing the entire document.
	const discard = Event.prototype.stopImmediatePropagation.call.bind(Event.prototype.stopImmediatePropagation)
	window.addEventListener("message", discard, true)
	for (const method of ["open", "write", "writeln"])
		Object.defineProperty(Document.prototype, method, {
			value: undefined,
			configurable: false,
			writable: false,
		})
	parent.postMessage("d3-app-ready", location.origin, [port2])

	const failure = function (reason: unknown) {
		const message = reason instanceof Error ? reason.message : String(reason)
		send({ type: "failure", error: message.slice(0, 500) || "The application stopped." })
	}
	window.addEventListener("error", (event) => failure(event.message))
	window.addEventListener("unhandledrejection", (event) => failure(event.reason))

	const sources = new Map<string, AppInput>()
	type Listener = (rows: AppRow[]) => void
	const listeners = new Map<string, Set<Listener>>()
	const read = function (name: string) {
		const input = sources.get(name)
		if (!input || input.error)
			throw Error(input?.error || "Access denied. Check the input name and permissions.")
		return structuredClone(input.rows)
	}
	const subscribe = function (name: string, listener: Listener) {
		const rows = read(name)
		const group = listeners.get(name) ?? new Set<Listener>()
		listeners.set(name, group)
		group.add(listener)
		listener(rows)
		return () => group.delete(listener)
	}
	const refresh = function (inputs: AppInput[]) {
		const changed = new Set<string>()
		for (const [name, source] of sources) {
			const next = inputs.find((input) => input.name === name)
			if (JSON.stringify(next) !== JSON.stringify(source)) changed.add(name)
		}
		sources.clear()
		for (const input of inputs) sources.set(input.name, input)
		for (const name of changed) {
			for (const listener of listeners.get(name) ?? []) {
				const next = sources.get(name)
				listener(next && !next.error ? read(name) : [])
			}
		}
	}

	let sequence = 0
	const pending = new Map<number, (error?: string) => void>()
	const write = function (mutation: Mutation) {
		const request = ++sequence
		return new Promise<void>((resolve, reject) => {
			send({ type: "write", request, mutation })
			pending.set(request, (error) => (error ? reject(Error(error)) : resolve()))
		})
	}
	let selection: ((ref: ViewRef | null) => void) | undefined
	const embeds = embedding(send)
	const api = {
		read,
		subscribe,
		writable: (name: string) => !!sources.get(name)?.writable,
		embed: embeds.embed,
		pickResource: function () {
			if (selection || !navigator.userActivation.isActive) return Promise.resolve(null)
			return new Promise<ViewRef | null>((resolve) => {
				selection = resolve
				send({ type: "pick" })
			})
		},
		insert: (name: string, values: Values) => write({ op: "insert", name, values }),
		update: (name: string, id: string, version: number, values: Values) =>
			write({ op: "update", name, id, version, values }),
		remove: (name: string, id: string, version: number) => write({ op: "remove", name, id, version }),
	}

	port.onmessage = function ({ data }: MessageEvent<ToApplication>) {
		if (data.type === "selection") {
			selection?.(data.ref)
			selection = undefined
			return
		}
		if (data.type === "reply") {
			pending.get(data.request)?.(data.error)
			pending.delete(data.request)
			return
		}
		refresh(data.inputs)
		if (data.type !== "start") return
		Object.defineProperty(window, "d3", { value: Object.freeze(api) })
		const style = document.createElement("style")
		style.textContent = data.program.css
		document.head.append(style)
		document.body.innerHTML = data.program.html
		// The generated body can have margins. Include them so the final
		// entry or total remains visible when switching layouts.
		new ResizeObserver(() => send({
			type: "height", height: Math.max(document.body.offsetHeight, document.documentElement.offsetHeight),
		})).observe(document.body)
		const script = document.createElement("script")
		script.textContent = data.program.js
		document.body.append(script)
		// The static shell may have finished loading during the handshake.
		// Run ordinary startup handlers once the generated body exists.
		if (document.readyState !== "loading")
			document.dispatchEvent(new Event("DOMContentLoaded", { bubbles: true }))
		if (document.readyState === "complete") window.dispatchEvent(new Event("load"))
		send({ type: "started", composing: embeds.active() })
	}
}

void isolated().then(connect, () => connect(false))
