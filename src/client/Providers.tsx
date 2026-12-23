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
				<option key={name} value={name}>{isCloud(name) ? name + " · Online" : "Ollama · " + name}</option>
			))}
		</>
	)
}

export const Providers = function ({ w, reload }: Pick<Panel, "w"> & { reload: () => Promise<void> }) {
	const [pending, setPending] = useState<Cloud>()
	const [error, setError] = useState("")
	const running = useRef<AbortController>(undefined)
	useEffect(() => () => running.current?.abort(), [])
	const connect = async function (provider: Cloud, action: "login" | "logout") {
		const controller = new AbortController()
		running.current = controller
		setPending(provider)
		setError("")
		try {
			await call(
				"/provider",
				{ provider, action },
				AbortSignal.any([controller.signal, AbortSignal.timeout(610000)]),
			)
		} catch (e) {
			if (!controller.signal.aborted)
				setError(e instanceof Error && e.message ? e.message : "Couldn’t update the provider. Try again.")
		} finally {
			running.current = undefined
			setPending(undefined)
			void reload()
		}
	}
	const local = w.models.filter((model) => !isCloud(model))
	return (
		<section className="card stack">
			<h2>Providers</h2>
			<div>
				<b>Ollama · Local</b>
				<p>{local.join(", ") || "Start Ollama with a local model on your desktop."}</p>
			</div>
			{clouds.map((provider) => {
				const connected = w.models.includes(provider)
				const signingIn = pending === provider && !connected
				return (
					<div key={provider} className="row">
						<div className="grow">
							<b>{destination(provider)}</b>
							<p>{signingIn ? "Finish sign-in in your desktop browser…" : connected ? "Signed in" : "Signed out"}</p>
							{provider === "Claude" && <small>Claude Code sign-in is untested in D3.</small>}
						</div>
						{w.desktop && (signingIn ? (
							<button onClick={() => running.current?.abort()}>Cancel</button>
						) : (
							<button disabled={!!pending} onClick={() => connect(provider, connected ? "logout" : "login")}>
								{connected ? "Sign out" : "Sign in"}
							</button>
						))}
					</div>
				)
			})}
			{error && <p className="danger">{error}</p>}
			<p className="muted">
				{w.desktop
					? "First sign-in downloads the provider’s official helper and opens your browser. Stay here until sign-in finishes."
					: "Manage sign-ins on the desktop."}{" "}
				All paired owner devices can use connected providers. Review each online request before sending.
				Your provider’s usage limits and charges may apply.
			</p>
		</section>
	)
}
