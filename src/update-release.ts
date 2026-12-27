import { createHash, verify } from "node:crypto"
import { createReadStream } from "node:fs"
import { open, rename, rm } from "node:fs/promises"
import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { join } from "node:path"
import { z } from "zod"
import { version } from "../package.json"
import releaseKey from "../packaging/update-public-key.json"

// Pin the release public key here before distributing update-enabled builds.
// Never take a key, update origin or filename from a release or the renderer.
const releasePublicKey = z.string().nullable().parse(releaseKey.ed25519)
const project = "david0178418/D3"
const latestRelease = "https://api.github.com/repos/" + project + "/releases/latest"
export const artifact = process.platform === "win32" ? "D3-windows-x64.exe" : "D3-linux-x64.AppImage"
const tag = z.string().regex(/^(0|[1-9]\d{0,4})\.(0|[1-9]\d{0,4})\.(0|[1-9]\d{0,4})$/)
	.refine(value => value.split(".").every(n => Number(n) <= 65535))
const asset = z.object({
	name: z.string(),
	state: z.string(),
	size: z.int().positive(),
	digest: z.string().nullable().optional(),
})
const release = z.object({
	tag_name: tag,
	draft: z.literal(false),
	prerelease: z.literal(false),
	assets: z.array(asset),
})
export const packageInfo = z.object({
	version: tag,
	size: z.int().positive().max(1024 ** 3),
	sha256: z.string().regex(/^[0-9a-f]{64}$/),
	signature: z.string().regex(/^[0-9a-f]{128}$/),
})
export type PackageInfo = z.infer<typeof packageInfo>
export class UpdateError extends Error {}

export const nextRelease = function (data: unknown, current: string) {
	const remote = release.parse(data)
	const local = tag.parse(current).split(".").map(Number)
	const difference = remote.tag_name.split(".").map((v, i) => Number(v) - (local[i] ?? 0)).find(n => n !== 0)
	if (!difference || difference < 0) return
	return remote
}

export const authenticate = function (info: PackageInfo, key = releasePublicKey) {
	if (!key) throw new UpdateError("This build has no release verification key. Install a trusted build manually.")
	const message = ["D3", info.version, artifact, info.size, info.sha256, ""].join("\n")
	if (!verify(null, Buffer.from(message), key, Buffer.from(info.signature, "hex")))
		throw new UpdateError("Update signature rejected. The installed version is unchanged.")
}

const get = async function (url: string, signal: AbortSignal) {
	const response = await fetch(url, {
		signal, headers: { "User-Agent": "D3/" + version },
		redirect: url === latestRelease ? "error" : "follow",
	})
	if (url === latestRelease && response.status === 404)
		throw new UpdateError("No published D3 release is available yet. You can keep using this version.")
	if (!response.ok || !response.body || new URL(response.url).protocol !== "https:")
		throw new UpdateError("Could not retrieve the release. Check your connection and try again.")
	return response
}

export const findUpdate = async function (signal: AbortSignal, launcher: string) {
	const api = await get(latestRelease, signal)
	const remote = nextRelease(await api.json(), version)
	if (!remote) return
	const file = remote.assets.find(item => item.name === artifact && item.state === "uploaded")
	const signature = remote.assets.find(item => item.name === artifact + ".sig" && item.state === "uploaded")
	if (!file?.digest?.startsWith("sha256:") || signature?.size !== 64)
		throw new UpdateError("No signed update for this platform. The installed version is unchanged.")
	const url = "https://github.com/" + project + "/releases/download/" + remote.tag_name + "/" + artifact
	const bytes = await (await get(url + ".sig", signal)).arrayBuffer()
	const info = packageInfo.parse({
		version: remote.tag_name, size: file.size, sha256: file.digest.slice(7), signature: Buffer.from(bytes).toString("hex"),
	})
	authenticate(info)
	// A detached signature cannot upgrade an unsigned Windows installation.
	// Check before downloading the portable executable on every automatic retry.
	if (process.platform === "win32") await verifyPublisher(launcher)
	return { info, url }
}

// Stream into a private, non-executable file. Never expose a partial download
// as a candidate, including when a connection drops without a stream error.
export const stagePackage = async function (response: Response, directory: string, info: PackageInfo) {
	if (!response.ok || !response.body) throw new UpdateError("Download failed.")
	const partial = join(directory, "downloading")
	const path = join(directory, artifact)
	const hash = createHash("sha256")
	let size = 0
	const file = await open(partial, "wx", 0o600)
	try {
		try {
			for await (const chunk of response.body) {
				size += chunk.byteLength
				if (size > info.size) throw new UpdateError("Download size exceeds the signed package size.")
				hash.update(chunk)
				await file.writeFile(chunk)
			}
			if (size !== info.size || hash.digest("hex") !== info.sha256)
				throw new UpdateError("Incomplete or damaged download. The installed version is unchanged.")
			await file.sync()
		} finally {
			await file.close()
		}
		await rename(partial, path)
		return path
	} catch (error) {
		await rm(partial, { force: true })
		throw error
	}
}

export const downloadUpdate = async function (url: string, directory: string, info: PackageInfo, signal: AbortSignal) {
	return stagePackage(await get(url, signal), directory, info)
}

export const verifyPackage = async function (path: string, launcher: string, info: PackageInfo) {
	authenticate(info)
	const hash = createHash("sha256")
	for await (const bytes of createReadStream(path)) hash.update(bytes)
	if (hash.digest("hex") !== info.sha256) throw new UpdateError("The downloaded update changed. Check again.")
	if (process.platform === "win32") await verifyPublisher(launcher, path)
}

const verifyPublisher = async function (launcher: string, candidate?: string) {
	// #4: do not allow an unsigned launcher or an unexpected publisher.
	const script = [
		"$ErrorActionPreference='Stop'",
		"$old=Get-AuthenticodeSignature -LiteralPath $env:D3_INSTALLED",
		"if ($old.Status -ne 'Valid') { exit 1 }",
		...(candidate === undefined ? [] : [
			"$new=Get-AuthenticodeSignature -LiteralPath $env:D3_CANDIDATE",
			"if ($new.Status -ne 'Valid' -or $old.SignerCertificate.Subject -cne $new.SignerCertificate.Subject) { exit 1 }",
		]),
	].join("\n")
	const system = process.env.SystemRoot
	if (!system) throw new UpdateError("Windows signature verification unavailable.")
	try {
		await promisify(execFile)(join(system, "System32/WindowsPowerShell/v1.0/powershell.exe"),
			["-NoProfile", "-NonInteractive", "-Command", script], {
				windowsHide: true, timeout: 30000, env: { ...process.env, D3_INSTALLED: launcher, D3_CANDIDATE: candidate },
			})
	} catch {
		if (candidate === undefined)
			throw new UpdateError("A newer D3 is available. Windows could not verify this installation’s publisher. Download and install the new version manually.")
		throw new UpdateError("Windows could not verify both launchers and their publisher. Install a signed build manually.")
	}
}
