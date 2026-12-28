import { z } from "zod"
import { modelMenu, providerModels } from "./providers"

export const aiTarget = z.strictObject({
	desktopId: z.uuid(),
	model: z.string().trim().min(1).max(200),
	providerSession: z.uuid(),
})
export type AITarget = z.infer<typeof aiTarget>

// Advertise only the selected models, effort and billing labels. Login links,
// API keys, device codes and provider configuration stay on their desktop.
export const aiCatalog = z.object({
	desktopId: z.uuid(),
	models: z.array(aiTarget.shape.model),
	visionModels: z.array(aiTarget.shape.model).optional(),
	providerSession: z.uuid(),
	sandbox: z.string(),
	providerModels: providerModels.optional(),
	chatgpt: modelMenu.extend({ account: z.string().optional() }),
	claudeBilling: z.string().optional(),
})
export type AICatalog = z.infer<typeof aiCatalog>
export const aiHosts = z.array(z.object({
	id: z.uuid(),
	name: z.string(),
	catalog: aiCatalog.optional(),
}))
export type AIHost = z.infer<typeof aiHosts>[number]
