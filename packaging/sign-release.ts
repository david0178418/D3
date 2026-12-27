import { createHash, createPrivateKey, createPublicKey, sign, verify } from "node:crypto"
import { createReadStream } from "node:fs"
import { readFile, writeFile } from "node:fs/promises"
import manifest from "../package.json" with { type: "json" }
import pinned from "./update-public-key.json" with { type: "json" }

// No dependency install, build scripts or execution of downloaded packages in
// the signing job. Sign only the two exact filenames accepted by the updater.
const mode = process.argv[2]
if (mode !== "sign" && mode !== "verify") throw Error("Expected sign or verify.")
if (process.env.GITHUB_REF_TYPE !== "tag" || process.env.GITHUB_REF_NAME !== manifest.version)
	throw Error("Expected the release tag to match package.json.")
if (!pinned.ed25519) throw Error("Missing public release key.")
const publicKey = createPublicKey(pinned.ed25519)
if (publicKey.asymmetricKeyType !== "ed25519") throw Error("Expected an Ed25519 release key.")

const signingKey = function () {
	const pem = process.env.D3_UPDATE_PRIVATE_KEY
	if (!pem) throw Error("Missing D3_UPDATE_PRIVATE_KEY.")
	const key = createPrivateKey(pem)
	if (key.asymmetricKeyType !== "ed25519" || !createPublicKey(key).equals(publicKey))
		throw Error("Release key does not match the desktop trust anchor.")
	return key
}
const key = mode === "sign" ? signingKey() : undefined
for (const name of ["D3-linux-x64.AppImage", "D3-windows-x64.exe"]) {
	const file = "dist/" + name
	const hash = createHash("sha256")
	let size = 0
	for await (const chunk of createReadStream(file)) {
		size += chunk.byteLength
		if (size > 1024 ** 3) throw Error(name + " exceeds the update size limit.")
		hash.update(chunk)
	}
	if (!size) throw Error("Empty package " + name)
	const digest = hash.digest("hex")
	const message = Buffer.from(["D3", manifest.version, name, size, digest, ""].join("\n"))
	if (key) await writeFile(file + ".sig", sign(null, message, key), { flag: "wx" })
	const signature = await readFile(file + ".sig")
	if (signature.length !== 64 || !verify(null, message, publicKey, signature))
		throw Error("Invalid signature for " + name)
	console.log(name, size, digest)
}
