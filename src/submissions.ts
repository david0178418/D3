import type { Database } from "bun:sqlite"
import { Denied } from "./bindings"

// Reserve the ID before launching inference, including transient queries.
// Keep no prompt, provider credentials or response body in this ledger.
export const submissions = function (db: Database) {
	db.exec(`
		CREATE TABLE IF NOT EXISTS model_submissions(
			id TEXT PRIMARY KEY, device TEXT NOT NULL, status TEXT NOT NULL, task TEXT
		) WITHOUT ROWID;
		UPDATE model_submissions SET status='interrupted' WHERE status='working';
	`)
	const find = db.query<{ status: string; task: string | null }, [string, string]>(
		"SELECT status, task FROM model_submissions WHERE id=? AND device=?",
	)
	const reserve = db.query("INSERT OR IGNORE INTO model_submissions(id,device,status) VALUES(?,?,?)")
	return {
		begin(id: string, device: string) {
			if (!reserve.run(id, device, "working").changes)
				throw new Denied("Request already checked or submitted. Check the desktop before sending again.")
			return {
				attach(task: string) {
					db.run("UPDATE model_submissions SET task=? WHERE id=?", [task, id])
				},
				finish(status: "finished" | "failed" | "interrupted") {
					db.run("UPDATE model_submissions SET status=? WHERE id=?", [status, id])
				},
			}
		},
		check(id: string, device: string) {
			// A status check can arrive before a delayed POST. Seal that ID so
			// the old request cannot start after the user approves a new one.
			reserve.run(id, device, "not received")
			const row = find.get(id, device)
			if (!row) throw new Denied("Request belongs to a different device.")
			return row
		},
	}
}
