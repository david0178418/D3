import { latest, type Resource } from "./shared"
import type { Program } from "./applications"

// A converted checklist can return to its earlier layout while the records
// remain app-owned. Keep the editor outside the live rows so updates don't
// erase a draft. Use the version the owner actually opened for editing.
const editor = `
	const form=document.querySelector("fieldset")
	form.hidden=!d3.writable("self")
	const [label,aisle]=form.querySelectorAll("input")
	const [save,cancel,remove]=form.querySelectorAll("button")
	let editing
	const edit=row=>{
		if (form.disabled) return
		editing=row
		label.value=row?.values.label ?? ""
		aisle.value=row?.values.group ?? ""
		cancel.hidden=remove.hidden=!row
		save.textContent=row?"Save":"Add"
		if (row) label.focus()
	}
	const submit=async deleting=>{
		if (form.disabled || (!deleting && !label.value.trim())) return
		form.disabled=true
		const values={label:label.value.trim(),group:aisle.value.trim()}
		const error=document.querySelector("p")
		error.textContent=""
		try {
			if (!editing) await d3.insert("self",{...values,done:false})
			else if (deleting) await d3.remove("self",editing.id,editing.version)
			else {
				const changes=Object.entries(values).filter(([key,value])=>editing.values[key]!==value)
				if (changes.length) await d3.update("self",editing.id,editing.version,Object.fromEntries(changes))
			}
		} catch(e) { error.textContent=e.message }
		form.disabled=false
		if (!error.textContent) edit()
	}
	save.onclick=()=>submit(false)
	cancel.onclick=()=>edit()
	remove.onclick=()=>submit(true)
`

// Built-in resources have no saved JavaScript. Render their predefined view
// against "self" in the same isolated guest/recipient runtime as generated apps.
export const builtinProgram = function (resource: Resource, editable: boolean, variant?: "restored"): Program {
	const kind = latest(resource).kind
	if (kind === "compare")
		return {
			html: '<div><img><img></div><input type="range" min="0" max="100">',
			css: "body{margin:0}div{display:grid}img{grid-area:1/1;width:100%;max-height:78vh;object-fit:contain}input{width:98%;accent-color:#145e53}",
			js: `const slider=document.querySelector("input"), images=document.querySelectorAll("img")
			d3.subscribe("self", rows=>rows.forEach((row,i)=>images[i].src=row.values.image))
			slider.oninput=()=>images[1].style.clipPath="inset(0 0 0 "+slider.value+"%)"
			slider.oninput()`,
		}
	const list = kind === "list"
	const restore = list && editable && variant === "restored"
	return {
		html: "<main></main><p></p>" + (restore ? `<fieldset hidden>
			<input placeholder="New item" maxlength="200"><input placeholder="Group or aisle" maxlength="200">
			<button>Add</button><button hidden>Cancel</button><button hidden>Remove</button></fieldset>` : ""),
		css: `body{font:16px system-ui;color:#173635;margin:0}section{padding:10px 0;border-bottom:1px solid #ddd;white-space:pre-wrap;overflow-wrap:anywhere}
		small{display:block;color:#527370}input{accent-color:#145e53;margin-right:10px}meter{width:100%}p{color:#943720}` +
			(restore ? `fieldset{border:0;padding:0;min-width:0}fieldset input,button{margin:2px;padding:7px;border:1px solid #b7cec5;border-radius:6px;background:white;color:#145e53}
			fieldset input{box-sizing:border-box;width:calc(100% - 4px)}section button{float:right}` : ""),
		js: `const main=document.querySelector('main')${restore ? editor : ""}
		d3.subscribe('self', rows => {
			main.replaceChildren()
			const max=Math.max(1,...rows.map(r=>Math.abs(r.values.value || 0)))
			for (const row of rows) {
				const section=document.createElement('section')
				const v=row.values
				${
					list
						? `const check=document.createElement('input')
				check.type='checkbox'
				check.checked=v.done
				check.disabled=${!editable} || (typeof d3.writable==="function" && !d3.writable("self"))
				check.onchange=async () => {
					check.disabled=true
					try { await d3.update('self',row.id,row.version,{done:check.checked}) }
					catch(e) { check.checked=v.done; check.disabled=false; document.querySelector('p').textContent=e.message }
				}
				const group=document.createElement('small')
				group.textContent=v.group${restore ? `
				if(d3.writable("self")){
					const button=document.createElement("button")
					button.textContent="Edit"
					button.onclick=()=>edit(row)
					section.append(button)
				}` : ""}
				section.append(check,v.label,group)`
						: kind === "chart"
							? `const bar=document.createElement('meter')
				bar.max=max
				bar.value=Math.abs(v.value)
				section.append(v.label+' · '+v.value,bar)`
							: "section.textContent=v.text"
				}
				main.append(section)
			}
		})`,
	}
}
