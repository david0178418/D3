import { useRef, useState } from "react"

export const CopyField = function ({ label, value }: { label: string; value: string }) {
	const field = useRef<HTMLInputElement>(null)
	const [status, setStatus] = useState("Copy")
	const copy = async function () {
		try {
			await navigator.clipboard.writeText(value)
			setStatus("Copied")
		} catch {
			// Electron blocks the asynchronous clipboard API. Copy only this selected field.
			const input = field.current
			if (!input) return
			input.focus()
			input.select()
			setStatus(document.execCommand("copy") ? "Copied" : "Select and copy manually")
		}
	}
	return (
		<label>
			{label}
			<div className="row">
				<input
					ref={field}
					style={{ flex: 1, minWidth: 100 }}
					readOnly
					value={value}
					onClick={(e) => e.currentTarget.select()}
				/>
				<button onClick={copy}>{status}</button>
			</div>
		</label>
	)
}

export const LoginLink = function ({ url }: { url?: string }) {
	return url ? <CopyField key={url} label="Copy this private sign-in link to use another browser or profile on this computer." value={url} /> : null
}
