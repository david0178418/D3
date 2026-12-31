import { CircleCheck } from "lucide-react"
import { useEffect, useRef, useState } from "react"
import { z } from "zod"
import type { Task } from "../shared"
import { call, hosted } from "./api"

const snapshot = z.object({
	stages: z.array(z.string()),
	elapsed: z.number().nonnegative(),
	preview: z.object({
		kind: z.enum(["commentary", "reply", "progress"]),
		text: z.string().max(8000),
	}).optional(),
})

export const useTurnProgress = function (id: string | undefined, local: boolean, updated?: number) {
	const [live, setLive] = useState<z.infer<typeof snapshot>>()
	const [seconds, setSeconds] = useState(0)
	useEffect(() => {
		setLive(undefined)
		if (!id) return
		const controller = new AbortController()
		let timer: number | undefined
		let start = Math.min(Date.now(), updated ?? Date.now())
		const tick = function () {
			setSeconds(Math.floor((Date.now() - start) / 1000))
		}
		const poll = async function () {
			if (!document.hidden) {
				try {
					const result = snapshot.safeParse(await call("/progress", { id }, controller.signal)).data
					if (controller.signal.aborted) return
					if (result) start = Date.now() - result.elapsed
					setLive(result)
					tick()
				} catch {
					// Older hosts still supply durable activity via the workspace.
					if (!controller.signal.aborted) setLive(undefined)
				}
			}
			if (!controller.signal.aborted) timer = window.setTimeout(poll, hosted ? 3000 : 350)
		}
		tick()
		const clock = window.setInterval(tick, 1000)
		if (local) void poll()
		return () => {
			controller.abort()
			window.clearTimeout(timer)
			window.clearInterval(clock)
		}
	}, [id, updated, local])

	const elapsed = seconds < 60 ? seconds + "s" : Math.floor(seconds / 60) + "m " + seconds % 60 + "s"
	return { elapsed, preview: live?.preview, stages: live?.stages }
}

export const TurnProgress = function ({ task, local, stop }: {
	task: Task
	local: boolean
	stop: () => void
}) {
	const row = useRef<HTMLDivElement>(null)
	const { elapsed, preview, stages } = useTurnProgress(task.id, local, task.updated)
	const stage = stages?.at(-1) ?? task.activity.at(-1)
	const recent = stages?.slice(0, -1) ?? []
	const follow = useRef(true)
	useEffect(() => {
		const track = function () {
			const bottom = row.current?.getBoundingClientRect().bottom
			follow.current = bottom !== undefined && bottom <= window.innerHeight + 60
		}
		window.addEventListener("scroll", track)
		return () => window.removeEventListener("scroll", track)
	}, [])
	useEffect(() => {
		if (follow.current) row.current?.scrollIntoView({ block: "nearest" })
	}, [stage, preview?.text])
	return <div className="conversation-message turn-progress">
		<div className="message assistant">
			<img className="reply-icon" src="/icon-192.png" />
			<div className="stack turn-body">
				{recent.slice(-3).map((line, i) => <small key={i}><CircleCheck /> {line}</small>)}
				{preview && preview.kind !== "progress" && <p>{preview.text}</p>}
				<div ref={row} className="row">
					<span className="spin" />
					<div className="turn-stage">
						{stage} · {elapsed}
						{preview?.kind === "progress" && <small>{preview.text}</small>}
					</div>
					<button onClick={stop}>Stop</button>
				</div>
			</div>
		</div>
	</div>
}
