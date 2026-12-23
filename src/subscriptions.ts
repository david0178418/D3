import { z } from "zod"
import { pathSchema, type ViewPath, type AppInput } from "./applications"
import { Denied } from "./bindings"
import { digest } from "./storage"

const watches = z
	.array(z.strictObject({ path: pathSchema, seen: z.string().max(64) }))
	.min(1)
	.max(64)
const waiting = new Set<() => void>()

export const notifySubscribers = function () {
	for (const resume of waiting) resume()
}

const wait = function (signal: AbortSignal, duration: number) {
	return new Promise<void>((resolve) => {
		const resume = function () {
			clearTimeout(timer)
			signal.removeEventListener("abort", resume)
			waiting.delete(resume)
			resolve()
		}
		const timer = setTimeout(resume, duration)
		waiting.add(resume)
		signal.addEventListener("abort", resume, { once: true })
	})
}

// One bounded long poll per page, including its embedded frames. A digest is
// only a cache validator. Resolve authority again after every wake or reconnect.
export const changes = async function (
	body: unknown,
	signal: AbortSignal,
	authorize: () => { expires?: number; read: (path: ViewPath) => AppInput[] },
) {
	const subscriptions = watches.parse(body)
	const deadline = Date.now() + 10000
	while (!signal.aborted) {
		const { read, expires = Infinity } = authorize()
		const updates = []
		let size = 0
		for (const [index, { path, seen }] of subscriptions.entries()) {
			try {
				const inputs = read(path)
				const encoded = JSON.stringify(inputs)
				const version = digest(encoded)
				if (version !== seen) {
					updates.push({ index, version, inputs })
					size += encoded.length
					if (size > 4_000_000) break
				}
			} catch (e) {
				if (!(e instanceof Denied)) throw e
				const version = digest(e.message)
				if (version !== seen) updates.push({ index, version, error: e.message })
			}
		}
		if (updates.length || Date.now() >= deadline) return updates
		await wait(signal, Math.min(deadline, expires) - Date.now())
	}
	return []
}
