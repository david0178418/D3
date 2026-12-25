import { submissions } from "./submissions"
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

export type OwnerCommit = { operation: string; digest: string; result: string }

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
	// Keep identity and acknowledgement history out of workspace exports.
	// Checkpoints are append-only so an old backup cannot recognize a later
	// snapshot. Never expire an operation while a browser could still retry it.
	db.exec(`
		CREATE TABLE IF NOT EXISTS owner_identity(singleton INTEGER PRIMARY KEY CHECK(singleton=1), id TEXT NOT NULL);
		CREATE TABLE IF NOT EXISTS owner_checkpoints(id TEXT PRIMARY KEY) WITHOUT ROWID;
		CREATE TABLE IF NOT EXISTS owner_receipts(operation TEXT PRIMARY KEY, digest TEXT NOT NULL, result TEXT NOT NULL) WITHOUT ROWID;
	`)
	db.run("INSERT OR IGNORE INTO owner_identity VALUES(1,?)", [crypto.randomUUID()])
	const identity = db.query<{ id: string }, []>("SELECT id FROM owner_identity WHERE singleton=1").get()
	if (!identity) throw Error("Workspace identity unavailable.")
	const hasCheckpoint = db.query<{ id: string }, [string]>("SELECT id FROM owner_checkpoints WHERE id=?")
	const receipt = db.query<OwnerCommit, [string]>("SELECT * FROM owner_receipts WHERE operation=?")
	let checkpoint = ""
	const publish = db.transaction((content: string, next: string, owner?: OwnerCommit) => {
		db.run("INSERT OR REPLACE INTO workspace VALUES (1,?)", [content])
		db.run("INSERT INTO owner_checkpoints VALUES (?)", [next])
		if (owner) db.run("INSERT INTO owner_receipts VALUES (?,?,?)", [owner.operation, owner.digest, owner.result])
	})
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
	const save = function (next: State, owner?: OwnerCommit) {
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
		const nextCheckpoint = crypto.randomUUID()
		publish(content, nextCheckpoint, owner)
		checkpoint = nextCheckpoint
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
	return {
		state, save, close: () => db.close(),
		workspaceId: identity.id,
		submissions: submissions(db),
		get checkpoint() { return checkpoint },
		recognizes: (id: string) => !!hasCheckpoint.get(id),
		receipt: (operation: string) => receipt.get(operation),
	}
}
