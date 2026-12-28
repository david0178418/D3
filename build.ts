import { isolationHeaders } from "./src/isolation"
import { createHash } from "node:crypto"
import { $ } from "bun"
import { copyFile, mkdir, rm } from "node:fs/promises"
import { dependencies, devDependencies, version, name } from "./package.json"

// Windows stores each numeric version component in a 16-bit word.
if (process.env.GITHUB_REF_TYPE === "tag") {
	const tag = process.env.GITHUB_REF_NAME
	const parts = version.split(".")
	if (tag !== version || parts.length !== 3 || !parts.every(part => /^(0|[1-9]\d*)$/.test(part) && Number(part) <= 65535)) {
		throw new Error(`Expected a MAJOR.MINOR.PATCH tag matching package.json (${version}), received ${tag}`)
	}
}

// Only the public HTTPS origin may be baked into a managed desktop build.
// Keep both local development and unconfigured packages account-free.
const managedOrigin = process.env.D3_COMPANION_ORIGIN ?? ""
if (managedOrigin && (!managedOrigin.startsWith("https://") || URL.parse(managedOrigin)?.origin !== managedOrigin))
	throw Error("D3_COMPANION_ORIGIN must be an HTTPS origin without a trailing slash.")
const releaseDesktop = process.env.GITHUB_REF_TYPE === "tag" && (process.argv.includes("--validate-tag") || process.argv.includes("--desktop"))
if (releaseDesktop && !managedOrigin) throw Error("A release requires D3_COMPANION_ORIGIN.")
if (process.argv.includes("--validate-tag")) process.exit(0)

const assets = ["index.html", "manifest.webmanifest", "icon-192.png", "icon-512.png"]
const frame = ["frame.css", "frame.html"]
const styles = ["main", "home", "compose", "work", "sharing", "templates"]
const output = "dist/public"

await mkdir(output, { recursive: true })
for (const file of assets) await copyFile(`public/${file}`, `${output}/${file}`)
const css = await Promise.all(styles.map(name => Bun.file(`src/client/${name}.css`).text()))
await Bun.write(`${output}/main.css`, css.join("\n"))
for (const file of frame) await copyFile(`src/client/${file}`, `${output}/${file}`)

// React DOM also ships Scheduler. Preserve the installed notices, including
// the separate terms for icons derived from Feather.
const notices = await Promise.all(
	[...Object.keys(dependencies), "scheduler", "@statsig/js-client"].map(async (name) => {
		const file = name === "@cursor/sdk" || name === "jose" ? "LICENSE.md" : "LICENSE"
		const text = await Bun.file(`node_modules/${name}/${file}`).text()
		return `${name}\n\n${text}`
	}),
)
const project = await Promise.all(["LICENSE", "TRADEMARKS.md"].map((file) => Bun.file(file).text()))
await Bun.write(`${output}/notices.txt`, [...project, ...notices].join("\n\n"))

await Bun.build({
	entrypoints: ["src/client/main.tsx", "src/client/frame.tsx"],
	target: "browser",
	format: "iife",
	outdir: output,
	minify: true,
	env: "disable",
	define: { "process.env.NODE_ENV": '"production"' },
	banner: "/*! Third-party notices in /notices.txt */",
})

// Bundle the isolated bootstrap into a single static document so even its
// initial script load does not need an exception to the network policy.
const { outputs: [bootstrap] } = await Bun.build({
	entrypoints: ["src/client/app.frame.ts"],
	target: "browser",
	format: "iife",
	minify: true,
	env: "disable",
})
if (!bootstrap) throw Error("Missing isolated view bootstrap")
const script = (await bootstrap.text()).replace(/<\/script/gi, "<\\/script")
await Bun.write(`${output}/isolated.html`, `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>body { margin: 0; display: flow-root; font: 15px/1.5 system-ui, sans-serif; color: #193434 }</style>
</head><body><script>${script}</script></body></html>`)

// React may emit a literal closing tag. Escape before hashing so that
// the inline offline editor and its CSP hash agree across Bun versions.
const editorPath = `${output}/frame.js`
const editor = await Bun.file(editorPath).text()
await Bun.write(editorPath, editor.replace(/<\/script/gi, "<\\/script"))

