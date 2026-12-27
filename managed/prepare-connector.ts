import { createHash } from "node:crypto"
import { mkdir, rename, writeFile } from "node:fs/promises"
import { resolve } from "node:path"

// Pins from the upstream release. Review binary hashes and license together
// when upgrading. This is an explicit packaging step, never an app download.
const version = "2026.12.2"
const windows = process.argv[2] === "windows"
if (!windows && process.argv[2] !== "linux") throw Error("Choose linux or windows.")
const file = windows ? "cloudflared-windows-amd64.exe" : "cloudflared-linux-amd64"
const expected = windows ? "6957105acaf646bd45a85f651057bde93738a7124dc41d6324f8abfe530a7264"
	: "758796d8fdea3c095a6899865e50a7a80b99d12d63a6e0e881ac14dcb1da51c2"
const url = "https://github.com/cloudflare/cloudflared/releases/download/" + version + "/" + file
const response = await fetch(url, { signal: AbortSignal.timeout(120000) })
if (!response.ok) throw Error("cloudflared download failed.")
const content = new Uint8Array(await response.arrayBuffer())
if (createHash("sha256").update(content).digest("hex") !== expected) throw Error("Unexpected cloudflared binary.")
const dir = resolve(import.meta.dir, "../build/connectors", version)
await mkdir(dir, { recursive: true })
const target = resolve(dir, file)
const temporary = target + "." + crypto.randomUUID()
await writeFile(temporary, content, { mode: 0o755, flag: "wx", flush: true })
await rename(temporary, target)
console.log(target)
