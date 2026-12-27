import { Check, ChevronDown, X } from "lucide-react"
import { CopyField, LoginLink } from "./CopyField"
import { ChatGPT } from "./ChatGPT"
import { useEffect, useRef, useState, type ReactNode } from "react"
import { destination, isCloud, signIns, type Cloud } from "../providers"
import { call, type Panel } from "./api"
import { ModelPicker, modelLabel } from "./ModelPicker"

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
		description: "D3 runs Claude Code and uses Anthropic’s installer if needed. For Sonnet 5.6, use version 2.1.354 or later. Choose your Claude plan to use subscription limits. Console and API key usage are billed separately. Console sign-in requires permission to create an API key.",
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
			{connected && (w.desktop
				? <ModelPicker w={w} provider={provider} reload={reload} disabled={pending} />
				: <small>{modelLabel(w.providerModels?.[provider])}</small>)}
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

const OnlineProvider = function ({ provider, w, reload }: Setup & { provider: Cloud }) {
	return provider === "ChatGPT"
		? <ChatGPT w={w} reload={reload} />
		: <Provider provider={provider} w={w} reload={reload} />
}

const Advanced = function ({ w, reload, localPicker }: Setup & { localPicker?: ReactNode }) {
	const local = w.models.filter(model => !isCloud(model))
	return (
		<div className="stack">
			<div className="stack local-provider">
				<b>Ollama on {w.desktop ? "this desktop" : "the connected desktop"}</b>
				{!local.length && <p>Start Ollama and install a local GGUF model that supports structured output.</p>}
				{localPicker || (local.length > 0 && <p>{local.join(", ")}</p>)}
				<small>D3 checks for models automatically. Ollama runs requests on the selected desktop.</small>
			</div>
			{w.desktop && !local.length && <CopyField label="Ollama download page" value="https://ollama.com/download" />}
			<Provider provider="Codex" w={w} reload={reload} />
		</div>
	)
}

const notice = "Paired owner devices can use connected providers. Usage limits and charges may apply."

export type SetupChoice = (typeof signIns)[number] | "advanced" | "choose"
type ConnectProps = Setup & {
	choice?: SetupChoice
	choose: (choice?: SetupChoice) => void
	useProvider: (provider: Cloud) => void
	available: boolean
	localPicker: ReactNode
}

const reveal = function (element: HTMLElement | null) {
	element?.scrollIntoView({ block: "nearest" })
}

export const ConnectAI = function ({ w, reload, available, choice, choose, useProvider, localPicker }: ConnectProps) {
	const selected = choice === "advanced" ? "Codex" : choice === "choose" ? undefined : choice
	if (!w.desktop) return (
		<div className="stack connect-ai">
			<small>Sign in to ChatGPT, Claude, or Grok under Settings → Providers on the connected desktop. Then refresh here.</small>
			<div className="row">
				<button onClick={reload}>Refresh connections</button>
				{available && <button onClick={() => choose()}>Close</button>}
			</div>
		</div>
	)
	return (
		<section className="connect-ai">
			<div className="row sign-ins">
				<b>{available ? "Connect AI" : "Sign in to use AI"}</b>
				{signIns.map(provider => (
					<button key={provider} className={choice === provider ? "chosen" : ""}
						onClick={() => choose(choice === provider ? undefined : provider)}>
						{w.models.includes(provider) && <Check />}{provider}
					</button>
				))}
				<button className="plain" onClick={() => choose(choice === "advanced" ? undefined : "advanced")}>
					Advanced <ChevronDown />
				</button>
				{choice && <button className="plain" title="Close setup" onClick={() => choose()}><X /></button>}
			</div>
			{choice && choice !== "choose" && (
				<div className="stack card setup-panel" ref={reveal} key={choice}>
					<small>{notice} Signing in won’t send your draft.</small>
					{choice === "advanced"
						? <Advanced w={w} reload={reload} localPicker={localPicker} />
						: <OnlineProvider w={w} provider={choice} reload={reload} />}
					{selected && w.models.includes(selected) && (
						<div className="row">
							<button className="primary" onClick={() => useProvider(selected)}>Use {selected}</button>
						</div>
					)}
				</div>
			)}
			{!choice && <small>You’ll review your request before sending it.</small>}
		</section>
	)
}

export const Providers = function ({ w, reload }: Setup) {
	return (
		<section className="card stack">
			<h2>Providers</h2>
			<small>{notice} Change the model and effort on the desktop for all its workspaces.</small>
			{signIns.map(provider => <OnlineProvider key={provider} provider={provider} w={w} reload={reload} />)}
			<details className="advanced-providers">
				<summary>Advanced · Ollama and Codex</summary>
				<Advanced w={w} reload={reload} />
			</details>
		</section>
	)
}
