import type { Program } from "./applications"

// This is a normal isolated program. Both gallery trials and saved copies
// subscribe to the two collections and use the same record operations.
export const groceryProgram: Program = {
	html: `
		<section id="index">
			<h2>Shopping trips</h2>
			<form id="newTrip"><input placeholder="New list name" required maxlength="100"><button>New list</button></form>
			<div id="trips"></div>
		</section>
		<section id="trip" hidden>
			<button id="back" class="quiet">‹ All lists</button>
			<h2 id="title"></h2>
			<small id="progress"></small>
			<form id="quick"><input placeholder="Add an item" required maxlength="200"><button>Add</button></form>
			<form id="details" hidden>
				<label>Name<input name="item" required maxlength="200"></label>
				<div class="row">
					<label>Quantity<input name="quantity" placeholder="e.g. 2 bags" maxlength="60"></label>
					<label>Price<input name="price" type="number" inputmode="decimal" min="0" step="0.01" placeholder="Optional"></label>
				</div>
				<label>Notes<input name="notes" placeholder="Brand, size…" maxlength="500"></label>
				<div class="row"><button>Save</button><button type="button" id="cancel" class="quiet">Cancel</button></div>
			</form>
			<div id="items"></div>
			<div class="row"><button id="complete"></button><button id="again" class="quiet">Shop again</button></div>
		</section>
		<output id="error"></output>`,
	css: `
		*{box-sizing:border-box}
		body{font:16px/1.45 system-ui,sans-serif;color:#193c36;background:#fff;margin:0;overflow-wrap:anywhere}
		section{max-width:42rem;margin:auto;padding:4px 2px}
		h2{font-size:1.35rem;margin:6px 0}
		form,.row,.trip,.item{display:flex;align-items:center;gap:.5rem}
		[hidden]{display:none!important}
		form,.row{margin:.9rem 0}
		#details{display:block;background:#f1f6f3;padding:12px;border-radius:14px}
		#details input{display:block;width:100%;margin-top:4px}
		label{flex:1;min-width:0;font-size:.85rem}
		button,input{font:inherit;min-height:44px;border-radius:10px}
		button{border:none;background:#176957;color:white;font-weight:600;cursor:pointer;padding:9px 13px;font-size:14px}
		button:disabled{opacity:.7;cursor:default}
		input{min-width:0;flex:1;border:1px solid #c4d4ce;padding:9px;font-size:16px}
		button.quiet{background:#eaf3ef;color:#176957}
		.trip,.item{padding:.85rem .2rem;border-bottom:1px solid #e2ebe7}
		.trip,.label{width:100%;border-radius:0;background:none;text-align:left;color:inherit;font-size:1rem}
		.label{flex:1;padding:4px;font-weight:500;min-width:0}
		.item{touch-action:pan-y;overflow:hidden}
		.item input{flex:none;width:24px;height:24px;min-height:24px;accent-color:#176957}
		.item.done b{text-decoration:line-through;color:#72827c}
		.item b{font-weight:550}
		.trip span{flex:1}
		.trip progress{accent-color:#176957;width:22%}
		.trip.done{color:#5a716d}
		small{display:block;color:#527269;font-weight:400}
		h3{font-size:.84rem;color:#527269;letter-spacing:.03em;margin:1.3rem 0 0}
		#error{color:#a42b18;font-weight:500}`,
	js: `
const get = id => document.getElementById(id)
const node = (tag, text, name) => {
	const el = document.createElement(tag)
	if (text) el.textContent = text
	if (name) el.className = name
	return el
}
const trips = () => d3.read("self")
const items = () => d3.read("items")
const contents = id => items().filter(r => r.values.list === id)
const editable = d3.writable("self") && d3.writable("items")
let selected, editing, busy = false
const current = () => trips().find(r => r.id === selected)
const progress = rows => rows.filter(r => r.values.checked).length + " of " + rows.length + " checked"
const save = async operation => {
	if (busy || !editable) return
	busy = true
	get("error").textContent = ""
	try { await operation() }
	catch(error) { get("error").textContent = error.message }
	finally { busy = false; render() }
}
const open = id => {
	selected = id
	editing = undefined
	get("quick").reset()
	get("error").textContent = ""
	render()
}
const edit = row => {
	editing = row
	const fields = get("details").elements
	fields.namedItem("item").value = row.values.name
	for (const k of ["quantity", "notes", "price"]) fields.namedItem(k).value = row.values[k] ?? ""
	render()
	fields.namedItem("item").focus()
}
const shoppingRow = r => {
	const v = r.values
	const line = node("div", "", v.checked ? "item done" : "item")
	const box = node("input")
	box.type = "checkbox"
	box.checked = v.checked
	box.disabled = !editable || busy
	const toggle = () => save(() => d3.update("items", r.id, r.version, {checked:!v.checked}))
	box.onchange = toggle
	const label = node("button", "", "label")
	label.append(node("b", v.name))
	const extra = [v.quantity, v.price !== "" && v.price != null ? "$" + Number(v.price).toFixed(2) : "", v.notes].filter(Boolean)
	if (extra.length) label.append(node("small", extra.join(" · ")))
	label.disabled = !editable
	label.onclick = () => edit(r)
	line.append(box, label)
	if (editable) {
		const button = node("button", "Edit", "quiet")
		button.onclick = () => edit(r)
		line.append(button)
		let start, suppress = false
		line.onpointerdown = e => { start = {x:e.clientX,y:e.clientY}; suppress = false }
		line.onpointermove = e => {
			if (!start || e.pointerType === "mouse" && !e.buttons) return
			const delta = e.clientX-start.x
			if (Math.abs(delta) > 12 && Math.abs(delta) > Math.abs(e.clientY-start.y)) {
				line.setPointerCapture(e.pointerId)
				label.style.transform = "translateX(" + Math.max(-64, Math.min(64,delta)) + "px)"
			}
		}
		line.onpointercancel = () => { start = null; label.style.transform = "" }
		line.onpointerup = e => {
			if (!start) return
			const delta = Math.abs(e.clientX-start.x)
			suppress = delta >= 45 && delta > Math.abs(e.clientY-start.y) * 1.5
			line.onpointercancel()
			if (suppress) toggle()
		}
		line.addEventListener("click", e => {
			if (suppress) { e.preventDefault(); e.stopPropagation(); suppress = false }
		}, true)
	}
	return line
}
const render = () => {
	const trip = current()
	get("index").hidden = !!trip
	get("trip").hidden = !trip
	get("newTrip").hidden = !editable
	if (!trip) {
		const list = get("trips")
		list.replaceChildren()
		if (!trips().length) list.append(node("small", "Start your first shopping list above."))
		for (const done of [false,true]) {
			const rows = trips().filter(r => r.values.complete === done)
			if (!rows.length) continue
			list.append(node("h3", done ? "Completed" : "Active"))
			for (const row of rows) {
				const children = contents(row.id)
				const link = node("button","", done ? "trip done" : "trip")
				const body = node("span", row.values.title)
				body.append(node("small",progress(children)))
				const bar = node("progress")
				bar.max = Math.max(1, children.length)
				bar.value = children.filter(r => r.values.checked).length
				link.append(body, bar, "›")
				link.onclick = () => open(row.id)
				list.append(link)
			}
		}
		return
	}
	const rows = contents(trip.id)
	get("title").textContent = trip.values.title
	get("progress").textContent = progress(rows) + (trip.values.complete ? " · Completed" : "")
	get("quick").hidden = !editable || !!editing
	get("details").hidden = !editing
	get("items").replaceChildren(...rows.map(shoppingRow))
	if (!rows.length) get("items").append(node("small","No items yet."))
	get("complete").hidden = get("again").hidden = !editable
	get("complete").textContent = trip.values.complete ? "Reopen trip" : "Complete trip"
}
const create = async (title, copies = []) => {
	const before = new Set(trips().map(r => r.id))
	if (before.size + items().length + 1 + copies.length > 500)
		throw Error("This app holds up to 500 lists and items. No new list was added.")
	await d3.insert("self", {title, complete:false})
	// Inserts publish through subscriptions, including optimistic offline writes.
	for (let i=0; i<80; i++) {
		const added = trips().filter(r => !before.has(r.id) && r.values.title === title)
		if (added.length > 1) break
		if (added.length === 1) {
			const list = added[0].id
			for (const r of copies) await d3.insert("items", {...r.values, list, checked:false})
			open(list)
			return
		}
		await new Promise(resolve => setTimeout(resolve, 50))
	}
	throw Error("Check All lists for the new trip before trying again.")
}
const action = (id, submit) => {
	const form = get(id), button = form.querySelector("button")
	button.type = "button"
	button.onclick = () => { if (form.reportValidity()) submit(form) }
	form.onkeydown = e => {
		if (e.key === "Enter" && !e.isComposing && e.target.tagName === "INPUT") {
			e.preventDefault()
			button.click()
		}
	}
}
action("newTrip", form => {
	const input = form.querySelector("input")
	const title = input.value.trim()
	if (title) save(async () => { await create(title); if(input.value.trim()===title) input.value = "" })
})
action("quick", form => {
	const input = form.querySelector("input")
	const name = input.value.trim()
	if (name) save(async () => {
		await d3.insert("items", {name, list:selected, checked:false, quantity:"", price:"", notes:""})
		if(input.value.trim()===name) input.value = ""
	})
})
action("details", element => {
	const form = new FormData(element)
	const name = form.get("item").trim()
	if (!name) return
	const row = editing
	save(async () => {
		await d3.update("items", row.id, row.version, {
			name, quantity:form.get("quantity"), price:form.get("price"), notes:form.get("notes")
		})
		editing = undefined
	})
})
get("back").onclick = () => open()
get("cancel").onclick = () => { editing = undefined; render() }
get("complete").onclick = () => save(async () => {
	const row = current()
	await d3.update("self", row.id, row.version, {complete:!row.values.complete})
	open()
})
get("again").onclick = () => save(() => create(current().values.title.slice(0,90) + " (new)", contents(selected)))
d3.subscribe("self", render)
d3.subscribe("items", render)`.trim(),
}
