import { createApplication } from "./app-domain"
import type { ViewRef } from "./resource-views"
import type { Application, State } from "./shared"
import { dashboardCard, dashboardFields, dashboardProgram } from "./dashboard/program"

// The starter is ordinary, editable application code. Each copy has its own
// records and uses the same frame API as a dashboard built in a conversation.
export const createDashboard = function (
	state: Pick<State, "items">,
	now: number,
	initial: readonly ViewRef[] = [],
): Application {
	const app = createApplication(
		state,
		{
			title: "Dashboard",
			fields: dashboardFields,
			records: initial.map(dashboardCard),
			program: dashboardProgram,
		},
		now,
	)
	app.icon = "LayoutDashboard"
	return app
}
