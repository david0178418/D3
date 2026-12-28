import { z } from "zod"
import { Denied } from "./denied"

// The host accepts 10 MB of JSON per request. Leave room for base64, the
// request envelope, escaped filenames and the prompt. A view has 12 inputs.
export const fileLimit = 12
export const byteLimit = 7_000_000
const prefix = /^data:([a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+);base64,/
export const fileType = function (url: string) {
	return prefix.exec(url)?.[1]
}
const validURL = function (url: string) {
	const header = prefix.exec(url)?.[0]
	if (!header || header.length > 160) return false
	const data = url.slice(header.length)
	return data.length % 4 === 0 && /^[A-Za-z0-9+/]*={0,2}$/.test(data) && fileBytes(url) <= byteLimit
}
export const fileBytes = function (url: string) {
	return (url.length - url.indexOf(",") - 1) * 3 / 4 - (url.endsWith("==") ? 2 : url.endsWith("=") ? 1 : 0)
}
export const fileSchema = z.strictObject({
	name: z.string().trim().min(1).max(200),
	url: z.string().max(Math.ceil(byteLimit / 3) * 4 + 160).refine(validURL),
})
export type Attachment = z.infer<typeof fileSchema>

// Metadata updates repeat immutable files in record history. Store each
// distinct URL inline once, then refer only to earlier URLs in this payload.
const fileEntry = function (key: string, value: unknown) {
	return key === "file" && typeof value === "object" && value !== null &&
		"name" in value && typeof value.name === "string" && "url" in value ? value : undefined
}
export const stringifyRecovery = function (data: unknown) {
	const urls = new Map<string, number>()
	return JSON.stringify(data, (key, value: unknown) => {
		const file = fileEntry(key, value)
		if (!file || typeof file.url !== "string") return value
		const index = urls.get(file.url)
		if (index !== undefined) return { ...file, url: index }
		urls.set(file.url, urls.size)
		return value
	})
}

// The caller validates the expanded copy or restore request, including
// every attachment, against the ordinary workspace schemas.
export const parseRecovery = function (text: string): unknown {
	const urls: string[] = []
	return JSON.parse(text, (key, value: unknown) => {
		const file = fileEntry(key, value)
		if (!file) return value
		if (typeof file.url === "number") {
			const url = urls[file.url]
			if (!url) throw new Denied("Missing file in recovery data.")
			return { ...file, url }
		}
		if (typeof file.url === "string") urls.push(file.url)
		return value
	})
}

export const savedFile = z.strictObject({ data: z.uuid(), row: z.uuid(), version: z.int().positive() })
export const selection = z.array(z.union([fileSchema, savedFile])).min(1).max(fileLimit)
export type FileSelection = z.infer<typeof selection>[number]
export const fileLimits = function (files: Attachment[]) {
	if (files.length > fileLimit) return "Choose up to " + fileLimit + " files per request."
	if (files.reduce((total, file) => total + fileBytes(file.url), 0) > byteLimit)
		return "Choose files totaling at most 7 MB per request."
}

export const isPicture = function (file: Attachment) {
	return ["image/jpeg", "image/png", "image/webp"].includes(fileType(file.url) ?? "")
}

// Only explicitly selected bytes enter a model request. Keep names out of
// the instruction text and pass images as separate provider-native parts.
export const modelFiles = function (files: Attachment[]) {
	const limit = fileLimits(files)
	if (limit) throw new Denied(limit)
	const images: string[] = []
	let total = 0
	const attachments = files.map(({ name, url }) => {
		const type = fileType(url)
		if (isPicture({ name, url })) {
			if (!fileBytes(url)) throw new Denied(name + " is empty.")
			return { name, image: images.push(url) }
		}
		if (!type?.startsWith("text/") && type !== "application/json")
			throw new Denied(name + " cannot be sent to AI. Use PNG, JPEG, WebP, UTF-8 text or JSON, or save the file to Apps.")
		total += fileBytes(url)
		if (total > 16_000) throw new Denied("Send up to 16 KB of text attachments at once, or save the files to Apps.")
		try {
			const binary = atob(url.slice(url.indexOf(",") + 1))
			const text = new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(binary, c => c.charCodeAt(0)))
			return { name, text }
		} catch {
			throw new Denied(name + " must be UTF-8 text to send to AI.")
		}
	})
	return { images, attachments }
}
