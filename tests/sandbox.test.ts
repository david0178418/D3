import { expect, test } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { runPython, sandboxStatus } from "../src/sandbox"

const enabled = (await sandboxStatus()).includes("enabled")

test.if(!enabled)("an unavailable sandbox never falls back to host Python", async () => {
	await expect(runPython("print(42)")).rejects.toThrow("disabled")
})

test.if(enabled)(
	"Python can create scratch files but cannot see host data, open sockets or fork",
	async () => {
		const dir = mkdtempSync(join(tmpdir(), "d3-test-"))
		const secret = join(dir, "private.txt")
		writeFileSync(secret, "other workspace")
		const key = `D3_TEST_${crypto.randomUUID()}`
		process.env[key] = "private"
		try {
			const output = await runPython(`
import os, socket
assert not os.path.exists(${JSON.stringify(secret)})
assert not os.path.exists("/proc") and not os.path.exists("/etc")
assert ${JSON.stringify(key)} not in os.environ
for operation in [socket.socket, os.fork]:
    try:
        operation()
    except PermissionError:
        continue
    raise RuntimeError("allowed")
with open("value.txt", "w") as f:
    f.write("42")
print(open("value.txt").read())
`)
			expect(output).toBe("42")
			expect(await runPython("import os; print(os.path.exists('value.txt'))")).toBe("False")
		} finally {
			delete process.env[key]
			rmSync(dir, { recursive: true, force: true })
		}
	},
)

test.if(enabled)("resource violations never publish a partial result", async () => {
	for (const program of [
		"print('x' * 200000)",
		"print('partial'); bytearray(256 * 1024 * 1024)",
		"print('partial'); open('large', 'wb').write(bytes(2 * 1024 * 1024))",
	]) {
		await expect(runPython(program)).rejects.toThrow("limit")
	}
})
