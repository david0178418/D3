import { useEffect, useRef, useState } from "react"
import { desktopStatus, type DesktopCommand, type DesktopStatus } from "../update-protocol"
import { call, date } from "./api"

// A hidden window still owns unsent drafts. The host also checks window
// visibility directly with Electron and independently tracks work on peers.
export const useDesktopActivity = function (enabled: boolean, pending: boolean) {
	useEffect(() => {
		if (!enabled) return
		const controller = new AbortController()
		let previous: boolean | undefined
		let lastReport = 0
		let sending = false
		const report = async function () {
			if (controller.signal.aborted || sending) return
			const unsaved = pending || document.activeElement instanceof HTMLIFrameElement || !!document.querySelector(".composer img") ||
				Array.from(document.querySelectorAll("textarea, input")).some(control =>
					(control instanceof HTMLTextAreaElement || control instanceof HTMLInputElement &&
						["text", "password", "file", "email", "url"].includes(control.type)) &&
					!control.readOnly && !!control.value,
				)
			if (unsaved === previous && Date.now() - lastReport < 30_000) return
			sending = true
			try {
				await call("/desktop-settings", { op: "activity", pending: unsaved },
					AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]))
				previous = unsaved
				lastReport = Date.now()
			} catch {
				// A disconnected host cannot safely replace this session.
			} finally {
				sending = false
			}
		}
		void report()
		const interval = setInterval(report, 5000)
		document.addEventListener("visibilitychange", report)
		document.addEventListener("input", report)
		return () => {
			controller.abort()
			clearInterval(interval)
			document.removeEventListener("visibilitychange", report)
			document.removeEventListener("input", report)
		}
	}, [enabled, pending])
}

export const DesktopSettings = function () {
	const [settings, setSettings] = useState<DesktopStatus>()
	const [error, setError] = useState("")
	const [saving, setSaving] = useState(false)
	const writing = useRef(false)
	const sequence = useRef(0)
	const request = async function (command: DesktopCommand) {
		if (writing.current) return
		const id = ++sequence.current
		writing.current = command.op !== "read"
		setSaving(writing.current)
		try {
			const result = desktopStatus.parse(await call("/desktop-settings", command))
			if (id !== sequence.current) return
			setSettings(result)
			setError("")
		} catch {
			if (id === sequence.current) setError("Could not access desktop settings. Check the host and try again.")
		} finally {
			if (id === sequence.current) {
				writing.current = false
				setSaving(false)
			}
		}
	}
	useEffect(() => {
		const read = () => void request({ op: "read" })
		read()
		const interval = setInterval(read, 3000)
		return () => clearInterval(interval)
	}, [])
	if (!settings) return <p>{error || "Loading desktop settings…"}</p>
	const s = settings
	return (
		<section className="card stack">
			<h2>Desktop</h2>
			<label>
				<input type="checkbox" checked={s.tray} disabled={saving}
					onChange={e => request({ op: "tray", value: e.target.checked })} />{" "}
				Keep D3 running in the tray when I close the window
			</label>
			<p className="muted">
				{s.tray ? "Open D3 from the tray or launch it again to return." : "Closing the window asks you to quit D3 and disconnect devices."}
			</p>
			<label>
				<input type="checkbox" checked={s.startAtLogin} disabled={saving || !s.packaged}
					onChange={e => request({ op: "login", value: e.target.checked })} />{" "}
				Start silently at login
			</label>
			{s.login === undefined ? (
				<small>Follows managed access, currently {s.managed ? "on" : "off"}.</small>
			) : (
				<button disabled={saving} onClick={() => request({ op: "login", value: null })}>Follow managed access</button>
			)}
			{s.loginError && <p className="danger">Could not change startup. Check your operating system’s login settings.</p>}
			<h3>Updates · D3 {s.version}</h3>
			<label>
				<input type="checkbox" checked={s.automatic} disabled={saving}
					onChange={e => request({ op: "automatic", value: e.target.checked })} />{" "}
				Check, download and install updates automatically
			</label>
			<p className="muted">
				Automatic restarts wait until D3 has been in the tray and idle for five minutes. Finish drafts,
				model requests and synchronization first.
			</p>
			<p>{s.status}</p>
			{s.postponed > Date.now() && <small>Automatic installation postponed until {date(s.postponed)}.</small>}
			{s.ready && s.busy && <small>Waiting for active work to finish.</small>}
			<div className="row">
				{s.ready ? (
					<>
						<button className="primary" disabled={saving || s.checking || s.busy} onClick={() => {
							if (confirm("Install D3 " + s.ready + " and restart? Connected devices will briefly disconnect."))
								void request({ op: "install" })
						}}>Install now</button>
						<button disabled={saving} onClick={() => request({ op: "postpone" })}>Postpone 24 hours</button>
					</>
				) : (
					<button disabled={saving || s.checking || !s.packaged} onClick={() => request({ op: "check" })}>Check for updates</button>
				)}
			</div>
			{error && <p className="danger">{error}</p>}
		</section>
	)
}
