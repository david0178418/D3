import { useContext, useEffect, useState } from "react"
import { destination, isCloud } from "../providers"
import { aiHosts, type AICatalog, type AIHost, type AITarget } from "../remote-ai-protocol"
import type { Workspace } from "../shared"
import { call } from "./api"
import { managedBrowserId } from "./managed-session"
import { PlanUsage } from "./ChatGPT"
import { OfflineContext } from "./connection"

export type AIProvider = {
	target: AITarget
	catalog: AICatalog
	description: string
	host: string
	remote: boolean
}

const useHosts = function (w: Workspace) {
	const offline = useContext(OfflineContext)
	const supported = !w.features || w.features.includes("remote-ai")
	const managed = !!w.companionOrigin || !!managedBrowserId()
	const scope = JSON.stringify([w.workspaceId, w.desktopId, w.deviceId, supported])
	const [list, setList] = useState<{ scope: string; hosts?: AIHost[] }>()
	useEffect(() => {
		if (offline || !w.desktopId || !supported) return
		const controller = new AbortController()
		let timer: number | undefined
		let checking = false
		const refresh = async function () {
			if (checking || (managed && document.hidden)) return
			clearTimeout(timer)
			checking = true
			const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(8000)])
			try {
				const hosts = aiHosts.parse(await call("/ai/hosts", {}, signal))
				if (!controller.signal.aborted) setList({ scope, hosts })
			} catch {
				if (!controller.signal.aborted) setList({ scope })
			}
			checking = false
			// Each remote catalog scan authorizes two requests per desktop.
			// Stay current when the picker opens without polling hidden windows.
			if (!controller.signal.aborted) timer = window.setTimeout(refresh, managed ? 120000 : 15000)
		}
		void refresh()
		if (managed) document.addEventListener("visibilitychange", refresh)
		return () => {
			controller.abort()
			clearTimeout(timer)
			document.removeEventListener("visibilitychange", refresh)
		}
	}, [scope, offline, w.desktopId, supported, managed])
	if (offline || list?.scope !== scope) return { hosts: [] }
	return { hosts: list.hosts ?? [], error: !list.hosts }
}

const label = function (host: AIHost) {
	return host.name + " · " + host.id.slice(0, 8)
}
const option = function (model: string) {
	return isCloud(model) ? destination(model) : "Ollama · " + model
}

export const RemoteHosts = function ({ w }: { w: Workspace }) {
	const { hosts, error } = useHosts(w)
	if (error) return <small>Couldn’t check other desktops. D3 will check again.</small>
	if (!hosts.length) return null
	return (
		<div className="stack">
			<b>Other workspace desktops</b>
			{hosts.map((host) => (
				<div key={host.id}>
					{label(host)}
					<p>{host.catalog
						? host.catalog.models.map(option).join(", ") || "Connected · No provider available"
						: "Unavailable · A direct connection is required"}</p>
				</div>
			))}
			<small>Choose the host and model when asking. Each desktop keeps its own provider sign-ins.</small>
		</div>
	)
}

const keyOf = function (id: string, model: string) {
	return JSON.stringify([id, model])
}

export const useAI = function (w: Workspace, preferred?: string, executionHost?: string, connect?: () => void) {
	const { hosts: peers, error } = useHosts(w)
	const supported = !w.features || w.features.includes("remote-ai")
	const hosts: AIHost[] = w.desktopId && supported ? [{
		id: w.desktopId,
		name: w.desktop ? "This desktop" : "Connected desktop",
		catalog: {
			desktopId: w.desktopId, models: w.models, providerSession: w.providerSession,
			sandbox: w.sandbox, chatgpt: w.chatgpt, claudeBilling: w.claudeBilling,
		},
	}, ...peers] : []
	const [choice, select] = useState("")
	const value = choice || (preferred && executionHost ? keyOf(executionHost, preferred) : "")
	let provider: AIProvider | undefined
	for (const host of hosts) {
		const catalog = host.catalog
		const model = catalog?.models.find((name) => keyOf(host.id, name) === value)
		if (!catalog || !model) continue
		provider = {
			catalog,
			target: { desktopId: host.id, model, providerSession: catalog.providerSession },
			description: option(model) + " via " + label(host),
			host: w.desktop && host.id === w.desktopId ? host.name : label(host),
			remote: host.id !== w.desktopId,
		}
	}
	const available = hosts.some((host) => host.catalog?.models.length)
	const placeholder = !supported ? "Update the desktop for provider selection" : value && !provider ? "Selected provider unavailable"
		: available ? "Choose desktop and AI"
		: error ? "Other desktops unavailable" : "No provider connected"
	const picker = (
		<select
			className="grow"
			value={provider ? value : ""}
			title={provider?.description}
			onChange={(event) => {
				if (event.target.value === "connect") connect?.()
				else select(event.target.value)
			}}
		>
			<option value="" disabled>{placeholder}</option>
			{hosts.map((host) => (
				<optgroup key={host.id} label={label(host)}>
					{host.catalog?.models.length ? host.catalog.models.map((model) => (
						<option key={model} value={keyOf(host.id, model)}>
							{isCloud(model) ? model : "Ollama · " + model} · {host.name}
						</option>
					)) : (
						<option disabled>{host.catalog ? "No provider connected" : "Not directly reachable"}</option>
					)}
				</optgroup>
			))}
			{connect && <option value="connect">Connect another AI…</option>}
		</select>
	)
	return { picker, provider, model: provider?.target.model ?? "", available, supported, error, unavailable: !!value && !provider }
}

export const ProviderDetails = function ({ provider }: { provider?: AIProvider }) {
	if (!provider) return null
	const { catalog, target } = provider
	if (target.model === "Claude" && catalog.claudeBilling) return <small>{catalog.claudeBilling}</small>
	if (isCloud(target.model) && target.model !== "ChatGPT")
		return <small>Your provider’s usage limits and charges may apply.</small>
	return <PlanUsage chatgpt={catalog.chatgpt} model={target.model} />
}
