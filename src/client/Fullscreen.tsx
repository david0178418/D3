import { useEffect, useState, type ReactNode } from "react"
import { Maximize, Minimize } from "lucide-react"

export const WorkspaceFullscreen = function ({ done }: { done?: () => void }) {
	const [active, setActive] = useState(!!document.fullscreenElement)
	useEffect(() => {
		const sync = function () { setActive(!!document.fullscreenElement) }
		document.addEventListener("fullscreenchange", sync)
		return () => document.removeEventListener("fullscreenchange", sync)
	}, [])
	const toggle = async function () {
		try {
			if (document.fullscreenElement) await document.exitFullscreen()
			else await document.documentElement.requestFullscreen({ navigationUI: "hide" })
			done?.()
		} catch {
			alert("D3 couldn’t switch full screen in this browser. Try opening D3 from your Home Screen.")
		}
	}
	if (!document.fullscreenEnabled && !active) return null
	return <button className="workspace-fullscreen" onClick={toggle}>
		{active ? <><Minimize /> Exit D3 full screen</> : <><Maximize /> Full screen D3</>}
	</button>
}

export const ExpandApp = function ({ expand }: { expand: () => void }) {
	return <button className="expand-app" title="Full screen app" onClick={expand}><Maximize /></button>
}

export const AppViewport = function ({ active, exit, children, className = "" }: {
	active: boolean
	exit: () => void
	children: ReactNode
	className?: string
}) {
	return <div className={"stack " + className + (active ? " fullscreen-app" : "")}>
		{active && <button className="exit-app" onClick={exit}><Minimize /> Exit full screen</button>}
		{children}
	</div>
}
