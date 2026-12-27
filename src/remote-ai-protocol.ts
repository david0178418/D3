import { z } from "zod"

export const aiTarget = z.strictObject({
	desktopId: z.uuid(),
	model: z.string().trim().min(1).max(200),
	providerSession: z.uuid(),
})
export type AITarget = z.infer<typeof aiTarget>

// Advertise only the selected plan model and billing label. Login links,
// API keys, device codes and provider configuration stay on their desktop.
export const aiCatalog = z.object({
	desktopId: z.uuid(),
	models: z.array(aiTarget.shape.model),
	providerSession: z.uuid(),
	sandbox: z.string(),
	chatgpt: z.object({
		account: z.string().optional(),
		selected: z.string().optional(),
		models: z.array(z.object({ slug: z.string(), name: z.string() })),
	}),
	claudeBilling: z.string().optional(),
})
export type AICatalog = z.infer<typeof aiCatalog>
export const aiHosts = z.array(z.object({
	id: z.uuid(),
	name: z.string(),
	catalog: aiCatalog.optional(),
}))
export type AIHost = z.infer<typeof aiHosts>[number]
