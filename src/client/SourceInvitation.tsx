import { useState } from "react"
import { createPortal } from "react-dom"
import { credentials } from "../resource-protocol"
import type { ViewRef } from "../resource-views"
import { guestSchema } from "../shared"
import { call } from "./api"
import { Modal } from "./Compose"
import type { Invitation } from "./subscriptions"

// A recipient label is not an identity. Use the ordinary link and code
// for this resource, independently of how the containing view was opened.
export const SourceInvitation = function ({
	expected,
	done,
}: {
	expected?: ViewRef
	done: (selection?: { ref: ViewRef; invitation: Invitation }) => void
}) {
	const [link, setLink] = useState("")
	const [code, setCode] = useState("")
	const [error, setError] = useState("")
	const [working, setWorking] = useState(false)
	const open = async function () {
		setWorking(true)
		try {
			const url = URL.parse(link.trim())
			const invitation = credentials.safeParse({ id: url?.hash.slice(7), code: code.trim() })
			if (!invitation.success || link.trim() !== location.origin + "/#guest=" + invitation.data.id)
				throw Error("Use a reusable link and code for this item from the same desktop.")
			const guest = guestSchema.parse(await call("/guest", invitation.data))
			const id = guest.frames?.[0]?.path[0]?.id
			const resourceId = guest.frames?.[0]?.resourceId ?? id
			if (
				(guest.mode !== "resource" && guest.mode !== "application") ||
				!id ||
				!resourceId ||
				(expected && (expected.resourceId !== resourceId || expected.viewId !== id))
			)
				throw Error("This invitation does not open the selected view.")
			done({ ref: { resourceId, viewId: id }, invitation: invitation.data })
		} catch (error) {
			setError(error instanceof Error ? error.message : "Check the invitation and try again.")
		} finally {
			setWorking(false)
		}
	}
	return createPortal(
		<Modal title={expected ? "Open source invitation" : "Choose a shared item"} close={() => done()}>
			<p>Use the separate invitation for this item. D3 keeps the code private from the other views.</p>
			<label>
				Invitation link
				<input type="url" value={link} onChange={(e) => setLink(e.target.value)} />
			</label>
			<label>
				Access code
				<input type="password" value={code} onChange={(e) => setCode(e.target.value)} />
			</label>
			{error && <p className="danger">{error}</p>}
			<button className="primary" disabled={working || !link || !code} onClick={open}>
				Open shared view
			</button>
		</Modal>,
		document.body,
	)
}
