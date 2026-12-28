import type { SavedTemplate } from "./templates"

export const observations: SavedTemplate = {
	id: "1fa2c636-28d4-40b9-ab97-7eba7c30cc25", version: 1,
	design: {
		title: "Observing Log", icon: "BookOpen",
		description: "Record what you saw in the night sky and look back over earlier sightings.",
		prompts: ["Add a location to each sighting", "Group observations by month"],
		fields: [
			{ name: "object", type: "string" },
			{ name: "date", type: "string" },
			{ name: "notes", type: "string", default: "" },
		],
		views: [],
		program: {
			html: `<header>✦ &nbsp; Observing Log</header>
			<form>
				<label>Object<input name="object" placeholder="What did you see?" required maxlength="120"></label>
				<label>Night<input type="date" name="date" required></label>
				<label>Observations<textarea name="notes" rows="3" placeholder="Describe the view"></textarea></label>
				<button type="button">Save sighting</button>
			</form>
			<output></output><main></main>`,
			css: `body{font:15px/1.5 system-ui;color:#213656;overflow-wrap:anywhere}
			header{background:#233d67;color:#fff5d9;font:25px Georgia;padding:20px;border-radius:13px}
			form:not([hidden]){display:flex;flex-wrap:wrap;gap:12px;padding:16px 0;align-items:end}
			label{display:grid;gap:4px;font-weight:600;flex:1;min-width:min(190px,100%)}
			label:last-of-type{flex-basis:100%}
			input,textarea,button{font:400 15px system-ui;padding:10px;border:1px solid #bcc9d9;border-radius:8px;min-width:0}
			button{background:#284975;color:white;cursor:pointer}button:disabled{opacity:.6}
			output{color:#9f3b1f}article{padding:15px 0;border-top:1px solid #ccd5e1}
			strong{font-size:18px}small{display:block;color:#52647e}p{margin:6px 0;white-space:pre-wrap}`,
			js: `const form = document.querySelector("form")
			const main = document.querySelector("main")
			const output = document.querySelector("output")
			const save = form.querySelector("button")
			form.hidden = !d3.writable("self")
			form.onkeydown = event => {
				if (event.key === "Enter" && !event.isComposing && event.target.tagName === "INPUT") {
					event.preventDefault()
					save.click()
				}
			}
			save.onclick = async () => {
				if (save.disabled || !form.reportValidity()) return
				save.disabled = true
				output.textContent = ""
				try {
					await d3.insert("self", Object.fromEntries(new FormData(form)))
					form.reset()
				} catch (error) { output.textContent = error.message }
				finally { save.disabled = false }
			}
			d3.subscribe("self", rows => {
				main.replaceChildren()
				if (!rows.length) main.textContent = "No sightings recorded yet."
				for (const {values} of rows.reverse().sort((a,b) => b.values.date.localeCompare(a.values.date))) {
					const card = document.createElement("article")
					for (const [tag, value] of [["strong",values.object],["small",values.date],["p",values.notes]]) {
						const element = document.createElement(tag)
						element.textContent = value
						card.append(element)
					}
					main.append(card)
				}
			})`,
		},
	},
	examples: [
		{ id: "4306e1e3-50f7-4dd9-9df1-c7b1eae2c874", version: 1,
			values: { object: "Saturn", date: "2025-10-18", notes: "Rings almost edge-on through the telescope." } },
		{ id: "46641cbb-fa2b-46b5-a44a-414c56269de4", version: 1,
			values: { object: "Pleiades", date: "2025-11-16", notes: "Counted six stars by eye and dozens with binoculars." } },
	],
}
