import { useContext, useEffect, useState } from "react"
import { clouds, destination, isCloud } from "../providers"
import { aiHosts, type AICatalog, type AIHost, type AITarget } from "../remote-ai-protocol"
import type { Workspace } from "../shared"
import { call } from "./api"
import { managedBrowserId } from "./managed-session"
import { PlanUsage } from "./ChatGPT"
import { ConnectAI, type SetupChoice } from "./Providers"
import { ModelPicker, modelLabel } from "./ModelPicker"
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

type Draft = { destination?: string; chooseDestination: (value: string) => void }

export const useAI = function (
	w: Workspace, reload: () => Promise<void>, preferred?: string, executionHost?: string, draft?: Draft,
) {
	const { hosts: peers, error } = useHosts(w)
	const offline = useContext(OfflineContext)
	const [setup, open] = useState<SetupChoice>()
	const supported = !w.features || w.features.includes("remote-ai")
	const canConnect = supported && !!w.desktopId && !offline
	const hosts: AIHost[] = w.desktopId && supported ? [{
		id: w.desktopId,
		name: w.desktop ? "This desktop" : "Connected desktop",
		catalog: {
			desktopId: w.desktopId, models: w.models, visionModels: w.visionModels, providerSession: w.providerSession,
			sandbox: w.sandbox, chatgpt: w.chatgpt, claudeBilling: w.claudeBilling, providerModels: w.providerModels,
		},
	}, ...peers] : []
	const [choice, setChoice] = useState("")
	const select = draft?.chooseDestination ?? setChoice
	// Pick once for a fresh draft. Never retarget a conversation or switch
	// services underneath a draft when accounts or desktops change.
	const initial = !preferred && canConnect && clouds.find(name => w.models.includes(name))
	const value = draft?.destination || choice || (preferred && executionHost ? keyOf(executionHost, preferred) : "")
	if (!value && initial && w.desktopId) setChoice(keyOf(w.desktopId, initial))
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
	// Local discovery alone shouldn't replace sign-in on a fresh desktop.
	const hasModels = hosts.some(host => host.catalog?.models.length)
	const available = hasModels && (!w.desktop || !!provider || hosts.some(host => host.catalog?.models.some(isCloud)))
	const placeholder = !supported ? "Update the desktop for provider selection" : value && !provider ? "Selected provider unavailable"
		: hasModels ? available ? "Choose desktop and AI" : "Choose an Ollama model"
		: error ? "Other desktops unavailable" : "No provider connected"
	const picker = (
		<select
			className="grow"
			value={provider ? value : ""}
			title={provider?.description}
			onChange={(event) => {
				if (event.target.value === "connect") open("choose")
				else {
					select(event.target.value)
					open(undefined)
				}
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
			{canConnect && available && <option value="connect">Connect another AI…</option>}
		</select>
	)
	const connection = canConnect && (!available || setup) && (
		<ConnectAI w={w} reload={reload} available={available} choice={setup} choose={open}
			localPicker={hasModels && !available && picker}
			useProvider={name => {
				if (w.desktopId) select(keyOf(w.desktopId, name))
				open(undefined)
			}} />
	)
	const service = provider?.target.model
	const settings = !connection && provider && w.desktop && !provider.remote && service && isCloud(service)
		? <ModelPicker key={service} w={w} provider={service} reload={reload} /> : undefined
	return {
		picker, settings, connection, provider, destination: value, model: service ?? "",
		available, canConnect, error, unavailable: !!value && !provider,
	}
}

export const ProviderDetails = function ({ provider, editing }: { provider?: AIProvider; editing?: boolean }) {
	if (!provider) return null
	const { catalog, target } = provider
	if (!isCloud(target.model)) return null
	const menu = target.model === "ChatGPT" ? catalog.chatgpt : catalog.providerModels?.[target.model]
	const label = modelLabel(menu)
	return (
		<div className="row provider-details">
			{!editing && label && <small><b>{label}</b></small>}
			{target.model === "ChatGPT" ? <PlanUsage chatgpt={catalog.chatgpt} model={target.model} />
				: <small>{target.model === "Claude" && catalog.claudeBilling || "Your provider’s usage limits and charges may apply."}</small>}
		</div>
	)
}
