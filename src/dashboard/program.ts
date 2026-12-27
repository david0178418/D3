import type { ViewRef } from "../resource-views"
import type { Field, Program } from "../applications"
import html from "./body.html" with { type: "text" }
import css from "./style.css" with { type: "text" }
import js from "./view.js" with { type: "text" }

export const dashboardFields: Field[] = [
	{ name: "resourceId", type: "string" },
	{ name: "viewId", type: "string" },
	{ name: "position", type: "number" },
	{ name: "columns", type: "number" },
	{ name: "height", type: "number" },
	{ name: "collapsed", type: "boolean" },
]

export const dashboardCard = function ({ resourceId, viewId }: ViewRef, position: number) {
	return { resourceId, viewId, position, columns: 6, height: 300, collapsed: false }
}

export const dashboardProgram = { html, css, js: js.trim() }

// Existing installations store their starter code verbatim. Recognize the
// previous copy exactly, without migrating it or matching user edits.
const previous = html
	.replace("Keep your work together", "Keep your views together")
	.replace("Add a list, chart or app from your Library or a conversation.", "Choose a resource from your library or a conversation to get started.")
	.replace("This dashboard is empty.", "No resources have been added.")
	.replace("Drag the grip to move a card", "Drag the grip to move a view")
	.replace("Add to dashboard", "Add resource")
	.replace("Change item", "Change view")

export const isDashboardProgram = function (program?: Program) {
	return program?.js === dashboardProgram.js && program.css === css && (program.html === html || program.html === previous)
}
