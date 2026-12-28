import { Script } from "node:vm"
import type { Program } from "./applications"
import { Denied } from "./denied"

// Some Bun versions defer parsing a vm.Script until it runs. Force an
// eager parse without evaluating the program, then enforce script syntax.
const parser = new Bun.Transpiler({ loader: "js" })
export const validateProgram = function (program: Program) {
	try {
		parser.transformSync(program.js)
		new Script(program.js)
	} catch {
		throw new Denied("The program contains invalid JavaScript. Check it or ask D3 to try again.")
	}
}
