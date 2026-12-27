import { z } from "zod"

// Desktop-local preferences. An absent override follows registration changes.
export const desktopPreferences = z.object({
	tray: z.boolean().default(true),
	login: z.boolean().optional(),
	automatic: z.boolean().default(true),
	postponed: z.int().nonnegative().default(0),
})
export type DesktopPreferences = z.infer<typeof desktopPreferences>
export const desktopCommand = z.union([
	z.strictObject({ op: z.enum(["read", "check", "install", "postpone"]) }),
	z.strictObject({ op: z.enum(["tray", "automatic"]), value: z.boolean() }),
	z.strictObject({ op: z.literal("login"), value: z.boolean().nullable() }),
	z.strictObject({ op: z.literal("activity"), pending: z.boolean() }),
])
export type DesktopCommand = z.infer<typeof desktopCommand>
export const desktopStatus = desktopPreferences.extend({
	managed: z.boolean(),
	startAtLogin: z.boolean(),
	loginError: z.boolean(),
	packaged: z.boolean(),
	version: z.string(),
	status: z.string(),
	ready: z.string().optional(),
	checking: z.boolean(),
	busy: z.boolean(),
})
export type DesktopStatus = z.infer<typeof desktopStatus>

// Only the Electron parent has the write end of stdin. No executable, path or
// command line is accepted from the settings route or over the pipe.
export const desktopOptions = z.strictObject({ tray: z.boolean(), startAtLogin: z.boolean() })
export const desktopWindow = z.strictObject({ visible: z.boolean(), loginError: z.boolean() })
