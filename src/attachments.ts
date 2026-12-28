import { canBind, Denied, records } from "./bindings"
import { createApplication } from "./create-application"
import { fileBytes, fileLimits, fileType, type Attachment, type FileSelection } from "./files"
import { conversationPayload, type ConversationInput } from "./request-context"
import type { Item, State } from "./shared"

// Each file has its own ordinary dataset and viewer. A grant for one input
// never exposes the other attachments in the message.
const viewer = {
	html: "<main></main>",
	css: "main{display:grid;gap:12px;overflow-wrap:anywhere}img{max-width:100%;max-height:75vh}pre{white-space:pre-wrap}",
	js: `const main = document.querySelector("main")
	d3.subscribe("self", rows => {
		main.replaceChildren()
		for (const {file} of rows) {
			if (!file) continue
			const label = document.createElement("strong")
			label.textContent = file.name
			main.append(label)
			if (/^data:image\\/(jpeg|png|webp);/.test(file.url)) {
				const image = document.createElement("img")
				image.src = file.url
				main.append(image)
			} else if (/^data:(text\\/|application\\/json;)/.test(file.url)) {
				const text = document.createElement("pre")
				const bytes = atob(file.url.split(",")[1])
				text.textContent = new TextDecoder().decode(Uint8Array.from(bytes, c => c.charCodeAt(0)))
				main.append(text)
			} else {
				const info = document.createElement("span")
				info.textContent = file.url.slice(5, file.url.indexOf(";")) + " · Available to connected apps"
				main.append(info)
			}
		}
	})`,
}

const storeFile = function (state: Pick<State, "items">, file: Attachment, now: number) {
	const app = createApplication(state, {
		title: file.name, program: viewer,
		fields: [{ name: "filename", type: "string" }, { name: "type", type: "string" }, { name: "bytes", type: "number" }],
		records: [{ filename: file.name, type: fileType(file.url) ?? "", bytes: fileBytes(file.url) }],
	}, now)
	const data = state.items.find(i => i.id === app.data)
	const row = data?.kind === "data" && data.history[0]?.rows[0]
	if (!row || data?.kind !== "data") throw new Denied("Could not save this file.")
	row.file = file
	return { app: app.id, data: data.id }
}

export const saveFiles = function (state: Pick<State, "items">, files: Attachment[], now: number) {
	const error = fileLimits(files)
	if (error) throw new Denied(error)
	return files.map(file => storeFile(state, file, now))
}

export const selectedFile = function (items: Item[], ref: FileSelection): Attachment {
	if ("url" in ref) return ref
	const data = items.find(i => i.id === ref.data)
	const row = data?.kind === "data" && canBind(data) && records(data).find(r => r.id === ref.row)
	if (!row || row.version !== ref.version || !row.file)
		throw new Denied("A selected file changed or is unavailable. Review the attachments again.")
	return row.file
}

export const attachFiles = function (
	state: Pick<State, "items">, selected: FileSelection[], request: ConversationInput, now: number,
) {
	const files = selected.map(ref => selectedFile(state.items, ref))
	conversationPayload(request, files)
	const ids = selected.map(ref => "data" in ref ? ref.data : storeFile(state, ref, now).data)
	return { files, ids }
}
