import { $ } from "bun"
import { copyFile, mkdir, mkdtemp, rm } from "node:fs/promises"
import { dependencies } from "./package.json"

const assets = ["index.html", "manifest.webmanifest", "icon-192.png", "icon-512.png"]
const stylesAndFrame = ["main.css", "frame.css", "frame.html"]
const output = "dist/public"

await mkdir(output, { recursive: true })
for (const file of assets) await copyFile(`public/${file}`, `${output}/${file}`)
for (const file of stylesAndFrame) await copyFile(`src/client/${file}`, `${output}/${file}`)

// React DOM also ships Scheduler. Preserve the installed notices, including
// the separate terms for icons derived from Feather.
const notices = await Promise.all(
	[...Object.keys(dependencies), "scheduler"].map(async (name) => {
		const text = await Bun.file(`node_modules/${name}/LICENSE`).text()
		return `${name}\n\n${text}`
	}),
)
await Bun.write(`${output}/notices.txt`, notices.join("\n\n"))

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

if (process.argv.includes("--desktop")) {
	// Ship the program separately too, so it can be relinked with a modified
	// runtime. Keep the target version in sync with the bundled Bun notices.
	await $`bun build --target bun src/server.ts --outfile dist/server.js`
	await $`bun build --compile --target bun-linux-x64-v1.4.1 --no-compile-autoload-dotenv --no-compile-autoload-bunfig dist/server.js --outfile dist/D3`

	// Allowlist the files instead of archiving old builds or local work.
	const files = [...assets, ...stylesAndFrame, "main.js", "frame.js", "notices.txt"]
	const paths = files.map((name) => `public/${name}`)
	await $`tar -czf dist/D3-linux-x64.tar.gz --owner=0 --group=0 --transform=s,^,D3/, README.md -C packaging Read-me.txt third-party/Bun-1.4.1.md third-party/WebKit-LGPL-2.0.txt -C ../dist D3 server.js ${paths}`

	if (process.argv.includes("--windows")) {
		// Reuse the exact allowlisted package contents, swapping only the executable.
		const staging = await mkdtemp("dist/windows-")
		try {
			await $`tar -xzf dist/D3-linux-x64.tar.gz -C ${staging} --exclude=D3/D3`
			await $`bun build --compile --target bun-windows-x64-v1.4.1 --no-compile-autoload-dotenv --no-compile-autoload-bunfig dist/server.js --outfile ${staging}/D3/D3.exe`
			await $`python3 -m zipfile -c ../D3-windows-x64.zip D3`.cwd(staging)
		} finally {
			await rm(staging, { recursive: true, force: true })
		}
	}
}
