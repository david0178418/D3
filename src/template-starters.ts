import { todoStarter } from "./todo-starter"
import type { SavedTemplate } from "./templates"
import { groceryProgram } from "./template-groceries"
import { observations } from "./template-observations"
import { dashboardFields, dashboardProgram } from "./dashboard/program"

// Stable IDs identify bundled designs and fictional relationships.
// No example identity is reused for an adopted app.
const exampleId = function (i: number) { return "5930df39-509a-40d5-91e7-" + String(i).padStart(12, "0") }
const grocery: SavedTemplate = {
	id: exampleId(1), version: 1,
	design: {
		title: "Grocery Lists", icon: "ShoppingCart",
		description: "Plan trips, check off groceries with a swipe, and shop again from an earlier list.",
		prompts: ["Hide prices", "Add an aisle to each item", "Show the total for each trip"],
		program: groceryProgram, views: [],
		fields: [{ name: "title", type: "string" }, { name: "complete", type: "boolean", default: false }],
		collections: [{ name: "items", fields: [
			{ name: "list", type: "string", references: "self" },
			{ name: "name", type: "string" },
			{ name: "checked", type: "boolean", default: false },
			{ name: "quantity", type: "string", default: "" },
			{ name: "price", type: "string", default: "" },
			{ name: "notes", type: "string", default: "" },
		] }],
	},
	examples: [
		{ id: exampleId(2), version: 1, values: { title: "Weekly shop", complete: false } },
		{ id: exampleId(3), version: 1, values: { title: "Picnic in the park", complete: true } },
		...[
			{ name: "Milk", quantity: "1 carton", price: "3.25", notes: "Whole milk" },
			{ name: "Apples", quantity: "6", price: "", notes: "" },
			{ name: "Oats", quantity: "1 bag", price: "4", notes: "" },
			{ name: "Lemonade", quantity: "2 bottles", price: "4.50", notes: "" },
			{ name: "Strawberries", quantity: "1 box", price: "", notes: "For the fruit salad" },
		].map((values, i) => ({
			id: exampleId(4 + i), version: 1, collection: "items",
			values: { ...values, list: exampleId(i < 3 ? 2 : 3), checked: i >= 2 },
		})),
	],
}

const tasks: SavedTemplate = {
	id: exampleId(9), version: 1,
	design: {
		title: "To-do List", icon: "ListChecks",
		description: "Keep a short checklist and see at a glance what’s left.",
		prompts: ["Group tasks by project", "Give each task a due date"],
		fields: todoStarter.fields, views: [], program: todoStarter.program,
	},
	examples: ["Water the plants", "Pick up library books", "Call the bike shop"].map((task, i) =>
		({ id: exampleId(10 + i), version: 1, values: { task, done: i === 2 } })),
}

const dashboard: SavedTemplate = {
	id: exampleId(13), version: 1,
	design: {
		title: "Dashboard", icon: "LayoutDashboard",
		description: "Arrange live views from your apps side by side. Choose the views after saving.",
		prompts: ["Use a single column", "Make the cards taller"],
		fields: dashboardFields, views: [], program: dashboardProgram,
	},
	examples: [],
}

// Keep the cover art with the bundled designs. The artwork is catalog
// metadata and is never copied into app code or sent to a provider.
const cover = function (background: string, shapes: string) {
	return "data:image/svg+xml," + encodeURIComponent(
		`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 135">
		<path fill="${background}" d="M0 0h240v135H0z"/>${shapes}</svg>`,
	)
}
export const starterCatalog = [
	{
		template: grocery,
		art: cover("#d6eadc", `<g transform="rotate(6 120 80)">
			<path fill="#669d74" d="M89 77Q56 50 71 24Q104 29 99 75"/>
			<path fill="#367962" d="M103 83Q83 37 106 13Q131 32 103 83"/>
			<rect x="146" y="6" width="27" height="87" rx="14" fill="#dca258" transform="rotate(21 159 50)"/>
			<path stroke="#fff0c0" stroke-width="4" d="M150 22l19 4m-24 10 17 4"/>
			<circle cx="126" cy="57" r="20" fill="#d96c51"/>
			<path fill="#245f52" d="M124 39q-4-20 14-20q3 16-14 20"/>
			<path fill="#fff6d7" d="M61 54h118l-13 65H74z"/>
			<path d="M95 66q0 49 50 0" stroke="#aa703d" stroke-width="5" fill="none" stroke-linecap="round"/>
		</g>`),
	},
	{
		template: tasks,
		art: cover("#f6dfb8", `<g transform="rotate(-9 120 76)" stroke-linecap="round" stroke-linejoin="round">
			<rect x="60" y="21" width="122" height="140" rx="10" fill="#d79c57"/>
			<rect x="56" y="16" width="122" height="140" rx="10" fill="#fffbef"/>
			<path stroke="#e5c7a2" stroke-width="6" d="M105 48h47m-47 28h32m-32 28h51"/>
			<path d="M73 47l6 6 11-14M73 76l6 6 11-14" stroke="#137767" stroke-width="4" fill="none"/>
			<rect x="74" y="97" width="14" height="14" rx="3" stroke="#bb652f" stroke-width="3" fill="none"/>
		</g>`),
	},
	{
		template: dashboard,
		art: cover("#e8e1f0", `<g transform="rotate(6 120 70)">
			<rect x="40" y="17" width="160" height="104" rx="10" fill="#fffcff"/>
			<path stroke="#d0bfdc" stroke-width="5" stroke-linecap="round" d="M56 32h60"/>
			<rect x="53" y="45" width="70" height="63" rx="6" fill="#d5eae0"/>
			<rect x="132" y="45" width="55" height="27" rx="5" fill="#fee1ab"/>
			<rect x="132" y="80" width="55" height="28" rx="5" fill="#cab1dc"/>
			<path d="M68 92V78m19 14V57m19 35V70" stroke="#2e7464" stroke-width="10"/>
		</g>`),
	},
	{
		template: observations,
		art: cover("#28446e", `<circle cx="118" cy="68" r="39" fill="#f3d099"/>
			<g fill="none" transform="rotate(-22 118 68)">
				<path stroke="#d99968" stroke-width="8" d="M82 57h72m-72 26h72"/>
				<path d="M155 56C230 62 203 83 118 83S6 62 81 56" stroke="#fff3ce" stroke-width="6"/>
			</g>
			<path fill="#ffedbb" d="M45 18l3 9 9 3-9 3-3 9-3-9-9-3 9-3zM195 80l3 11 11 3-11 3-3 11-3-11-11-3 11-3z"/>
			<g fill="#fff"><circle cx="72" cy="108" r="2"/><circle cx="160" cy="20" r="2"/><circle cx="21" cy="76" r="2"/></g>`),
	},
]
export const starterTemplates = starterCatalog.map(({ template }) => template)
