import { existsSync, realpathSync } from "node:fs"
import { basename } from "node:path"

const unavailable =
	"Python is disabled. D3 needs Linux x64, Bubblewrap with user namespaces, system Python 3 and libseccomp for isolation."
const outputLimit = 100_000

// Trusted bootstrap. No model output is interpreted until hard limits and a
// kernel-enforced syscall allowlist are in force. No child processes or sockets.
const bootstrap = `
import ctypes, resource, sys
for limit, size in (
    (resource.RLIMIT_AS, 128 << 20),
    (resource.RLIMIT_CPU, 2),
    (resource.RLIMIT_NOFILE, 32),
    (resource.RLIMIT_FSIZE, 1 << 20),
    (resource.RLIMIT_NPROC, 0),
    (resource.RLIMIT_CORE, 0),
):
    resource.setrlimit(limit, (size, size))

lib = ctypes.CDLL("libseccomp.so.2")
lib.seccomp_init.restype = ctypes.c_void_p
rules = ctypes.c_void_p(lib.seccomp_init(0x00050001))  # SCMP_ACT_ERRNO(EPERM)
if not rules:
    sys.exit(1)
allowed = """
    read write readv writev close lseek pread64 openat fcntl getdents64
    fstat newfstatat statx stat lstat readlink readlinkat access getcwd chdir
    mkdir mkdirat unlink unlinkat rmdir rename renameat ftruncate fsync
    mmap mprotect munmap mremap madvise brk futex getrandom
    getpid gettid getuid geteuid getgid getegid clock_gettime gettimeofday
    rt_sigaction rt_sigprocmask rt_sigreturn sigaltstack exit exit_group
"""
for name in allowed.split():
    number = lib.seccomp_syscall_resolve_name(name.encode())
    if number < 0 or lib.seccomp_rule_add(rules, 0x7fff0000, number, 0) != 0:  # SCMP_ACT_ALLOW
        sys.exit(1)
if lib.seccomp_load(rules) != 0:
    sys.exit(1)
print("ready", flush=True)
exec(sys.stdin.read(), {"__name__": "__main__"})
`

// Mount only Python, its standard library and selected runtime dependencies.
// Never mount a host workspace, /proc, /dev, site packages or a host socket.
const sandboxCommand = function () {
	if (process.platform !== "linux" || process.arch !== "x64") throw new Error(unavailable)
	const python = "/usr/bin/python3"
	const version = basename(realpathSync(python))
	if (!/^python3\.\d+$/.test(version)) throw new Error(unavailable)
	const stdlib = `/usr/lib/${version}`
	const loader = "/lib64/ld-linux-x86-64.so.2"
	const libraries = [
		"libc.so.6",
		"libm.so.6",
		"libseccomp.so.2",
		"libffi.so.8",
		`lib${version}.so.1.0`,
		"libmpdec.so.4",
		"libexpat.so.1",
		"libz.so.1",
	]
	const mounts = libraries.flatMap((name) => {
		const source = ["/usr/lib/x86_64-linux-gnu", "/usr/lib64", "/usr/lib"]
			.map((dir) => `${dir}/${name}`)
			.find(existsSync)
		return source ? ["--ro-bind", source, `/runtime/${name}`] : []
	})
	const hidden = ["site-packages", "dist-packages"].flatMap((name) => {
		const path = `${stdlib}/${name}`
		return existsSync(path) ? ["--tmpfs", path, "--remount-ro", path] : []
	})
	return [
		"/usr/bin/bwrap",
		"--unshare-all",
		"--unshare-user",
		"--disable-userns",
		"--assert-userns-disabled",
		"--new-session",
		"--die-with-parent",
		"--cap-drop",
		"ALL",
		"--clearenv",
		"--setenv",
		"LD_LIBRARY_PATH",
		"/runtime",
		"--hostname",
		"d3",
		"--ro-bind",
		loader,
		loader,
		"--ro-bind",
		python,
		python,
		"--ro-bind",
		stdlib,
		stdlib,
		...mounts,
		...hidden,
		"--size",
		"4194304",
		"--tmpfs",
		"/work",
		"--remount-ro",
		"/",
		"--chdir",
		"/work",
		python,
		"-ISB",
		"-c",
		bootstrap,
	]
}

export const runPython = async function (code: string, signal?: AbortSignal): Promise<string> {
	signal?.throwIfAborted()
	const launch = function () {
		try {
			return Bun.spawn(sandboxCommand(), {
				env: {},
				stdin: Buffer.from(code),
				stdout: "pipe",
				stderr: "ignore",
				timeout: 4000,
				killSignal: "SIGKILL",
				maxBuffer: outputLimit + 6,
				signal,
			})
		} catch {
			throw new Error(unavailable)
		}
	}
	const child = launch()
	const [status, bytes] = await Promise.all([child.exited, new Response(child.stdout).bytes()])
	signal?.throwIfAborted()
	const result = new TextDecoder().decode(bytes)
	if (!result.startsWith("ready\n")) throw new Error(unavailable)
	if (status !== 0 || bytes.byteLength > outputLimit + 6)
		throw new Error("The isolated calculation failed or exceeded its time, memory or output limit.")
	return result.slice(6).trim()
}

export const sandboxStatus = async function (): Promise<string> {
	try {
		await runPython("open('check', 'w').close()")
		return "Python enabled in a temporary workspace with no network or access to personal files."
	} catch {
		return unavailable
	}
}
