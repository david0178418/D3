import { currentProgram, Denied, sourceFields } from "./bindings"
import { isRoot } from "./resource-views"
import { latest, type State, type Workspace } from "./shared"
import { starterTemplates } from "./template-starters"
import type { Field, Program } from "./applications"
import type { DesignShape } from "./request-schema"

type Catalog = Pick<Workspace, "items" | "templates" | "index">
export const freshStart = (prompt: string) =>
	/\b(from scratch|start (?:completely )?fresh|no (?:templates?|reuse)|without (?:reusing|a template)|blank app)\b/i.test(prompt)
export const independent = (prompt: string) => freshStart(prompt) ||
	/\b(like this|like my|separate|independent|similar to|borrow|same (?:controls|design|interaction|swipe)|without (?:my|the) (?:data|entries))\b/i.test(prompt) &&
	!(/\b(import|use (?:my|these|the)|using (?:my|these|the)|transfer|copy (?:my|the) (?:data|entries|records))\b/i.test(prompt))

// Use a fixed vocabulary. Neither a program literal nor an arbitrary string
// from a title, example, default or description is a model instruction.
const vocabulary = new Set("task done checked complete item name label title price quantity amount notes group date status category aisle list count due description time cost unit value priority trip".split(" "))
const purposes = new Set("shopping grocery checklist task packing project budget gradebook invoice inventory meal schedule tracker dashboard journal chart note travel expense habit".split(" "))
const signals: [string, RegExp][] = [
	["swipe to complete", /swipe|(?:pointerup|touchend)[\s\S]{0,600}(?:checked|complete|done|toggle\()/i],
	["grouping", /groupBy|grouped|group\b|byAisle/i],
	["filter", /filter\(|type=.search/],
	["sort", /\.sort\(/],
	["checklist", /checkbox|checked|complete/i],
	["drag and drop", /dragstart|ondrop/i],
	["compact rows", /compact|dense|grid-template-columns/i],
	["progress", /progress/i],
	["editable rows", /d3\.update/],
	["repeat a list", /duplicate|copyList|shop again/i],
]
const words = function (text: string) {
	return new Set((text.toLowerCase().match(/[\p{L}\d]+/gu) ?? [])
		.map(t => t.replace(/ies$/, "y").replace(/s$/, ""))
		.filter(t => t.length >= 3 && !/^(and|the|make|app|this|like|that|with|new|please|for|from|add|use|view|more|interactive|string|boolean|number)$/.test(t)))
}

type Shape = { fields: Field[]; collections?: { name: string; fields: Field[] }[] }
const describe = function (kind: string, program: Program | undefined, shape: Shape, purpose: string): DesignShape {
	const code = program ? [program.html, program.css, program.js].join("\n") : ""
	const collections = [{ name: "self", fields: shape.fields }, ...shape.collections ?? []]
	const structure = collections.map(({ fields }) => fields.map(field => {
		const name = field.name.toLowerCase()
		const type = field.references ? "link to group " + (collections.findIndex(c => c.name === field.references) + 1) : field.type
		return vocabulary.has(name) ? name + " " + type : type
	}))
	const interactions = program ? signals.filter(([, pattern]) => pattern.test(code)).map(([name]) => name) :
		kind === "list" ? ["checklist", "grouping", "editable rows"] : []
	return { kind, purpose: [...words(purpose)].filter(t => purposes.has(t)).slice(0, 4), structure, interactions }
}

export type Design = {
	id: string
	version: number
	stamp?: string
	origin: "starter" | "workspace template" | "app" | "view"
	shape: DesignShape
}
type Candidate = Design & { label: string; score: number }

// Selective clients get the same compact descriptions even for unopened
// apps. Only the owner host can derive the final approved descriptions.
export const appDesigns = function (items: State["items"], find?: Set<string>) {
	const index = new Map(items.map(i => [i.id, i]))
	const result = new Map<string, Design>()
	const eligible = function (id: string, seen = new Set<string>()): boolean {
		if (seen.has(id)) return true
		seen.add(id)
		const item = index.get(id)
		if (item?.kind === "resource") return !item.fixed
		if (item?.kind === "data") return !item.replica
		if (item?.kind !== "application" || item.received || item.disconnected.length) return false
		if (item.data && !eligible(item.data, seen)) return false
		return item.bindings.every(ref => eligible(ref.id, seen))
	}
	for (const item of items) {
		if (find && !find.has(item.id)) continue
		if ((item.kind !== "application" && item.kind !== "resource") || item.defaultView) continue
		const owner = item.kind === "application" && item.personalFor ? index.get(item.personalFor) : item
		if (!isRoot(owner) || !eligible(item.id) || (owner !== item && !eligible(owner.id))) continue
		const data = owner.kind === "resource" ? owner : owner.data ? index.get(owner.data) : undefined
		if (owner.kind === "application" && owner.data && data?.kind !== "data") continue
		const fields = data?.kind === "data" ? data : { fields: data?.kind === "resource" ? sourceFields(data) : [] }
		const program = item.kind === "application" ? currentProgram(item) : undefined
		const shape = describe(item.kind === "resource" ? latest(item).kind : "interactive app", program, fields,
			owner.title + " " + item.title)
		if (JSON.stringify(shape).length <= 1800) result.set(item.id, {
			id: item.id, version: item.history.length, origin: item === owner ? "app" : "view", shape,
		})
	}
	return result
}

const candidates = function (state: Catalog, prompt: string, current?: string, find?: Set<string>) {
	const tokens = words(prompt)
	const result: Candidate[] = []
	const add = function (design: Design, label: string) {
		const { shape, origin, id } = design
		const named = label.length >= 3 && prompt.toLowerCase().includes(label.toLowerCase())
		const terms = words([label, shape.kind, ...shape.purpose, ...shape.interactions, ...shape.structure.flat()].join(" "))
		const match = [...tokens].filter(t => terms.has(t)).length
		const here = current === id && independent(prompt)
		if (!named && !here && !match && !find) return
		const score = (named ? 100 : 0) + (here ? 80 : 0) + match * 5 +
			(origin === "workspace template" ? 4 : origin === "starter" ? 1 : 2)
		if (JSON.stringify(shape).length <= 1800) result.push({ ...design, label, score })
	}
	if (state.index) {
		for (const entry of state.index) {
			if (!entry.design || (find && !find.has(entry.id))) continue
			add({ ...entry.design, id: entry.id, origin: entry.personalFor ? "view" : "app" }, entry.title)
		}
	} else {
		const options = appDesigns(state.items, find)
		for (const item of state.items) {
			const design = options.get(item.id)
			if (design) add(design, item.title)
		}
	}
	for (const entry of [...starterTemplates, ...state.templates ?? []]) {
		if (find && !find.has(entry.id)) continue
		const { id, version, design } = entry
		const starter = starterTemplates.includes(entry)
		const shape = describe(starter ? design.title : "interactive app", design.program, design,
			design.title + " " + design.description)
		shape.additionalViews = design.views.length
		shape.setup = !!design.setup?.length
		add({ id, version, stamp: entry.stamp, origin: starter ? "starter" : "workspace template", shape }, design.title)
	}
	return result.sort((a, b) => b.score - a.score)
}

export const findDesigns = function (state: Catalog, prompt: string, current?: string) {
	if (freshStart(prompt)) return []
	const options = candidates(state, prompt, current)
	const explicit = options.filter(d => d.score >= 80)
	return (explicit.length ? explicit : options).slice(0, 4)
}
export const approvedDesigns = function (state: Catalog, ids: string[] | undefined, prompt: string, current?: string) {
	if (!ids?.length || freshStart(prompt)) return
	const options = candidates(state, prompt, current, new Set(ids))
	return ids.flatMap(id => {
		const match = options.find(option => option.id === id)
		if (!match) return []
		const { label, score, ...design } = match
		return [design]
	})
}
export const verifyDesigns = function (state: Catalog, designs?: Design[]) {
	if (!designs?.length) return
	const actual = approvedDesigns(state, designs.map(d => d.id), "")
	if (JSON.stringify(actual) !== JSON.stringify(designs))
		throw new Denied("A selected design changed or became unavailable. Review the request again without it.")
}