const shellFiles = [...assets, ...frame, "main.css", "main.js", "frame.js", "isolated.html", "notices.txt"]
const companion = "dist/companion"
await mkdir(companion, { recursive: true })
for (const file of shellFiles) {
	if (file === "index.html") {
		const page = await Bun.file(output + "/index.html").text()
		await Bun.write(companion + "/index.html", page.replace("<head>",
			`<head><meta name="d3-companion" content="hosted"><meta name="d3-version" content="${version}">`))
	} else await copyFile(output + "/" + file, companion + "/" + file)
}
for (const directory of [output, companion]) {
	const hashes = await Promise.all(shellFiles.map(async function (name) {
		const content = await Bun.file(`${directory}/${name}`).arrayBuffer()
		return ["/" + name, "sha256-" + createHash("sha256").update(new Uint8Array(content)).digest("base64")]
	}))
	const worker = "const isolation = " + JSON.stringify(isolationHeaders) + "\nconst assets = " + JSON.stringify(Object.fromEntries(hashes)) + "\n" +
		await Bun.file("public/worker.js").text()
	const cacheId = createHash("sha256").update(worker).digest("hex")
	await Bun.write(`${directory}/worker.js`, `const shell = "d3-shell-${cacheId}"\n${worker}`)
}

if (process.argv.includes("--desktop") || process.argv.includes("--start")) {
	await rm("dist/app", { recursive: true, force: true })
	await Bun.write("dist/app/package.json", JSON.stringify({
		name, version, main: "main.cjs", description: "D3 personal workspace", author: "D3 contributors",
	}))
	await $`bun build --target node --format cjs --external electron src/desktop.ts --outfile dist/app/main.cjs`
	// Include the relinkable program alongside the matching runtime notices.
	const companionDefault = "D3_PACKAGED_COMPANION=" + JSON.stringify(managedOrigin)
	await $`bun build --target bun --define ${companionDefault} src/update-entry.ts --outfile dist/server.js`
	const targets = process.platform === "win32" || process.argv.includes("--windows-only") ? ["win"] : process.argv.includes("--windows") ? ["linux", "win"] : ["linux"]
	for (const platform of targets) {
		const windows = platform === "win"
		const host = windows ? "d3-host.exe" : "d3-host"
		const target = windows ? "bun-windows-x64-v1.4.1" : "bun-linux-x64-v1.4.1"
		await $`bun build --compile --target ${target} --no-compile-autoload-dotenv --no-compile-autoload-bunfig dist/server.js --outfile dist/${host}`

		if (process.argv.includes("--start")) {
			delete process.env.ELECTRON_RUN_AS_NODE
			await $`electron dist/app`
			break
		}
		const connector = process.env[windows ? "D3_CLOUDFLARED_WINDOWS" : "D3_CLOUDFLARED_LINUX"]
		if (releaseDesktop && !connector) throw Error("A release requires the verified cloudflared connector.")
		const config = {
			appId: "com.deegeegames.d3",
			productName: "D3",
			electronVersion: devDependencies.electron,
			directories: { app: "dist/app", output: "dist" },
			npmRebuild: false,
			files: ["main.cjs", "!node_modules/**"],
			extraResources: [
				...(connector ? [
					{ from: connector, to: windows ? "cloudflared.exe" : "cloudflared" },
					{ from: "managed/cloudflared-LICENSE.txt", to: "third-party/cloudflared-LICENSE.txt" },
				] : []),
				{ from: "dist", filter: [host, "server.js"] },
				{ from: output, to: "public", filter: [...shellFiles, "worker.js"] },
				{ from: "packaging", filter: ["Read-me.txt", "Desktop-updates.md", "third-party/**"] },
				"README.md",
			],
			linux: { target: "AppImage", category: "Utility", icon: "public/icon-512.png", artifactName: "D3-linux-x64.AppImage" },
			// Use a separate NSIS temporary directory for each running instance.
			portable: { unpackDirName: true },
			win: { target: "portable", icon: "public/icon-512.png", artifactName: "D3-windows-x64.exe" },
		}
		await Bun.write("dist/builder.json", JSON.stringify(config))
		// Level 3 favors build speed. Revisit level 5 to save about 19 MB per Windows download.
		const builder = $`electron-builder --config dist/builder.json ${windows ? "--win" : "--linux"} --x64 --publish never`
		await (windows ? builder.env({ ...process.env, ELECTRON_BUILDER_COMPRESSION_LEVEL: "3" }) : builder)
	}
}
