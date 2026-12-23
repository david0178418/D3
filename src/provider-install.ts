import { chmod, mkdir, rename, rm } from "node:fs/promises"
import { homedir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { brotliDecompress } from "node:zlib"
import { promisify } from "node:util"
import type { Cloud } from "./providers"

// Pin both the official distribution and its npm SHA-512 integrity value.
// Never execute package install scripts or resolve a helper from PATH.
const packages = {
	linux: {
		Claude: {
			url: "https://registry.npmjs.org/@anthropic-ai/claude-code-linux-x64/-/claude-code-linux-x64-2.1.357.tgz",
			hash: "J15D4dJr5UXTR8/wfz6nZYPaxizPnRlVGAeWnGrAhjxUjOzpt8tLeK41AXpTbH5XkxzvdhqcpxskewfLPh9kwg==",
		},
		Codex: {
			url: "https://registry.npmjs.org/@openai/codex/-/codex-0.180.0-linux-x64.tgz",
			hash: "J4NDVus5omTCK+onN+a8KFUcXmP2ddc3FB/FPikrGQfIU5eJyMZ/5gu5bvp49+9pbbvx2YwO6VDMqmT+arcyQg==",
		},
		Grok: {
			url: "https://registry.npmjs.org/@xai-official/grok-linux-x64/-/grok-linux-x64-1.0.116.tgz",
			hash: "8paGAxVrCWlR55W7hWKl+uMabl7Bm2xYzYaXfhyF1+mP8voIyXHtFFA78tYCivpu78TBcPdb9H1Lr1BSCzFD2Q==",
		},
	},
	win32: {
		Claude: {
			url: "https://registry.npmjs.org/@anthropic-ai/claude-code-win32-x64/-/claude-code-win32-x64-2.1.357.tgz",
			hash: "/Jf+46Z2miDNGQZzYuGNApikSv7ZmhOxAzMw2z102vpl7Sy7EyIG0AbV2ClhqY6zKRvdR5IbABqTHfih5ifYAg==",
		},
		Codex: {
			url: "https://registry.npmjs.org/@openai/codex/-/codex-0.180.0-win32-x64.tgz",
			hash: "d2lvL89PG2IqUOoF66EeGOUP9swhXcXDrjcEUqf0oEwa6jUWbGGpi6pnZWugr4UsqsHNcPgMlA5JnHINRH6g0Q==",
		},
		Grok: {
			url: "https://registry.npmjs.org/@xai-official/grok-win32-x64/-/grok-win32-x64-1.0.116.tgz",
			hash: "qZn3wngNubyUaeZa1+y1Bn/c3xCMEG/d38bCvhcp7l8jJwOAWLyUTj99Jv7LPBZ5k594ptCpjluh+1y7+ZkaDw==",
		},
	},
}
const windows = process.platform === "win32"
const root = resolve(process.env.D3_HOME ?? join(homedir(), ".local/share/d3"), "helpers")
const spec = function (provider: Cloud) {
	return packages[windows ? "win32" : "linux"][provider]
}

export const executable = function (provider: Cloud) {
	const version = spec(provider).url.slice(spec(provider).url.lastIndexOf("/") + 1, -4)
	return join(root, version, provider.toLowerCase() + (windows ? ".exe" : ""))
}

export const install = async function (provider: Cloud, signal: AbortSignal) {
	if (process.arch !== "x64" || (!windows && process.platform !== "linux"))
		throw Error("Online providers require x64 Linux or Windows.")
	const path = executable(provider)
	if (await Bun.file(path).exists()) return
	const { url, hash } = spec(provider)
	const response = await fetch(url, { signal, redirect: "error" })
	if (!response.ok) throw Error("Download failed.")
	const bytes = await response.bytes()
	if (Bun.CryptoHasher.hash("sha512", bytes, "base64") !== hash) throw Error("Download failed verification.")
	signal.throwIfAborted()
	const triple = windows ? "x86_64-pc-windows-msvc" : "x86_64-unknown-linux-musl"
	const member = {
		Codex: `package/vendor/${triple}/bin/codex${windows ? ".exe" : ""}`,
		Grok: `package/bin/grok${windows ? ".exe" : ""}.br`,
		Claude: `package/claude${windows ? ".exe" : ""}`,
	}[provider]
	const file = (await new Bun.Archive(bytes).files(member)).get(member)
	if (!file) throw Error("Missing provider helper.")
	const data = await file.bytes()
	const binary = provider === "Grok" ? await promisify(brotliDecompress)(data) : data
	signal.throwIfAborted()
	await mkdir(dirname(path), { recursive: true, mode: 0o700 })
	const temp = path + "." + crypto.randomUUID()
	try {
		await Bun.write(temp, binary)
		await chmod(temp, 0o700)
		await rename(temp, path)
	} finally {
		await rm(temp, { force: true })
	}
}
