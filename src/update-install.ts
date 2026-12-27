import { chmod, copyFile, lstat, mkdtemp, rename, rm, rmdir } from "node:fs/promises"
import { constants, existsSync, writeFileSync } from "node:fs"
import { basename, dirname, isAbsolute, join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { z } from "zod"
import { packageInfo, type PackageInfo, verifyPackage } from "./update-release"

const replacement = z.object({
	launcher: z.string().refine(isAbsolute),
	directory: z.string().refine(isAbsolute),
	parent: z.int().positive(),
	silent: z.boolean(),
	info: packageInfo,
})
const windows = process.platform === "win32"
const candidate = windows ? "new.exe" : "new.AppImage"
const helper = windows ? "installer.exe" : "installer"
const launched = "restart-complete"
const backup = windows ? "previous.exe" : "previous.AppImage"

export const confirmRestart = function (work: string, version: string) {
	if (process.env.D3_EXPECTED_VERSION === version) {
		try {
			writeFileSync(join(work, launched), version, { flag: "wx", mode: 0o600 })
		} catch {
			console.warn("Could not acknowledge the desktop restart. Retaining the previous launcher.")
		}
	}
	// A Windows helper cannot remove its own running executable.
	if (existsSync(work)) {
		setTimeout(() => void rm(join(work, helper), { force: true }).catch(() => {}), 5000).unref()
	}
}

// Finish expensive checks and test write access before the final idle check.
// Sibling files make replacement atomic even if D3_HOME is on another disk.
export const prepareReplacement = async function (launcher: string, path: string, info: PackageInfo) {
	if (!(await lstat(launcher)).isFile()) throw Error("Expected a portable file")
	const directory = await mkdtemp(join(dirname(launcher), ".d3-update-"))
	const work = dirname(path)
	const executable = join(work, helper)
	const discard = function () {
		return rm(directory, { recursive: true, force: true })
	}
	try {
		const staged = join(directory, candidate)
		await copyFile(path, staged, constants.COPYFILE_EXCL)
		await verifyPackage(staged, launcher, info)
		await chmod(staged, 0o700)
		await copyFile(launcher, join(directory, backup), constants.COPYFILE_EXCL)
		await rm(executable, { force: true })
		await copyFile(process.execPath, executable, constants.COPYFILE_EXCL)
		await chmod(executable, 0o700)
		await rm(join(work, launched), { force: true })
		return {
			discard,
			install(silent: boolean) {
				const plan = replacement.parse({ launcher, directory, parent: process.ppid, silent, info })
				// Do not run from a temporary NSIS directory or a mounted AppImage.
				const child = Bun.spawn([executable, "--replace-desktop"], {
					cwd: work, detached: true, windowsHide: true, stdio: ["ignore", "ignore", "ignore"],
					env: { ...process.env, D3_REPLACEMENT: JSON.stringify(plan) },
				})
				child.unref()
			},
		}
	} catch (error) {
		await discard()
		throw error
	}
}

const waitForExit = async function (pid: number) {
	for (let attempt = 0; attempt < 300; attempt++) {
		try {
			process.kill(pid, 0)
		} catch {
			return
		}
		await delay(100)
	}
	throw Error("Desktop did not exit")
}

const replace = async function (from: string, to: string) {
	// On Windows the NSIS parent remains locked while it removes its temp dir.
	for (let attempt = 0; ; attempt++) {
		try {
			await rename(from, to)
			return
		} catch (error) {
			if (!windows || attempt >= 100) throw error
			await delay(200)
		}
	}
}

// Only called after verifying the staged file. Restore before attempting to
// relaunch so even a second launch failure leaves the old executable in place.
export const replaceAndStart = async function (
	file: string, launcher: string, previous: string, start: () => Promise<boolean>,
) {
	await replace(file, launcher)
	try {
		return await start()
	} catch (error) {
		await replace(previous, launcher)
		throw error
	}
}

// The helper is a separate copy of the compiled host. Never start the server,
// open the database, alter a profile or switch a workspace in this process.
export const runReplacement = async function () {
	const { launcher, directory, info, parent, silent } = replacement.parse(JSON.parse(process.env.D3_REPLACEMENT ?? ""))
	if (!Bun.isStandaloneExecutable || basename(process.execPath) !== helper ||
		launcher !== process.env.D3_DESKTOP_PACKAGE || dirname(directory) !== dirname(launcher) ||
		!/^\.d3-update-[a-zA-Z0-9]{6}$/.test(basename(directory)) || !(await lstat(directory)).isDirectory())
		throw Error("Invalid installer location")
	const launch = function (failed: boolean) {
		const env = { ...process.env }
		for (const key of ["D3_REPLACEMENT", "D3_DESKTOP_PACKAGE", "APPIMAGE", "APPDIR", "ARGV0", "OWD",
			"PORTABLE_EXECUTABLE_FILE", "PORTABLE_EXECUTABLE_DIR", "PORTABLE_EXECUTABLE_APP_FILENAME"]) delete env[key]
		if (failed) env.D3_RESTART_FAILED = "1"
		else delete env.D3_RESTART_FAILED
		env.D3_EXPECTED_VERSION = info.version
		const child = Bun.spawn([launcher, ...(silent ? ["--d3-background"] : [])], {
			cwd: dirname(launcher), env, detached: true, windowsHide: true, stdio: ["ignore", "ignore", "ignore"],
		})
		child.unref()
		return child
	}
	await waitForExit(parent)
	const file = join(directory, candidate)
	const previous = join(directory, backup)
	const start = async function () {
		const child = launch(false)
		// A portable launcher can exit before the new host ever opens its
		// workspace. A quick explicit Quit after a successful start is valid.
		for (let i = 0; i < 600; i++) {
			if (existsSync(join(process.cwd(), launched))) return true
			if (child.exitCode !== null) throw Error("Updated desktop exited during startup")
			await delay(100)
		}
		// A slow or blocked process may still own the profile. Leave the
		// backup available instead of launching a competing host.
		return false
	}
	try {
		await verifyPackage(file, launcher, info)
		if (!await replaceAndStart(file, launcher, previous, start)) return
	} catch {
		launch(true)
	}
	await rm(file, { force: true })
	await rm(previous, { force: true })
	await rmdir(directory)
}
