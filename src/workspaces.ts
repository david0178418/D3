import { Database } from "bun:sqlite"
import { mkdirSync, rmSync } from "node:fs"
import { join } from "node:path"
import { z } from "zod"
import { Denied } from "./bindings"
import { stateSchema, type State } from "./shared"
import { storage } from "./storage"

const nameSchema = z.string().trim().min(1).max(80)
type Entry = { id: string; name: string; folder: string }
type Workspace = { id: string; name: string; busy: boolean; close(): void }
export type Store = ReturnType<typeof storage>
export const workspaceCommand = z.discriminatedUnion("op", [
	z.strictObject({ op: z.literal("create"), name: nameSchema }),
	z.strictObject({ op: z.literal("rename"), id: z.uuid(), name: nameSchema }),
	z.strictObject({ op: z.literal("select"), id: z.uuid() }),
])

// The catalogue is local to this installation. Folder names never come from
// peers. The original root store stays in place, including pre-phase data.
export const workspaces = function <T extends Workspace>(
	root: string, open: (store: Store, name: string, desktopId: string, initial?: State) => T,
) {
	mkdirSync(root, { recursive: true, mode: 0o700 })
	const db = new Database(join(root, "desktop.sqlite"), { create: true, strict: true })
	db.exec(`PRAGMA locking_mode=EXCLUSIVE; PRAGMA synchronous=FULL; PRAGMA secure_delete=ON;
		CREATE TABLE IF NOT EXISTS installation(id TEXT PRIMARY KEY);
		CREATE TABLE IF NOT EXISTS catalogue(id TEXT PRIMARY KEY, name TEXT NOT NULL, folder TEXT NOT NULL UNIQUE);
		CREATE TABLE IF NOT EXISTS selected(device TEXT PRIMARY KEY, workspace TEXT NOT NULL);`)
	const desktopId = db.query<{id: string}, []>("SELECT id FROM installation").get()?.id ?? crypto.randomUUID()
	db.run("INSERT OR IGNORE INTO installation VALUES(?)", [desktopId])
	const entries = new Map<string, T>()
	const list = () => [...entries.values()]
	const index = () => list().map(({ id, name }) => ({ id, name }))
	const find = function (id: string) {
		const workspace = entries.get(id)
		if (!workspace) throw new Denied("This desktop no longer has that workspace. Choose another workspace.")
		return workspace
	}
	const current = function (device = desktopId) {
		const previous = db.query<{workspace: string}, [string]>("SELECT workspace FROM selected WHERE device=?").get(device)
		const match = previous && entries.get(previous.workspace)
		const workspace = match || list()[0]
		if (!workspace) throw new Denied("No local workspace is available.")
		return workspace
	}
	const select = function (device: string, id: string) {
		find(id)
		db.run("INSERT OR REPLACE INTO selected VALUES(?,?)", [device, id])
	}
	const directory = (folder: string) => folder ? join(root, "replicas", z.uuid().parse(folder)) : root
	const load = function (entry: Entry, store: Store, seed?: State) {
		try {
			const workspace = open(store, entry.name, desktopId, seed)
			db.run("INSERT OR IGNORE INTO catalogue VALUES(?,?,?)", [entry.id, entry.name, entry.folder])
			entries.set(entry.id, workspace)
			return workspace
		} catch (error) {
			store.close()
			throw error
		}
	}
	const rows = db.query<Entry, []>("SELECT * FROM catalogue ORDER BY rowid").all()
	if (!rows.length) {
		const store = storage(root)
		load({ id: store.workspaceId, name: "My workspace", folder: "" }, store)
	}
	for (const entry of rows) load(entry, storage(directory(entry.folder), entry.id))
	const add = function (id: string, name: string, seed?: State, bootstrap?: { peer: unknown; history: ReturnType<Store["history"]> }) {
		const folder = crypto.randomUUID()
		z.uuid().parse(id)
		if (entries.has(id)) throw new Denied("This workspace is already here.")
		const entry = { id, name: nameSchema.parse(name), folder }
		const store = storage(directory(folder), id)
		if (bootstrap) {
			try {
				store.mergeHistory(bootstrap.history)
				store.writePeer(bootstrap.peer)
			} catch (error) {
				store.close()
				throw error
			}
		}
		return load(entry, store, seed)
	}
	const remove = function (id: string) {
		const workspace = find(id)
		if (entries.size <= 1 || workspace.busy) throw new Denied("Keep one workspace and finish active work first.")
		const row = db.query<Entry, [string]>("SELECT * FROM catalogue WHERE id=?").get(id)
		if (!row) throw new Denied("Unknown workspace.")
		db.transaction(() => {
			db.run("DELETE FROM catalogue WHERE id=?", [id])
			db.run("DELETE FROM selected WHERE workspace=?", [id])
		})()
		entries.delete(id)
		workspace.close()
		// The original D3_HOME also contains the installation and unrelated
		// user files. Only remove folders created exclusively for replicas.
		if (row.folder) rmSync(directory(row.folder), { recursive: true, force: true })
	}
	return {
		db, desktopId, list, index, add, remove, find, current, select,
		rename(id: string, name: string) {
			const workspace = find(id)
			db.run("UPDATE catalogue SET name=? WHERE id=?", [nameSchema.parse(name), id])
			workspace.name = name
		},
		close() {
			for (const entry of list()) entry.close()
			db.close()
		},
	}
}

export const ownerDevices = function (db: Database, changed: () => void) {
	db.exec("CREATE TABLE IF NOT EXISTS owner_devices(singleton INTEGER PRIMARY KEY CHECK(singleton=1), content TEXT NOT NULL)")
	// Device approval belongs to this installation, including when the
	// workspace that issued the invitation is later removed or detached.
	const stored = db.query<{ content: string }, []>("SELECT content FROM owner_devices").get()
	let devices = stored ? stateSchema.shape.devices.parse(JSON.parse(stored.content)) : []
	const update = function <R>(change: (draft: Pick<State, "devices">) => R) {
		const draft = { devices: structuredClone(devices) }
		const result = change(draft)
		db.run("INSERT OR REPLACE INTO owner_devices VALUES(1,?)", [JSON.stringify(draft.devices)])
		devices = draft.devices
		changed()
		return result
	}
	return { get devices() { return devices }, update }
}
