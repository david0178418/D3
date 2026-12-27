import { expect, test } from "bun:test"
import { createHash, generateKeyPairSync } from "node:crypto"
import { copyFileSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { allowRestart, loadPreferences } from "../src/update-host"
import { replaceAndStart } from "../src/update-install"
import { authenticate, nextRelease, stagePackage } from "../src/update-release"

const payload = "complete test payload"
const info = {
	version: "1.10.0",
	size: payload.length,
	sha256: createHash("sha256").update(payload).digest("hex"),
	signature: "00".repeat(64),
}

test("interrupted, oversized and corrupted updates leave a previously staged file untouched", async () => {
	const directory = mkdtempSync(join(tmpdir(), "d3-stage-"))
	try {
		const path = await stagePackage(new Response(payload), directory, info)
		const existing = readdirSync(directory)
		const interrupted = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(new TextEncoder().encode("partial"))
			},
			pull(controller) {
				controller.error(Error("Lost network"))
			},
		})
		for (const invalid of [interrupted, payload.slice(1), payload + "!", payload.toUpperCase()]) {
			await expect(stagePackage(new Response(invalid), directory, info)).rejects.toThrow()
			expect(readdirSync(directory)).toEqual(existing)
			expect(readFileSync(path, "utf8")).toBe(payload)
		}
	} finally {
		rmSync(directory, { recursive: true, force: true })
	}
})

test("a matching digest alone never authorizes a package, downgrade or preview", () => {
	const { publicKey } = generateKeyPairSync("ed25519")
	expect(() => authenticate(info, null)).toThrow("verification key")
	expect(() => authenticate(info, publicKey.export({ type: "spki", format: "pem" }).toString())).toThrow("signature rejected")
	const latest = { tag_name: info.version, prerelease: false, draft: false, assets: [] }
	expect(nextRelease(latest, "1.9.0")?.tag_name).toBe("1.10.0")
	expect(nextRelease(latest, "1.10.0")).toBeUndefined()
	expect(nextRelease(latest, "2.0.0")).toBeUndefined()
	expect(() => nextRelease({ ...latest, prerelease: true }, "1.9.0")).toThrow()
	expect(() => nextRelease({ ...latest, tag_name: "1.10.0/other" }, "1.9.0")).toThrow()
})

test("a failed restart restores the original executable at the original location", async () => {
	const directory = mkdtempSync(join(tmpdir(), "d3-launch-"))
	const launcher = join(directory, "D3")
	const previous = join(directory, "backup")
	const candidate = join(directory, "candidate")
	try {
		writeFileSync(launcher, "original")
		copyFileSync(launcher, previous)
		writeFileSync(candidate, "new")
		await expect(replaceAndStart(candidate, launcher, previous, async function () {
			expect(readFileSync(launcher, "utf8")).toBe("new")
			throw Error("Early exit")
		})).rejects.toThrow("Early exit")
		expect(readFileSync(launcher, "utf8")).toBe("original")
	} finally {
		rmSync(directory, { recursive: true, force: true })
	}
})

test("saved overrides and postponement survive restart, and Install now cannot interrupt active work", () => {
	const root = mkdtempSync(join(tmpdir(), "d3-prefs-"))
	try {
		const store = loadPreferences(root)
		const defaults = store.read()
		const now = 500_000
		expect(allowRestart(defaults, false, false, false, 0, now)).toBe(true)
		expect(allowRestart(defaults, false, false, true, 0, now)).toBe(false)
		expect(allowRestart(defaults, false, false, false, now - 1000, now)).toBe(false)
		expect(allowRestart(defaults, false, true, false, 0, now)).toBe(false)
		store.write({ ...defaults, tray: false, login: false, postponed: now + 1 })
		const saved = loadPreferences(root).read()
		expect(saved.tray).toBe(false)
		expect(saved.login).toBe(false)
		expect(allowRestart(saved, false, false, false, 0, now)).toBe(false)
		expect(allowRestart(saved, false, false, false, 0, now + 1)).toBe(true)
		expect(allowRestart({ ...saved, automatic: false }, false, false, false, 0, now + 1)).toBe(false)
		expect(allowRestart(saved, true, true, true, 0, now)).toBe(false)
		expect(allowRestart(saved, true, false, true, 0, now)).toBe(true)
	} finally {
		rmSync(root, { recursive: true, force: true })
	}
})
