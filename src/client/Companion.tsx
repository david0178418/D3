import { useEffect, useState } from "react"
import { z } from "zod"
import { Laptop, Smartphone } from "lucide-react"
import { directOrigin, hello, negotiate, wire } from "../compatibility"
import type { Workspace } from "../shared"
import { call, chooseWorkspace, hosted, ownerKey } from "./api"
import { CopyField } from "./CopyField"
import { GuestSwitcher } from "./GuestWorkspace"
import { ManagedSignIn } from "./Managed"
import { managedAccount } from "./managed-session"

export const DesktopSetup = function () {
	return <section className="card stack">
		<h2>Set up a desktop</h2>
		<p>Run the Windows portable app or make the Linux AppImage executable and open it.</p>
		{hosted && <p>In Settings → Managed access, register the desktop with the same D3 account you use here. Confirm the matching code in your browser and keep D3 running.</p>}
		<a href="https://github.com/david0178418/D3/releases" className="button"><Laptop /> Desktop downloads</a>
	</section>
}

export const Welcome = function ({ status }: { status?: string }) {
	const [link, setLink] = useState("")
	const [fallback, setFallback] = useState("")
	const [error, setError] = useState("")
	const pair = async function () {
		setError("")
		setFallback("")
		const url = URL.parse(link.trim())
		const hash = new URLSearchParams(url?.hash.slice(1))
		if (!url || !directOrigin.safeParse(url.origin).success || !/^[\w-]{43}$/.test(hash.get("pair") ?? "")) {
			setError("Use a five-minute owner link from Settings on your own desktop.")
			return
		}
		const params = new URLSearchParams({ pair: hash.get("pair") ?? "" })
		const id = z.uuid().safeParse(hash.get("workspace"))
		if (id.success) params.set("workspace", id.data)
		const direct = url.origin + "/#" + params
		if (!hosted || managedAccount()) {
			setFallback(direct)
			return
		}
		try {
			const response = await fetch(url.origin + "/hello", {
				method: "POST", redirect: "error", credentials: "omit", signal: AbortSignal.timeout(4000),
				headers: { "Content-Type": "application/json", "X-D3-Protocol": wire }, body: "{}",
			})
			if (!response.ok || !negotiate(hello.parse(await response.json()).capabilities)) throw Error()
			sessionStorage.setItem("d3-pair-direct", url.origin)
			location.assign("/pair#" + params)
		} catch {
			setFallback(direct)
		}
	}
	return <div className="guest stack">
		<div className="brand"><img src="/icon-192.png" /><b>Companion</b></div>
		<h1>Open your workspace</h1>
		<p>Your desktop keeps your work and runs your AI models. This browser connects to it and saves selected items for offline use.</p>
		{ownerKey() && <p className="danger">{status || "Access unavailable. Check device approval on your desktop or renew sign-in."}</p>}
		<GuestSwitcher />
		<ManagedSignIn />
		<DesktopSetup />
		<section className="card stack">
			<h2>Pair without an account</h2>
			<p>On your desktop, open Settings → Owner devices. Create a five-minute invitation and open it here or paste the link.</p>
			<input placeholder="Private pairing link" value={link} onChange={event => setLink(event.target.value)} />
			<button disabled={!link.trim()} onClick={() => void pair()}><Smartphone /> Connect locally</button>
			{error && <p className="danger">{error}</p>}
			{fallback && <>
				<p>Use your desktop’s private HTTPS address on the same network. Allow local network access if asked. Direct pairing uses separate browser storage.</p>
				<a href={fallback}>Open the desktop’s pairing page</a>
			</>}
		</section>
	</div>
}

export const InstallHelp = function ({ settings = false }: { settings?: boolean }) {
	const [dismissed, setDismissed] = useState(!!localStorage.getItem("d3-install-dismissed"))
	const apple = /iPad|iPhone|iPod/.test(navigator.userAgent) || (/Mac/.test(navigator.platform) && navigator.maxTouchPoints > 1)
	const android = /Android/.test(navigator.userAgent)
	if (!settings && (dismissed || (!apple && !android) || matchMedia("(display-mode: standalone)").matches)) return null
	return <section className="card stack">
		<h3>Keep D3 on your Home Screen</h3>
		{(apple || settings) && <p>On iPhone or iPad, open this page in Safari, choose Share → Add to Home Screen, then open D3 from its icon.</p>}
		{(android || settings) && <p>On Android, open Chrome’s menu and choose Add to Home screen → Install.</p>}
		<small>Open D3 once while connected and pin items for offline use. The installed app may need its own pairing. You can keep using this tab.</small>
		{!settings && <button onClick={() => {
			localStorage.setItem("d3-install-dismissed", "1")
			setDismissed(true)
		}}>Got it</button>}
	</section>
}

