import todo from "../skills/todo-list/templates/starter.json"
import { fieldsSchema } from "./applications"
import type { SavedTemplate } from "./templates"
import { groceryProgram } from "./template-groceries"

// Stable IDs identify the two bundled designs and fictional relationships.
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
		fields: fieldsSchema.parse(todo.fields), views: [], program: todo.program,
	},
	examples: ["Water the plants", "Pick up library books", "Call the bike shop"].map((task, i) =>
		({ id: exampleId(10 + i), version: 1, values: { task, done: i === 2 } })),
}
export const starterTemplates = [grocery, tasks]
