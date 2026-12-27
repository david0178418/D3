import { ChevronRight, Globe, Monitor, ShieldCheck } from "lucide-react"
import { CopyField, LoginLink } from "./CopyField"
import { ChatGPT } from "./ChatGPT"
import { useEffect, useRef, useState } from "react"
import { clouds, destination, isCloud, type Cloud } from "../providers"
import { call, type Panel } from "./api"
import { RemoteHosts } from "./RemoteAI"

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

const OnlineProviders = function ({ w, reload, inline }: Setup & { inline?: boolean }) {
	const [choice, select] = useState<Cloud>("ChatGPT")
	const providers = inline ? [choice] : clouds
	return (
		<>
			{inline && (
				<label className="row">
					Provider
					<select value={choice} onChange={({ target }) => {
						if (isCloud(target.value)) select(target.value)
					}}>
						{clouds.toSorted().map((name) => (
							<option key={name} value={name}>{name === "Grok" ? "Grok Build" : name}</option>
						))}
					</select>
				</label>
			)}
			<small>
				{!w.desktop && "Manage sign-ins on the desktop. "}
				All paired owner devices can use connected providers. Review each online request before sending.
				Your provider’s usage limits and charges may apply.
			</small>
			{providers.map((provider) => provider === "ChatGPT"
				? <ChatGPT key={provider} w={w} reload={reload} />
				: <Provider key={provider} provider={provider} w={w} reload={reload} />)}
		</>
	)
}

const reveal = function (element: HTMLElement | null) {
	element?.scrollIntoView({ block: "nearest" })
}

export const ConnectAI = function ({ w, reload }: Setup) {
	const local = w.models.filter((model) => !isCloud(model))
	return (
		<section className="card connect-ai" ref={reveal}>
			<h2>Connect AI</h2>
			<small>Choose where to run your request. Connecting won’t send your draft.</small>
			<details onToggle={({ currentTarget }) => currentTarget.open && reveal(currentTarget)}>
				<summary>
					<span className="provider-icon"><Monitor /></span>
					<span className="grow">
						<b>Ollama on {w.desktop ? "this computer" : "the connected desktop"}</b>
						<small>
							{local.length
								? `${local.length} local ${local.length === 1 ? "model" : "models"} available beside your draft.`
								: "Uses a local model. Start Ollama and install a model to continue."}
						</small>
					</span>
					<ChevronRight />
				</summary>
				<div className="stack">
					<small>
						Start Ollama on {w.desktop ? "this computer" : "the connected desktop"} and install a local GGUF
						model that supports structured output. D3 checks for models automatically.
						Choose one beside your draft when it appears.
					</small>
					{w.desktop && !local.length && <CopyField label="Ollama download page" value="https://ollama.com/download" />}
				</div>
			</details>
			<details onToggle={({ currentTarget }) => currentTarget.open && reveal(currentTarget)}>
				<summary>
					<span className="provider-icon online"><Globe /></span>
					<span className="grow">
						<b>Online providers</b>
						<small>ChatGPT, Claude, Codex or Grok Build. Usage limits and charges may apply.</small>
					</span>
					<ChevronRight />
				</summary>
				<div className="stack">
					{w.desktop ? <OnlineProviders w={w} reload={reload} inline /> : (
						<small>
							Open Settings → Providers on the connected desktop to sign in or choose a ChatGPT model.
							Then choose the connection beside your draft here.
						</small>
					)}
				</div>
			</details>
			{!w.desktop && <button onClick={reload}>Refresh connections</button>}
			<p className="draft-notice">
				<ShieldCheck /> Before sending, review the provider, model and information you’ll share.
			</p>
		</section>
	)
}

export const Providers = function ({ w, reload }: Setup) {
	const local = w.models.filter((model) => !isCloud(model))
	return (
		<section className="card stack">
			<h2>Providers</h2>
			<RemoteHosts w={w} />
			<div>
				<b>Ollama · {w.desktop ? "This desktop" : "Connected desktop"} · {w.desktopId?.slice(0, 8)}</b>
				<p>{local.join(", ") || "Start Ollama with a local model on your desktop."}</p>
			</div>
			<OnlineProviders w={w} reload={reload} />
		</section>
	)
}
