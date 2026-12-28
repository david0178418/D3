import { currentProgram, Denied, sourceFields, viewSource } from "./bindings"
import { builtinProgram } from "./builtin-program"
import { defaultView } from "./resource-views"
import { latest, type Application, type Item, type Resource } from "./shared"
import { type AppRow, type Field, type Program, type Values } from "./applications"
import { starterTemplates } from "./template-starters"
import { templateDraftSchema, type TemplateDesign, type TemplateDraft } from "./templates"

// An arbitrary program can contain personal records in text, CSS, JS, assets
// and constants. Never try to scrub those with substitutions. Use known code
// or a fresh form driven only by the records' structure. The author can
// inspect, edit and try every view and its example before publication.
const cleanFields = function (fields: Field[]) {
	return fields.map(({ id, default: initial, ...field }) => field)
}
type Shape = Pick<TemplateDesign, "fields" | "collections">
const groups = function (shape: Shape) {
	return [...shape.fields.length ? [{ name: "self", fields: shape.fields }] : [], ...shape.collections ?? []]
}
const samples = function (shape: Shape): AppRow[] {
	const inputs = groups(shape)
	const ids = new Map(inputs.map(({ name }) => [name, crypto.randomUUID()]))
	return inputs.flatMap(({ name, fields }) => {
		const id = ids.get(name)
		if (!id) return []
		const values: Values = {}
		for (const field of fields) {
			values[field.name] = field.references ? ids.get(field.references) ?? "" :
				field.type === "boolean" ? false : field.type === "number" ? 1 : "Example " + field.name
		}
		return [{ id, version: 1, values, ...(name === "self" ? {} : { collection: name }) }]
	})
}
const freshProgram = function (shape: Shape, compact: boolean): Program {
	const inputs = groups(shape)
	return {
		html: "<main></main><output></output>",
		css: `body{margin:0;color:#23483e;font:16px/1.5 system-ui}
			form,article{margin:8px 0;display:flex;flex-wrap:wrap;align-items:center;gap:6px}
			article{border-bottom:1px solid #dce4de;padding:8px 0}
			label{display:grid;font-size:14px;flex:1;min-width:100px}
			input,button,select{font:inherit;border:1px solid #cbd9d3;background:white;border-radius:7px;padding:8px;min-width:0}
			button{background:#176957;color:white;cursor:pointer}output{color:#a32}`,
		js: `
const groups = ${JSON.stringify(inputs)}
const main = document.querySelector("main"), error = document.querySelector("output")
const label = row => String(Object.values(row.values).find(v => typeof v === "string") ?? "Entry")
const render = () => {
	main.replaceChildren()
	if (!groups.length) main.textContent = "Customize this blank view to add your own controls."
	for (const {name, fields} of groups) {
		const rows = d3.read(name)
		const header = document.createElement("strong")
		header.textContent = name === "self" ? "Entries" : name
		main.append(header)
		const form = row => {
			const node = document.createElement("form")
			const inputs = []
			for (const field of fields) {
				const labelEl = document.createElement("label")
				labelEl.append(field.name)
				const input = document.createElement(field.references ? "select" : "input")
				if (field.references) {
					for (const parent of d3.read(field.references)) input.add(new Option(label(parent), parent.id))
					if (row) input.value = row.values[field.name] ?? ""
				} else if (field.type === "boolean") {
					input.type = "checkbox"; input.checked = !!row?.values[field.name]
				} else {
					if(field.type === "number") {input.type = "number"; input.step = "any"}
					input.value = row?.values[field.name] ?? ""
				}
				input.required = !field.optional && field.type !== "boolean"
				labelEl.append(input); node.append(labelEl)
				inputs.push([field,input])
			}
			const save = document.createElement("button")
			save.type = "button"
			save.textContent = row ? "Save" : "Add"
			save.disabled = !d3.writable(name)
			node.append(save)
			node.onkeydown = event => {
				if (event.key === "Enter" && !event.isComposing) { event.preventDefault(); save.click() }
			}
			save.onclick = async () => {
				if (!node.reportValidity()) return
				error.textContent = ""
				save.disabled = true
				const values = {}
				for (const [field,input] of inputs) {
					if (field.optional && !input.value) continue
					values[field.name] = field.type === "number" ? Number(input.value) : field.type === "boolean" ? input.checked : input.value
				}
				try {
					if (row) await d3.update(name, row.id, row.version, values)
					else await d3.insert(name, values)
				} catch(e) {error.textContent = e.message}
				save.disabled = false
			}
			return node
		}
		if (d3.writable(name)) main.append(form())
		for (const row of rows) {
			const line = document.createElement("article")
			const edit = document.createElement("button")
			edit.textContent = "Edit"
			edit.onclick = () => line.replaceWith(form(row))
			line.append(${compact ? "label(row)" : 'fields.map(f => f.references ? label(d3.read(f.references).find(r => r.id === row.values[f.name]) ?? {values:{}}) : row.values[f.name]).join(" · ")'})
			if (d3.writable(name)) line.append(edit)
			main.append(line)
		}
	}
}
for (const group of groups) d3.subscribe(group.name, render)
render()`,
	}
}

