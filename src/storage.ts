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
import { supported } from "./compatibility"
import { ownerReceiptSchema } from "./owner-protocol"
import { viewRefSchema } from "./resource-protocol"

export const digest = function (text: string) {
	return createHash("sha256").update(text).digest("hex")
}

const asset = z.object({ asset: z.string().regex(/^[a-f0-9]{64}$/) }).strict()
// Earlier workspaces have no format marker. Only open them if the entire
// saved state is still valid. Never replace an unreadable snapshot on startup.
const snapshot = stateSchema.strict().extend({ dataVersion: z.literal(supported.data.max).optional() })
const empty: State = {
	items: [],
	devices: [],
	shares: [],
	policy: {},
	presets: [],
	detailed: false,
}

export type OwnerCommit = { operation: string; digest: string; result: string }

// A single-writer desktop workspace. Write immutable attachments first, then
// atomically publish all references and metadata in one SQLite transaction.
export const storage = function (root: string, workspaceId?: string) {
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
		CREATE TABLE IF NOT EXISTS device_home(device TEXT PRIMARY KEY, selection TEXT NOT NULL) WITHOUT ROWID;
		CREATE TABLE IF NOT EXISTS replication(singleton INTEGER PRIMARY KEY CHECK(singleton=1), content TEXT NOT NULL);
	`)
	db.run("INSERT OR IGNORE INTO owner_identity VALUES(1,?)", [workspaceId ?? crypto.randomUUID()])
	const identity = db.query<{ id: string }, []>("SELECT id FROM owner_identity WHERE singleton=1").get()
	if (!identity || (workspaceId && identity.id !== workspaceId)) {
		db.close()
		throw Error("Workspace identity unavailable.")
	}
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
	const load = function (): State {
		if (!row) return structuredClone(empty)
		try {
			const stored: unknown = JSON.parse(row.content, (key, value: unknown) => {
				// Model-defined fields (including "asset") are data, never file references.
				if ((key === "values" || key === "records") && typeof value === "string") return JSON.parse(value)
				if (typeof value !== "object" || value === null || !("asset" in value)) return value
				const { asset: id } = asset.parse(value)
				owned.add(id)
				const text = readFileSync(join(files, id), "utf8")
				if (digest(text) !== id) throw Error("An attachment is damaged.")
				return text
			})
			const { dataVersion, ...state } = snapshot.parse(stored)
			return state
		} catch (error) {
			db.close()
			if (error instanceof z.ZodError || error instanceof SyntaxError)
				throw Error("Incompatible or damaged workspace. Keep this directory for the matching D3 version and use a fresh D3_HOME.")
			throw error
		}
	}
	const state = load()
	let ownedTasks = new Set(state.items.filter((i) => i.kind === "task").map((i) => i.id))
	let afterCommit: (() => void)[] | undefined
	const transaction = function <T>(fn: () => T): T {
		if (afterCommit) return fn()
		const callbacks: (() => void)[] = []
		afterCommit = callbacks
		try {
			const result = db.transaction(fn)()
			for (const callback of callbacks) callback()
			return result
		} finally {
			afterCommit = undefined
		}
	}
	const committed = function (fn: () => void) {
		if (afterCommit) afterCommit.push(fn)
		else fn()
	}
	const save = function (next: State, owner?: OwnerCommit) {
		const used = new Set<string>()
		const work = new Set<string>()
		for (const item of next.items)
			if (item.kind === "task") {
				work.add(item.id)
				mkdirSync(join(tasks, item.id), { recursive: true, mode: 0o700 })
			}
		const content = JSON.stringify({ ...next, dataVersion: supported.data.max }, (key, value: unknown) => {
			// Seed records in a pending revision may also have an ordinary field called asset.
			if (key === "values" || key === "records") return JSON.stringify(value)
			if (typeof value !== "string" || key !== "url" || !value.startsWith("data:")) return value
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
		committed(() => {
			checkpoint = nextCheckpoint
			retire(used, work)
		})
	}
	const retire = function (used: Set<string>, work: Set<string>) {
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
		transaction, committed,
		readPeer(): unknown {
			const row = db.query<{ content: string }, []>("SELECT content FROM replication").get()
			return row ? JSON.parse(row.content) : undefined
		},
		writePeer(value: unknown) {
			db.run("INSERT OR REPLACE INTO replication VALUES(1,?)", [JSON.stringify(value)])
		},
		home(device: string, seed?: State["home"]) {
			if (seed) db.run("INSERT OR IGNORE INTO device_home VALUES(?,?)", [device, JSON.stringify(seed)])
			const row = db.query<{ selection: string }, [string]>("SELECT selection FROM device_home WHERE device=?").get(device)
			return row && viewRefSchema.parse(JSON.parse(row.selection))
		},
		setHome(device: string, home: NonNullable<State["home"]>) {
			db.run("INSERT OR REPLACE INTO device_home VALUES(?,?)", [device, JSON.stringify(home)])
		},
		history() {
			return {
				checkpoints: db.query<{ id: string }, []>("SELECT id FROM owner_checkpoints").all().map(row => row.id),
				receipts: db.query<OwnerCommit, []>("SELECT * FROM owner_receipts").all(),
			}
		},
		mergeHistory(history: { checkpoints: string[]; receipts: OwnerCommit[] }) {
			transaction(() => {
				const add = db.query("INSERT OR IGNORE INTO owner_checkpoints VALUES(?)")
				for (const id of history.checkpoints) add.run(id)
				for (const item of history.receipts) {
					const prior = receipt.get(item.operation)
					if (!prior) {
						db.run("INSERT INTO owner_receipts VALUES(?,?,?)", [item.operation, item.digest, item.result])
						continue
					}
					if (prior.digest !== item.digest) throw Error("Different changes used the same operation ID.")
					if (prior.result === item.result) continue
					// A retry may have committed against a different independent row
					// revision. Confirm delivery but don't rebase later edits onto
					// either host's version. The canonical result absorbs old retries.
					const a = ownerReceiptSchema.parse(JSON.parse(prior.result))
					const b = ownerReceiptSchema.parse(JSON.parse(item.result))
					if (a.row && b.row && a.row.id !== b.row.id) throw Error("Conflicting record acknowledgement.")
					const result = JSON.stringify({ upstream: !!(a.upstream || b.upstream) })
					db.run("UPDATE owner_receipts SET result=? WHERE operation=?", [result, item.operation])
				}
			})
		},
		workspaceId: identity.id,
		submissions: submissions(db),
		get checkpoint() { return checkpoint },
		recognizes: (id: string) => !!hasCheckpoint.get(id),
		receipt: (operation: string) => receipt.get(operation),
	}
}