export const WorkspaceSwitcher = function ({ w, busy }: { w: Workspace; busy: boolean }) {
	if (!w.workspaces || w.workspaces.length < 2) return null
	const select = async function (id: string) {
		if (w.desktop) await call("/workspaces", { op: "select", id })
		chooseWorkspace(id)
	}
	return <select value={w.workspaceId} disabled={busy} onChange={e => void select(e.target.value).catch(() => alert("Could not switch. Reconnect and try again."))}>
		{w.workspaces.map(entry => <option key={entry.id} value={entry.id}>{entry.name}</option>)}
	</select>
}

export const WorkspaceSettings = function ({ w, reload }: { w: Workspace; reload: () => Promise<void> }) {
	const current = w.workspaces?.find(entry => entry.id === w.workspaceId)
	const [name, setName] = useState("")
	const [error, setError] = useState("")
	const [saving, setSaving] = useState(false)
	const save = async function (op: "create" | "rename") {
		setSaving(true)
		try {
			const { id } = z.object({ id: z.uuid() }).parse(await call("/workspaces",
				op === "create" ? { op, name } : { op, id: w.workspaceId, name }))
			if (op === "create") return chooseWorkspace(id)
			setName("")
			setError("")
			await reload()
		} catch (error) { setError(String(error)) } finally { setSaving(false) }
	}
	return <section className="card stack">
		<h2>{current?.name ?? "Workspace"}</h2>
		<p>Home is specific to this device. Saved items and layout changes follow the workspace.</p>
		<WorkspaceSwitcher w={w} busy={saving} />
		{w.desktop && <>
			<input value={name} maxLength={80} onChange={e => setName(e.target.value)} placeholder="Workspace name" />
			<div className="row">
				<button disabled={saving || !name.trim()} onClick={() => void save("create")}>Create workspace</button>
				<button disabled={saving || !name.trim()} onClick={() => void save("rename")}>Rename here</button>
			</div>
			{error && <p className="danger">{error}</p>}
		</>}
	</section>
}

const result = z.object({
	link: z.string().optional(),
	peers: z.array(z.object({
		id: z.uuid(), name: z.string(), status: z.string(), origin: z.string(), code: z.string(),
	})),
})
export const LocalLinks = function () {
	const [list, setList] = useState<z.infer<typeof result>["peers"]>([])
	const [invitation, setInvitation] = useState("")
	const [link, setLink] = useState("")
	const [error, setError] = useState("")
	const update = async function (body: unknown) {
		try {
			const next = result.parse(await call("/links", body))
			setList(next.peers)
			if (next.link) setInvitation(next.link)
		} catch (error) { setError(error instanceof Error ? error.message : "Desktop unavailable.") }
	}
	useEffect(() => {
		const refresh = () => void update({ op: "list" })
		refresh()
		const interval = setInterval(refresh, 3000)
		return () => clearInterval(interval)
	}, [])
	return <section className="card stack">
		<h2>Pair another desktop</h2>
		<p>Only pair your own computers. This grants full access including administration and model use. Both desktops need a reachable private HTTPS address for LAN access.</p>
		<button onClick={() => void update({ op: "invite" })}>Create desktop pairing link</button>
		{invitation && <CopyField label="Use once within five minutes on the other desktop" value={invitation} />}
		<input value={link} onChange={e => setLink(e.target.value)} placeholder="Desktop pairing link" />
		<button disabled={!link.trim()} onClick={() => {
			setError("")
			void update({ op: "request", link: link.trim() })
		}}>Request pairing</button>
		{list.map(peer => <div key={peer.id} className="row">
			<span className="grow">{peer.name} · {peer.status} {peer.code}<small> {peer.origin}</small></span>
			{peer.status === "requested" && <button onClick={() => void update({ op: "approve", id: peer.id })}>Approve matching number</button>}
			<button onClick={() => void update({ op: "remove", id: peer.id })}>Revoke pairing</button>
		</div>)}
		{error && <p className="danger">{error}</p>}
	</section>
}
