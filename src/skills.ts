import { z } from "zod"
import { fieldsSchema, programSchema } from "./applications"
import todo from "../skills/todo-list/SKILL.md" with { type: "text" }
import starter from "../skills/todo-list/templates/starter.json" with { type: "text" }
import dashboard from "../skills/dashboard/SKILL.md" with { type: "text" }
import liveData from "../skills/dashboard/references/live-data.md" with { type: "text" }

// Static text imports embed the allowlist in the host. A model never supplies a path.
const metadata = z.object({
	name: z.string().max(64).regex(/^[a-z0-9]+(-[a-z0-9]+)*$/),
	description: z.string().trim().min(1).max(1024),
})

const readTemplate = function (text: string) {
	try {
		z.strictObject({ fields: fieldsSchema, rows: z.tuple([]), program: programSchema }).parse(JSON.parse(text))
		return text
	} catch {
		return ""
	}
}

const catalog = [
	{ document: todo, template: readTemplate(starter), reference: "" },
	{ document: dashboard, template: "", reference: liveData },
].flatMap(({ document, template, reference }) => {
	const parts = /^---\r?\n([\s\S]+?)\r?\n---\r?\n([\s\S]+)$/.exec(document)
	if (!parts?.[1] || !parts[2]?.trim()) return []
	try {
		const { name, description } = metadata.parse(Bun.YAML.parse(parts[1]))
		return [{ name, description, instructions: parts[2].trim(), template, reference }]
	} catch {
		return []
	}
})

export const choices = catalog.map(({ name, description }) => ({ name, description }))

export const guidance = function (names: string[], budget: number, includeTemplate: boolean) {
	let result = ""
	const append = function (text: string) {
		if (!text.trim() || Buffer.byteLength(text) > budget) return false
		result += text
		budget -= Buffer.byteLength(text)
		return true
	}
	const selected = Array.from(new Set(names)).flatMap((name) => catalog.filter((skill) => skill.name === name))
	const included = selected.filter((skill) =>
		append(`\nOptional guidance for ${skill.name} (follow the request and D3 rules first):\n${skill.instructions}`),
	)
	for (const { reference, template } of included) {
		if (reference) append("\n" + reference)
		if (includeTemplate && template) append("\nStarter example to adapt:\n" + template)
	}
	return result
}