const knownStarter = function (program: Program) {
	return starterTemplates.find((t) => t.design.program.js === program.js)
}

// Restore only defaults D3 ships. Values from the source may be personal,
// and the shopping starter needs these defaults for name-only additions.
const useStarterDefaults = function (shape: Shape, starter: Shape) {
	const original = groups(starter)
	for (const group of groups(shape)) {
		const fields = original.find((entry) => entry.name === group.name)?.fields
		for (const field of group.fields) {
			const prior = fields?.find((f) => f.name === field.name && f.type === field.type && !field.references)
			if (prior?.default !== undefined) field.default = prior.default
		}
	}
}
export const draftFromApp = function (items: Item[], root: Resource | Application, icon: string): TemplateDraft {
	if (root.kind === "application" && (root.received || root.personalFor))
		throw new Denied("Choose an app you own to make a template.")
	const original = { id: root.id, updated: root.updated }
	const data = viewSource(items, root.id)
	const fields = data ? cleanFields(sourceFields(data)) : []
	const collections = data?.kind === "data"
		? data.collections?.map((group) => ({ name: group.name, fields: cleanFields(group.fields) })) : undefined
	const shape = { fields, collections }
	const primary = defaultView(items, root)
	const warnings = new Set<string>()
	const programFor = function (item: Application | Resource) {
		if (item.kind === "resource" && latest(item).kind === "list") return builtinProgram(item, true, "restored")
		if (item.kind === "application") {
			if (item.bindings.length || item.disconnected.length)
				warnings.add("Connected inputs were left out. Supply fresh setup or change the example before saving.")
			const program = currentProgram(item)
			const starter = knownStarter(program)
			if (starter) {
				const clean = starter.design.program
				if (clean.html !== program.html || clean.css !== program.css)
					warnings.add("D3 kept the starter controls. Review custom labels and styles before restoring the original code.")
				useStarterDefaults(shape, starter.design)
				return clean
			}
		}
		warnings.add("Original code and defaults may contain private content. D3 started with clean controls. Review the views and restore any special behavior before saving.")
		return freshProgram(shape, item.id !== primary.id)
	}
	const program = programFor(primary)
	const views = items.flatMap((item) => item.kind === "application" && item.personalFor === root.id && item.id !== primary.id
		? [{ title: item.title, program: programFor(item) }] : [])
	const starter = knownStarter(program)
	const draft: TemplateDraft = {
		trial: crypto.randomUUID(), version: 1, author: true, original,
		design: {
			title: root.title.slice(0, 200), icon,
			description: starter?.design.description ?? "A reusable " + root.title.slice(0, 180) + " with a clean start.",
			prompts: starter?.design.prompts ?? ["Make the controls more compact", "Add a notes field"],
			fields, collections, views, program,
		},
		warnings: [...warnings], entries: [], examples: starter ? structuredClone(starter.examples) : samples(shape),
	}
	if (!templateDraftSchema.safeParse(draft).success) draft.examples = samples(shape)
	return templateDraftSchema.parse(draft)
}
