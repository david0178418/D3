import { LoginLink } from "./CopyField"
import { ChatGPT } from "./ChatGPT"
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

const setup = {
	Codex: {
		description: "Uses the installed Codex CLI. If missing, setup runs OpenAI’s installer for your desktop account.",
		browser: "Sign in with ChatGPT",
		key: "OpenAI API key",
		placeholder: "OpenAI API key",
	},
	Grok: {
		description: "Requires a paid Grok Build plan or a Cursor API key. Browser sign-in creates a personal key for CLI and agent access. Revoke it in your provider dashboard.",
		browser: "Sign in to Grok Build",
		key: "Cursor API key",
		placeholder: "Cursor key with cli:session access",
	},
	Claude: {
		description: "D3 runs Claude Code and uses Anthropic’s installer if needed. Choose your Claude plan to use subscription limits. Console and API key usage are billed separately. Console sign-in requires permission to create an API key.",
		browser: "Sign in with a Claude subscription",
		key: "Anthropic API key · API billing",
		placeholder: "Anthropic API key",
	},
}

type Method = "browser" | "device" | "console" | "key"
type Setup = Pick<Panel, "w"> & { reload: () => Promise<void> }

const Provider = function ({ provider, w, reload }: Setup & { provider: Exclude<Cloud, "ChatGPT"> }) {
	const connected = w.models.includes(provider)
	const info = setup[provider]
	const stale = provider === "Claude" && !connected && w.claudeProfile
	const disconnect = connected || stale
	const [method, setMethod] = useState<Method>("browser")
	const [pending, setPending] = useState(false)
	const [error, setError] = useState("")
	const [attempt, setAttempt] = useState("")
	const running = useRef<AbortController>(undefined)
	const key = useRef<HTMLInputElement>(null)
	useEffect(() => () => running.current?.abort(), [])
	const connect = async function () {
		if (running.current) return
		const apiKey = !disconnect && method === "key" ? key.current?.value.trim() : undefined
		if (key.current) key.current.value = ""
		const controller = new AbortController()
		running.current = controller
		const id = crypto.randomUUID()
		setAttempt(id)
		setPending(true)
		setError("")
		try {
			await call(
				"/provider",
				disconnect ? { provider, action: "logout" } : {
					provider, action: "login", method, apiKey,
					attempt: method === "browser" || method === "console" ? id : undefined,
				},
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
				<span>{connected ? "Connected" : stale ? "Unavailable" : pending ? "Signing in…" : "Signed out"}</span>
			</div>
			{provider === "Claude" && connected && w.claudeBilling && <small>{w.claudeBilling}</small>}
			{stale && <small>Claude Code couldn’t verify this connection. Sign out on the desktop before reconnecting.</small>}
			{w.desktop && !disconnect && (
				<>
					<small>{info.description}</small>
					<select disabled={pending} value={method} onChange={(e) => {
						const choice = e.target.value
						if (choice === "browser" || choice === "device" || choice === "key" || choice === "console") setMethod(choice)
						setError("")
					}}>
						<option value="browser">{info.browser}</option>
						{provider === "Claude" && <option value="console">Anthropic Console · API billing</option>}
						{provider === "Codex" && <option value="device">Use a ChatGPT device code</option>}
						<option value="key">{info.key}</option>
					</select>
					{method === "key" && !pending && (
						<input type="password" ref={key} autoComplete="off" placeholder={info.placeholder} />
					)}
					{pending && (method === "browser" || method === "console") && (
						<>
							<p>Finish sign-in in your desktop browser. Stay here until it completes.</p>
							<LoginLink url={w.loginLinks?.[attempt]} />
						</>
					)}
					{pending && method === "device" && (w.deviceCode
						? <p>Open <b>https://auth.openai.com/codex/device</b> and enter <b>{w.deviceCode}</b>. Never share this code.</p>
						: <p>Getting a device code…</p>)}
				</>
			)}
			{w.desktop && <div className="row">
				{pending && !disconnect
					? <button onClick={() => running.current?.abort()}>Cancel</button>
					: <button disabled={pending} onClick={connect}>{disconnect ? "Sign out" : method === "key" ? "Connect key" : "Sign in"}</button>}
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
			{clouds.map((provider) => provider === "ChatGPT"
				? <ChatGPT key={provider} w={w} reload={reload} />
				: <Provider key={provider} provider={provider} w={w} reload={reload} />)}
			<p className="muted">
				{!w.desktop && "Manage sign-ins on the desktop. "}
				All paired owner devices can use connected providers. Review each online request before sending.
				Your provider’s usage limits and charges may apply.
			</p>
		</section>
	)
}
