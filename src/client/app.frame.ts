import type { AppInput, AppRow, Mutation, Program, Values } from "../applications"

// Only the owner renderer holds the other end. Generated code has no role
// in the handshake and no choice of resource IDs, credentials or host paths.
export type ToApplication =
	| { type: "start"; inputs: AppInput[]; program: Program }
	| { type: "inputs"; inputs: AppInput[] }
	| { type: "reply"; request: number; error?: string }

const isolated = async function () {
	// Browsers can silently ignore Connection-Allowlist. Without any ICE
	// servers or remote peer, a normal offer stays "new". The allowlist
	// instead forces it to "failed". Require that signal before asking
	// for code or data, including behind an HTTPS proxy.
	if (window.origin !== "null" || window === parent) return false
	const probe = new RTCPeerConnection({ iceTransportPolicy: "relay" })
	try {
		probe.createDataChannel("check")
		await probe.setLocalDescription()
		return probe.iceConnectionState === "failed"
	} finally {
		probe.close()
	}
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
			throw Error(input?.error || "Access denied. Check the resource name and permissions.")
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
	const api = {
		read,
		subscribe,
		insert: (name: string, values: Values) => write({ op: "insert", name, values }),
		update: (name: string, id: string, version: number, values: Values) =>
			write({ op: "update", name, id, version, values }),
		remove: (name: string, id: string, version: number) => write({ op: "remove", name, id, version }),
	}

	port.onmessage = function ({ data }: MessageEvent<ToApplication>) {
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
		new ResizeObserver(() => send({ type: "height", height: document.body.offsetHeight })).observe(
			document.body,
		)
		const script = document.createElement("script")
		script.textContent = data.program.js
		document.body.append(script)
		// The static shell may have finished loading during the handshake.
		// Run ordinary startup handlers once the generated body exists.
		if (document.readyState !== "loading")
			document.dispatchEvent(new Event("DOMContentLoaded", { bubbles: true }))
		if (document.readyState === "complete") window.dispatchEvent(new Event("load"))
		send({ type: "started" })
	}
}

void isolated().then(connect, () => connect(false))
