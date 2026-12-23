import { Database } from "bun:sqlite"
import { createHash } from "node:crypto"
import {
	mkdirSync,
	readFileSync,
	fsyncSync,
	openSync,
	closeSync,
	rmdirSync,
	renameSync,
	rmSync,
	writeFileSync,
	existsSync,
} from "node:fs"
import { join } from "node:path"
import { z } from "zod"
import { stateSchema, type State } from "./shared"

export const digest = function (text: string) {
	return createHash("sha256").update(text).digest("hex")
}

const asset = z.object({ asset: z.string().regex(/^[a-f0-9]{64}$/) }).strict()
const empty: State = {
	items: [],
	devices: [],
	shares: [],
	policy: { archiveDays: 0 },
	presets: [],
	detailed: false,
}

// A single-writer desktop workspace. Write immutable attachments first, then
// atomically publish all references and metadata in one SQLite transaction.
export const storage = function (root: string) {
	mkdirSync(root, { recursive: true, mode: 0o700 })
	const files = join(root, "files")
	const tasks = join(root, "workspaces")
	for (const path of [files, tasks]) mkdirSync(path, { recursive: true, mode: 0o700 })
	const db = new Database(join(root, "workspace.sqlite"), { create: true, strict: true })
	db.exec(
		"PRAGMA locking_mode=EXCLUSIVE; PRAGMA synchronous=FULL; PRAGMA secure_delete=ON; CREATE TABLE IF NOT EXISTS workspace(id INTEGER PRIMARY KEY, content TEXT NOT NULL); BEGIN EXCLUSIVE; COMMIT",
	)
	const row = db.query<{ content: string }, []>("SELECT content FROM workspace WHERE id=1").get()
	let owned = new Set<string>()
	const state = row
		? stateSchema.parse(
				JSON.parse(row.content, (key, value: unknown) => {
					// Model-defined fields (including "asset") are data, never file references.
					if (key === "values" && typeof value === "string") return JSON.parse(value)
					if (typeof value !== "object" || value === null || !("asset" in value)) return value
					const { asset: id } = asset.parse(value)
					owned.add(id)
					const text = readFileSync(join(files, id), "utf8")
					if (digest(text) !== id) throw Error("An attachment is damaged.")
					return text
				}),
			)
		: structuredClone(empty)
	let ownedTasks = new Set(state.items.filter((i) => i.kind === "task").map((i) => i.id))
	const save = function (next: State) {
		const used = new Set<string>()
		const work = new Set<string>()
		for (const item of next.items)
			if (item.kind === "task") {
				work.add(item.id)
				mkdirSync(join(tasks, item.id), { recursive: true, mode: 0o700 })
			}
		const content = JSON.stringify(next, (key, value: unknown) => {
			if (key === "values") return JSON.stringify(value)
			if (typeof value !== "string" || !value.startsWith("data:image/") || value.length < 128) return value
			const id = digest(value)
			const path = join(files, id)
			used.add(id)
			if (!existsSync(path)) {
				const temp = path + "." + crypto.randomUUID()
				writeFileSync(temp, value, { mode: 0o600, flush: true, flag: "wx" })
				renameSync(temp, path)
			}
			return { asset: id }
		})
		// Windows supports flushing the attachment file above, but not a directory fd.
		if (process.platform !== "win32") {
			const fd = openSync(files, "r")
			try {
				fsyncSync(fd)
			} finally {
				closeSync(fd)
			}
		}
		db.run("INSERT OR REPLACE INTO workspace VALUES (1,?)", [content])
		// Remove only files from the previous commit and only empty task folders.
		for (const file of owned)
			if (!used.has(file)) {
				try {
					rmSync(join(files, file))
				} catch {
					console.warn("Could not remove an old attachment.")
				}
			}
		for (const dir of ownedTasks)
			if (!work.has(dir)) {
				try {
					rmdirSync(join(tasks, dir))
				} catch {
					console.warn("Left a non-empty or missing task folder alone.")
				}
			}
		owned = used
		ownedTasks = work
	}
	return { state, save, close: () => db.close() }
}
