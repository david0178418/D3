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

export const isDashboardProgram = function (program?: Program) {
	return program?.js === dashboardProgram.js && program.css === css && program.html === html
}
