import { useEffect, useRef, useState } from "react"
import { clouds, destination, isCloud, type Cloud } from "../providers"
import { call, type Panel } from "./api"

export const selectedModel = function (models: string[], choice?: string) {
	if (choice) return models.includes(choice) ? choice : ""
	return models.find((model) => !isCloud(model)) ?? ""
}

export const ModelOptions = function ({ models }: { models: string[] }) {
	return (
		<>
			<option value="" disabled>Choose provider</option>
			{models.map((name) => (
				<option key={name} value={name}>{isCloud(name) ? destination(name) : "Ollama · " + name}</option>
			))}
		</>
	)
}

type Method = "browser" | "device" | "key"
type Setup = Pick<Panel, "w"> & { reload: () => Promise<void> }

const Provider = function ({ provider, w, reload }: Setup & { provider: Cloud }) {
	const connected = w.models.includes(provider)
	const codex = provider === "Codex"
	const [method, setMethod] = useState<Method>("browser")
	const [pending, setPending] = useState(false)
	const [error, setError] = useState("")
	const running = useRef<AbortController>(undefined)
	const key = useRef<HTMLInputElement>(null)
	useEffect(() => () => running.current?.abort(), [])
	const connect = async function () {
		if (running.current) return
		const apiKey = !connected && method === "key" ? key.current?.value.trim() : undefined
		if (key.current) key.current.value = ""
		const controller = new AbortController()
		running.current = controller
		setPending(true)
		setError("")
		try {
			await call(
				"/provider",
				connected ? { provider, action: "logout" } : { provider, action: "login", method, apiKey },
				AbortSignal.any([controller.signal, AbortSignal.timeout(610000)]),
			)
		} catch (e) {
			if (!controller.signal.aborted)
				setError(e instanceof Error && e.message ? e.message : "Couldn’t update the provider. Try again.")
		} finally {
			running.current = undefined
			setPending(false)
			void reload()
		}
	}
	return (
		<div className="stack">
			<div className="row">
				<b className="grow">{destination(provider)}</b>
				<span>{connected ? "Signed in" : pending ? "Signing in…" : "Signed out"}</span>
			</div>
			{w.desktop && !connected && (
				<>
					<small>{codex
						? "Uses the installed Codex CLI. If missing, setup runs OpenAI’s installer for your desktop account."
						: "Requires a paid Grok Build plan or a Cursor API key. Browser sign-in creates a personal key for CLI and agent access. Revoke it in your provider dashboard."}</small>
					<select disabled={pending} value={method} onChange={(e) => {
						const choice = e.target.value
						if (choice === "browser" || choice === "device" || choice === "key") setMethod(choice)
						setError("")
					}}>
						<option value="browser">{codex ? "Sign in with ChatGPT" : "Sign in to Grok Build"}</option>
						{codex && <option value="device">Use a ChatGPT device code</option>}
						<option value="key">{codex ? "OpenAI" : "Cursor"} API key</option>
					</select>
					{method === "key" && !pending && (
						<input type="password" ref={key} autoComplete="off" placeholder={codex ? "OpenAI API key" : "Cursor key with cli:session access"} />
					)}
					{pending && method === "browser" && <p>Finish sign-in in your desktop browser. Stay here until it completes.</p>}
					{pending && method === "device" && (w.deviceCode
						? <p>Open <b>https://auth.openai.com/codex/device</b> and enter <b>{w.deviceCode}</b>. Never share this code.</p>
						: <p>Getting a device code…</p>)}
				</>
			)}
			{w.desktop && <div className="row">
				{pending && !connected
					? <button onClick={() => running.current?.abort()}>Cancel</button>
					: <button disabled={pending} onClick={connect}>{connected ? "Sign out" : method === "key" ? "Connect key" : "Sign in"}</button>}
			</div>}
			{error && <p className="danger">{error}</p>}
		</div>
	)
}

export const Providers = function ({ w, reload }: Setup) {
	const local = w.models.filter((model) => !isCloud(model))
	return (
		<section className="card stack">
			<h2>Providers</h2>
			<div>
				<b>Ollama · Local</b>
				<p>{local.join(", ") || "Start Ollama with a local model on your desktop."}</p>
			</div>
			{clouds.map((provider) => <Provider key={provider} provider={provider} w={w} reload={reload} />)}
			<p className="muted">
				{!w.desktop && "Manage sign-ins on the desktop. "}
				All paired owner devices can use connected providers. Review each online request before sending.
				Your provider’s usage limits and charges may apply.
			</p>
		</section>
	)
}
