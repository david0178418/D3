import { z } from "zod"
import { fieldsSchema, programSchema } from "./applications"
import text from "../skills/todo-list/templates/starter.json" with { type: "text" }

// Bun can bundle only one representation of this path. Keep the original
// text for the guidance budget and validate the same content for the gallery.
const schema = z.strictObject({ fields: fieldsSchema, rows: z.tuple([]), program: programSchema })
export const todoStarter = { text, ...schema.parse(JSON.parse(text)) }
