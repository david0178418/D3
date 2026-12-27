export {}
// Select the updater before loading server.ts and acquiring a workspace lock.
if (process.argv.includes("--replace-desktop")) {
	const { runReplacement } = await import("./update-install")
	await runReplacement()
} else {
	await import("./server")
}
