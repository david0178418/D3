const grid = document.querySelector("main")
const template = document.querySelector("template")
const message = document.querySelector("#error")
const pager = document.querySelector("nav")
const previous = document.querySelector("#prev")
const next = document.querySelector("#next")
const cards = new Map()
const pageSize = 32
let page = 0
let rows = []

const save = async function (action) {
	if (!d3.writable("self") || document.body.classList.contains("saving")) return
	document.body.classList.add("saving")
	message.textContent = ""
	try {
		await action()
	} catch (error) {
		message.textContent = error.message
	} finally {
		document.body.classList.remove("saving")
		render()
	}
}

document.querySelector("#add").onclick = () => save(async () => {
	const ref = await d3.pickResource()
	if (!ref) return
	const position = (rows.at(-1)?.values.position ?? -1) + 1
	await d3.insert("self", { ...ref, position, columns: 6, height: 300, collapsed: false })
	page = Math.floor((rows.length - 1) / pageSize)
})

const update = (row, patch) => d3.update("self", row.id, row.version, patch)
const clamp = (n, min, max) => Math.max(min, Math.min(max, Math.round(n)))
const size = function (element, values) {
	element.style.setProperty("--columns", clamp(values.columns, 4, 12))
	element.style.setProperty("--height", clamp(values.height, 140, 1000) + "px")
}

// Dropping on a card takes its place in reading order. One write suffices,
// even when the move crosses rows with different widths.
const move = function (row, target) {
	const others = rows.filter(r => r.id !== row.id)
	const index = rows.findIndex(r => r.id === target.id)
	if (index < 0 || !others.length) return
	const left = others[index - 1]?.values.position
	const right = others[index]?.values.position
	const position = left === undefined ? right - 1 : right === undefined ? left + 1 : (left + right) / 2
	return update(row, { position })
}

const drag = function (card, start, resizing) {
	if (!start.isPrimary || start.button !== 0) return
	const { element, row } = card
	const handle = start.currentTarget
	const width = grid.clientWidth
	const height = element.querySelector(".view").offsetHeight
	let target
	let patch
	handle.setPointerCapture(start.pointerId)
	element.classList.add("moving")
	// Reserve room below the last row before the pointer crosses the bottom
	// of the frame. The host tracks this document's height asynchronously.
	if (resizing) document.body.style.minHeight = (element.offsetTop + element.offsetHeight + 1000 - height) + "px"
	handle.onpointermove = function (event) {
		if (event.pointerId !== start.pointerId) return
		if (resizing) {
			const delta = (event.clientX - start.clientX) * 12 / (width + 12)
			patch = { height: clamp(height + event.clientY - start.clientY, 140, 1000) }
			if (innerWidth > 620) patch.columns = clamp(row.values.columns + delta, 4, 12)
			size(element, { ...row.values, ...patch })
			return
		}
		target?.element.classList.remove("target")
		const hit = document.elementFromPoint(event.clientX, event.clientY)?.closest("article")
		target = [...cards.values()].find(other => other !== card && other.element === hit)
		target?.element.classList.add("target")
	}
	handle.onlostpointercapture = function (event) {
		if (event.pointerId !== start.pointerId) return
		handle.onpointermove = handle.onpointerup = handle.onlostpointercapture = null
		element.classList.remove("moving")
		target?.element.classList.remove("target")
		if (resizing) document.body.style.removeProperty("min-height")
		if (!document.body.classList.contains("saving")) size(element, card.row.values)
	}
	handle.onpointerup = function (event) {
		if (event.pointerId !== start.pointerId) return
		if (target) save(() => move(row, target.row))
		if (patch) save(() => update(row, patch))
	}
}

const createCard = function (row) {
	const element = template.content.firstElementChild.cloneNode(true)
	const card = { element, row }
	grid.append(element)
	element.querySelector(".move").onpointerdown = event => drag(card, event, false)
	element.querySelector(".size").onpointerdown = event => drag(card, event, true)
	element.querySelector(".change").onclick = () => save(async () => {
		const original = card.row
		const ref = await d3.pickResource()
		if (ref) await update(original, ref)
	})
	element.querySelector(".remove").onclick = () => save(() => d3.remove("self", row.id, card.row.version))
	element.querySelector(".fold").onclick = function () {
		const collapsed = !element.classList.contains("collapsed")
		if (d3.writable("self")) save(() => update(card.row, { collapsed }))
		else {
			card.localFold = collapsed
			render()
		}
	}
	cards.set(row.id, card)
	return card
}

const render = function () {
	const editable = d3.writable("self")
	document.body.classList.toggle("readonly", !editable)
	document.body.classList.toggle("blank", rows.length === 0)
	const pages = Math.max(1, Math.ceil(rows.length / pageSize))
	page = clamp(page, 0, pages - 1)
	pager.hidden = pages === 1
	previous.disabled = page === 0
	next.disabled = page === pages - 1
	pager.querySelector("span").textContent = (page + 1) + " / " + pages

	const visible = rows.slice(page * pageSize, (page + 1) * pageSize)
	for (const [id, card] of cards) {
		if (visible.some(row => row.id === id)) continue
		card.detach?.()
		card.element.remove()
		cards.delete(id)
	}
	visible.forEach((row, index) => {
		const card = cards.get(row.id) ?? createCard(row)
		const { resourceId, viewId, collapsed } = row.values
		const { element } = card
		const folded = editable ? collapsed : card.localFold ?? collapsed
		element.style.order = index
		element.classList.toggle("collapsed", folded)
		element.querySelector(".fold").title = folded ? "Expand" : "Collapse"
		size(element, row.values)
		// Keep each live view mounted during unrelated changes and resizing.
		if (!card.detach || card.row.values.resourceId !== resourceId || card.row.values.viewId !== viewId) {
			card.detach?.()
			const view = element.querySelector(".view")
			view.textContent = ""
			try {
				card.detach = d3.embed(view, { resourceId, viewId })
			} catch {
				card.detach = undefined
				view.textContent = "Resource unavailable"
			}
		}
		card.row = row
	})
}

previous.onclick = () => { page--; render() }
next.onclick = () => { page++; render() }
d3.subscribe("self", current => {
	rows = current.sort((a, b) => a.values.position - b.values.position)
	render()
})
