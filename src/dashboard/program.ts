import type { Field } from "../applications"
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

export const dashboardProgram = { html, css, js: js.trim() }
