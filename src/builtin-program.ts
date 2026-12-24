import { latest, type Resource } from "./shared"
import type { Program } from "./applications"

// Built-in resources have no saved JavaScript. Render their predefined view
// against "self" in the same isolated guest/recipient runtime as generated apps.
export const builtinProgram = function (resource: Resource, editable: boolean): Program {
	const kind = latest(resource).kind
	const list = kind === "list"
	return {
		html: "<main></main><p></p>",
		css: `body{font:16px system-ui;color:#173635;margin:0}section{padding:10px 0;border-bottom:1px solid #ddd;white-space:pre-wrap;overflow-wrap:anywhere}
		small{display:block;color:#527370}input{accent-color:#145e53;margin-right:10px}meter{width:100%}p{color:#943720}`,
		js: `const main=document.querySelector('main')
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
				check.disabled=${!editable}
				check.onchange=async () => {
					check.disabled=true
					try { await d3.update('self',row.id,row.version,{done:check.checked}) }
					catch(e) { check.checked=v.done; check.disabled=false; document.querySelector('p').textContent=e.message }
				}
				const group=document.createElement('small')
				group.textContent=v.group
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
