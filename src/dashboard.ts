import { createApplication } from "./app-domain"
import type { ViewRef } from "./resource-views"
import type { Application, State } from "./shared"
import html from "./dashboard/body.html" with { type: "text" }
import css from "./dashboard/style.css" with { type: "text" }
import js from "./dashboard/view.js" with { type: "text" }

// The starter is ordinary, editable application code. Each copy has its own
// records and uses the same frame API as a dashboard built in a conversation.
export const createDashboard = function (
	state: Pick<State, "items">,
	now: number,
	initial: readonly ViewRef[] = [],
): Application {
	return createApplication(
		state,
		{
			title: "Dashboard",
			fields: [
				{ name: "resourceId", type: "string" },
				{ name: "viewId", type: "string" },
				{ name: "position", type: "number" },
				{ name: "columns", type: "number" },
				{ name: "height", type: "number" },
				{ name: "collapsed", type: "boolean" },
			],
			records: initial.map(({ resourceId, viewId }, position) => ({
				resourceId,
				viewId,
				position,
				columns: 6,
				height: 300,
				collapsed: false,
			})),
			program: { html, css, js },
		},
		now,
	)
}
