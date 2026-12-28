import { todoStarter } from "../src/todo-starter"
import todo from "./todo-list/SKILL.md" with { type: "text" }
import dashboard from "./dashboard/SKILL.md" with { type: "text" }
import liveData from "./dashboard/references/live-data.md" with { type: "text" }

// Static imports embed the allowlist in the host. A model never supplies a path.
export const bundledSkills = [
	{ document: todo, template: todoStarter.text, reference: "" },
	{ document: dashboard, template: "", reference: liveData },
]
