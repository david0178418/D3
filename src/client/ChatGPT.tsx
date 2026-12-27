import { LoginLink } from "./CopyField"
import { useEffect, useRef, useState } from "react"
import { z } from "zod"
import type { AICatalog } from "../remote-ai-protocol"
import { call, type Panel } from "./api"
import { Modal } from "./Compose"

const ManageUsage = function () {
	return <a href="https://chatgpt.com/settings/usage" target="_blank" rel="noreferrer">Manage usage</a>
}

type WorkspaceProps = Pick<Panel, "w">

export const PlanUsage = function ({ chatgpt, model }: { chatgpt: AICatalog["chatgpt"]; model: string }) {
	if (model !== "ChatGPT") return null
	const { account, models, selected } = chatgpt
	const name = models.find(({ slug }) => slug === selected)?.name
	return (
		<small>
			Using ChatGPT plan · {name ?? selected} {account && <>· {account} </>}· <ManageUsage />
		</small>
	)
}

const Privacy = function () {
	return (
		<div className="stack">
			<small>
				Use your ChatGPT allowance or permitted credits at no charge from D3. No Codex installation
				is needed. Use only your own paired devices.
			</small>
			<small>
				<b>Privacy.</b> D3 sends OpenAI a desktop identifier to connect your account and check models.
				When you approve a request, OpenAI receives your prompt and the reviewed context, which may
				include guest messages. Only send information you have permission to share. Never send personal
				information about children under 13 or the applicable age of digital consent.
			</small>
			<small>
				D3 keeps credentials on this desktop. Your paired devices can use the connection and see
				your account label, saved conversations and replies. Sign out to revoke the session or disconnect in ChatGPT settings.
				D3 retains the desktop ID, email label and account and workspace registration IDs for reconnection.
			</small>
		</div>
	)
}

type Change =
	| { action: "login"; method: "browser"; clientId?: string }
	| { action: "logout" | "refresh" }
	| { action: "select"; model: string }

const result = z.object({ welcome: z.boolean().optional(), warning: z.string().optional() })

export const ChatGPT = function ({ w, reload }: WorkspaceProps & { reload: () => Promise<void> }) {
	const { account, selected, models, registrations } = w.chatgpt
	const [registration, choose] = useState<string>()
	const clientId = registration ?? registrations[0]?.clientId
	const [welcome, setWelcome] = useState(false)
	const [pending, setPending] = useState<Change["action"]>()
	const [error, setError] = useState("")
	const [attempt, setAttempt] = useState("")
	const running = useRef<AbortController>(undefined)
	useEffect(() => () => running.current?.abort(), [])

	const change = async function (request: Change) {
		if (running.current) return
		const controller = new AbortController()
		running.current = controller
		const id = crypto.randomUUID()
		setAttempt(id)
		setPending(request.action)
		setError("")
		try {
			const response = await call(
				"/provider",
				{ provider: "ChatGPT", ...request, attempt: request.action === "login" ? id : undefined },
				AbortSignal.any([controller.signal, AbortSignal.timeout(610000)]),
			)
			const { welcome, warning } = result.parse(response)
			if (welcome) setWelcome(true)
			if (warning) setError(warning)
			choose(undefined)
		} catch (e) {
			if (!controller.signal.aborted)
				setError(e instanceof Error && e.message ? e.message : "Couldn’t update ChatGPT. Try again.")
		} finally {
			await reload()
			running.current = undefined
			setPending(undefined)
		}
	}
	const close = function () {
		setWelcome(false)
	}
	return (
		<div className="stack">
			<div className="row">
				<b className="grow">ChatGPT · OpenAI</b>
				<span>{account || (pending === "login" ? "Signing in…" : "Signed out")}</span>
			</div>
			{w.desktop && !account && (
				<>
					<Privacy />
					{!!registrations.length && (
						<select disabled={!!pending} value={clientId} onChange={(e) => choose(e.target.value)}>
							{registrations.map(({ clientId, label }) => (
								<option key={clientId} value={clientId}>{label}</option>
							))}
							<option value="">Add another account or workspace</option>
						</select>
					)}
					<div className="row">
						{pending === "login" ? (
							<>
								<small>Finish in your desktop browser. Keep this panel open.</small>
								<button onClick={() => running.current?.abort()}>Cancel</button>
							</>
						) : (
							<button
								data-oai-siwc-button=""
								disabled={!!pending}
								onClick={() => change({ action: "login", method: "browser", clientId: clientId || undefined })}
							>
								Continue with ChatGPT
							</button>
						)}
					</div>
					{pending === "login" && <LoginLink url={w.loginLinks?.[attempt]} />}
				</>
			)}
			{account && (
				<>
					{w.chatgpt.paused && (
						<p className="danger">ChatGPT requests paused. Check usage limits, then choose a model again on the desktop to resume.</p>
					)}
					{w.desktop && (
						<div className="row">
							{!!models.length && (
								<select
									className="grow"
									disabled={!!pending}
									value={selected ?? ""}
									onChange={(e) => change({ action: "select", model: e.target.value })}
								>
									<option value="" disabled>Choose ChatGPT model</option>
									{models.map(({ slug, name }) => <option key={slug} value={slug}>{name}</option>)}
								</select>
							)}
							<button disabled={!!pending} onClick={() => change({ action: "refresh" })}>
								{pending === "refresh" ? "Refreshing…" : "Refresh models"}
							</button>
							<button disabled={!!pending} onClick={() => change({ action: "logout" })}>Sign out</button>
						</div>
					)}
					<small>
						{w.models.includes("ChatGPT")
							? "Using ChatGPT plan · " + (w.desktop ? "Sign out to switch accounts" : models[0]?.name ?? selected)
							: models.length && w.desktop ? "Choose a ChatGPT model above" : "Refresh models and choose a model on the desktop"}
						{" · "}<ManageUsage />
					</small>
				</>
			)}
			{error && <p className="danger">{error}</p>}
			{welcome && (
				<Modal title="You’re using your ChatGPT plan" close={close}>
					<p>
						Choose a model under ChatGPT, then select ChatGPT beside your draft.
						Requests you approve use your plan allowance or permitted credits.
						Review limits and credit permissions in ChatGPT settings.
					</p>
					<div className="row between">
						<ManageUsage />
						<button className="primary" onClick={close}>Got it</button>
					</div>
				</Modal>
			)}
		</div>
	)
}
