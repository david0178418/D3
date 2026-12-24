import type { Cloud } from "./providers"

const endpoints: Record<Cloud, string[]> = {
	ChatGPT: ["https://auth.openai.com/api/accounts/authorize"],
	Codex: ["https://auth.openai.com/oauth/authorize"],
	Claude: [
		"https://claude.com/cai/oauth/authorize", "https://platform.claude.com/oauth/authorize",
		"https://claude.ai/oauth/authorize", "https://console.anthropic.com/oauth/authorize",
	],
	Grok: ["https://cursor.com/loginDeepControl"],
}

export const loginLink = function (provider: Cloud, value: string) {
	if (!endpoints[provider].some((endpoint) => value.startsWith(endpoint + "?"))) return false
	const url = URL.parse(value)
	return !!url && !url.hash && url.searchParams.has(provider === "Grok" ? "challenge" : "code_challenge")
}

export const openLogin = function (provider: Cloud, url: string) {
	const env = process.env
	if (provider === "Grok" && (env.NO_OPEN_BROWSER || env.SSH_CONNECTION || env.SSH_CLIENT || env.SSH_TTY)) return
	// Windows CLIs already invoke the registered handler. Don't open a second tab.
	if (process.platform === "win32" && (provider === "Codex" || provider === "Claude")) return
	const command = process.platform === "win32" ? ["rundll32.exe", "url.dll,FileProtocolHandler"] : ["xdg-open"]
	try {
		// Use the desktop environment, never the CLI's isolated home or a BROWSER override.
		const child = Bun.spawn([...command, url], {
			env: { ...process.env, BROWSER: undefined },
			stdin: "ignore", stdout: "ignore", stderr: "ignore", windowsHide: true,
		})
		child.unref()
	} catch {
		// Keep the callback alive so the desktop owner can use the copyable URL.
	}
}
