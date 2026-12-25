import { expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { storage } from "../src/storage"

test("a delayed request cannot start after a status check, duplicate reply loss or desktop restart", () => {
	const dir = mkdtempSync(join(tmpdir(), "d3-submission-"))
	const device = crypto.randomUUID()
	const task = crypto.randomUUID()
	const delayed = crypto.randomUUID()
	const completed = crypto.randomUUID()
	const interrupted = crypto.randomUUID()
	let host = storage(dir)
	try {
		expect(host.submissions.check(delayed, device).status).toBe("not received")
		const request = host.submissions.begin(completed, device)
		request.attach(task)
		request.finish("finished")
		host.submissions.begin(interrupted, device)
		expect(host.submissions.check(interrupted, device).status).toBe("working")
		host.close()
		host = storage(dir)
		expect(host.submissions.check(completed, device)).toEqual({ task, status: "finished" })
		expect(host.submissions.check(interrupted, device).status).toBe("interrupted")
		expect(() => host.submissions.check(completed, crypto.randomUUID())).toThrow("different device")
		for (const id of [delayed, completed, interrupted])
			expect(() => host.submissions.begin(id, device)).toThrow("already checked or submitted")
	} finally {
		host.close()
		rmSync(dir, { recursive: true, force: true })
	}
})
