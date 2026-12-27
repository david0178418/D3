import { useEffect, useState } from "react"
import type { z } from "zod"
import { managedCommand, settingsSchema } from "../managed-protocol"
import { call } from "./api"
import { CopyField, LoginLink } from "./CopyField"
import { associateGuests, clearManagedGuests } from "./GuestCache"
import { managedAccount, managedBrowserId, setDesktopIdentity, signOutManaged } from "./managed-session"

const message = (error: unknown) => error instanceof Error ? error.message : "Could not reach D3."
const Associations = function ({ account }: { account: string }) {
	const [notice, setNotice] = useState("")
	useEffect(() => {
		let active = true
		const connect = async function () {
			try {
				const count = await associateGuests()
				if (active && count) setNotice("Guest access added to this D3 account for " + count + " workspace(s).")
			} catch {
				// Retry when connectivity or the host returns.
			}
		}
		void connect()
		const retry = setInterval(connect, 60000)
		window.addEventListener("online", connect)
		return () => {
			active = false
			window.removeEventListener("online", connect)
			clearInterval(retry)
		}
	}, [account])
	return notice ? <p>{notice}</p> : null
}

export const ManagedSignIn = function ({ controls = true }: { controls?: boolean }) {
	const account = managedAccount()
	const [error, setError] = useState("")
	const [busy, setBusy] = useState(false)
	if (!document.querySelector('meta[name="d3-companion"]')) return null
	if (!controls) return account ? <Associations account={account} /> : null
	const start = function () {
		sessionStorage.setItem("d3-return", location.href)
		location.assign("/sign-in")
	}
	const logout = async function () {
		setBusy(true)
		try { await signOutManaged() } catch (e) { setError(message(e)) } finally { setBusy(false) }
	}
	return <div className="stack">
		{account ? <>
			<Associations account={account} />
			<div className="row">
				<b>D3 account · {account.slice(0, 8)}</b>
				<small>Web companion · {managedBrowserId()?.slice(0, 8)}</small>
				<button disabled={busy} onClick={start}>Renew sign-in</button>
				<button disabled={busy} onClick={logout}>Sign out of D3</button>
			</div>
		</> : <>
			<button className="primary" onClick={start}>Sign in to D3</button>
			<small>To open your own workspaces, use the same account as your desktop. Local pairing and guest links work without an account.</small>
		</>}
		{error && <p className="danger">{error}</p>}
	</div>
}

type Command = z.infer<typeof managedCommand>
type Settings = z.infer<typeof settingsSchema>
export const ManagedSettings = function ({ companionOrigin }: { companionOrigin?: string }) {
	const [settings, setSettings] = useState<Settings>()
	const [error, setError] = useState("")
	const [busy, setBusy] = useState(false)
	const update = function (value: unknown) {
		const next = settingsSchema.parse(value)
		setDesktopIdentity(next.user?.account, next.identity)
		setSettings(next)
	}
	useEffect(() => {
		if (busy) return
		let active = true
		const refresh = async function () {
			try {
				const next = await call("/managed", { op: "status" })
				if (active) update(next)
			} catch (e) {
				if (active) setError(message(e))
			}
		}
		void refresh()
		const timer = setInterval(refresh, 3000)
		return () => { active = false; clearInterval(timer) }
	}, [busy])
	const act = async function (cmd: Command) {
		setError("")
		setBusy(true)
		try {
			if ((cmd.op === "signout" || cmd.op === "unregister") && !await clearManagedGuests()) return
			update(await call("/managed", cmd))
		} catch (e) {
			setError(message(e))
		} finally {
			setBusy(false)
		}
	}
	const user = settings?.user
	return <section className="stack card">
		<h2>Managed access</h2>
		<p>{settings?.status}</p>
		{error && <p className="danger">{error}</p>}
		{settings?.configured && <>
			<small>Cloudflare carries remote connections and can read traffic at its edge. D3 stores account and route metadata there. Your AI sign-ins remain separate.</small>
			{settings.link ? <>
				<LoginLink url={settings.link} />
				<button disabled={busy} onClick={() => act({ op: "cancel" })}>Cancel sign-in</button>
			</> : !settings.identity && <button disabled={busy} onClick={() => act({ op: "start" })}>Sign in to D3 and register this desktop</button>}
			{user && <>
				<Associations account={user.account} />
				<b>D3 account · {user.account.slice(0, 8)}</b>
				{!user.approved && <small>This desktop · {user.device.slice(0, 8)}</small>}
				<label><input type="checkbox" checked={settings.enabled} disabled={busy}
					onChange={(e) => act({ op: "enable", enabled: e.target.checked })} /> Allow managed remote access</label>
				{user.approved && <>
					{settings.enabled && companionOrigin &&
						<CopyField label="On your phone, open this address and sign in with the same D3 account." value={companionOrigin} />}
					<label><input type="checkbox" checked={user.review} disabled={busy}
						onChange={(e) => act({ op: "policy", review: e.target.checked })} /> Approve each new device on a registered desktop</label>
					<h3>Devices · {user.devices.filter((d) => d.desktop).length} of 3 desktops</h3>
					{user.review && <small>Match the device ID on the other screen before approving. New devices can take about a minute to appear.</small>}
					{user.devices.map((device) => <div key={device.id} className="row">
						<b>{device.name} · {device.id.slice(0, 8)}</b>
						{device.id === user.device ? <small>This desktop</small> : <>
							<small>{!device.approved ? "Waiting" : device.online ? "Online" : "Offline"}</small>
							{!device.approved && <button disabled={busy} onClick={() => act({ op: "decide", device: device.id, approve: true })}>Approve</button>}
							<button disabled={busy} onClick={() => act({ op: "decide", device: device.id, approve: false })}>
								{device.approved ? "Revoke" : "Reject"}
							</button>
						</>}
					</div>)}
				</>}
			</>}
			{settings.identity && <>
				<div className="row">
					<button disabled={busy} onClick={() => act({ op: "signout" })}>Sign out of D3</button>
					<button disabled={busy} onClick={() => {
						if (confirm("Unregister this desktop and free its slot? Local work and direct pairings stay here."))
							void act({ op: "unregister" })
					}}>Unregister desktop</button>
				</div>
				<small>Signing out stops managed connections but keeps this registration and your local workspaces.</small>
			</>}
		</>}
	</section>
}
