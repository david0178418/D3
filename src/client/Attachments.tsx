import { FileText, X } from "lucide-react"
import { canBind, records } from "../bindings"
import { selectedFile } from "../attachments"
import { byteLimit, fileBytes, fileLimit, fileSchema, isPicture, type Attachment, type FileSelection } from "../files"
import type { Item } from "../shared"
import type { AIProvider } from "./RemoteAI"
import { conversationPayload, type ConversationInput } from "../request-context"

export type SelectedFile = { key: string; ref: FileSelection }

export const readFiles = async function (files: FileList, current: SelectedFile[]): Promise<SelectedFile[]> {
	const added = Array.from(files)
	if (added.length + current.length > fileLimit) throw Error("Attach up to " + fileLimit + " files per request.")
	const bytes = current.reduce((sum, { ref }) => sum + ("url" in ref ? fileBytes(ref.url) : 0), 0)
	if (added.reduce((sum, file) => sum + file.size, bytes) > byteLimit) throw Error("Attach up to 7 MB of files per request.")
	const read = async function (file: File) {
		const reader = new FileReader()
		const url = await new Promise<string>((resolve, reject) => {
			reader.onload = () => resolve(String(reader.result))
			reader.onerror = () => reject(Error("Could not read " + file.name + "."))
			reader.readAsDataURL(file.type ? file : file.slice(0, file.size, "application/octet-stream"))
		})
		const result = fileSchema.safeParse({ name: file.name, url })
		if (!result.success) throw Error("Check the format and filename of " + file.name + " (up to 200 characters).")
		if (isPicture(result.data)) {
			const image = new Image()
			image.src = url
			await image.decode().catch(() => { throw Error("Cannot open " + file.name + " as an image.") })
		}
		return { key: crypto.randomUUID(), ref: result.data }
	}
	return [...current, ...await Promise.all(added.map(read))]
}

export const fileReview = function (
	items: Item[], selected: SelectedFile[], provider: AIProvider | undefined,
	request: ConversationInput,
) {
	const files: Attachment[] = []
	try {
		for (const { ref } of selected) files.push(selectedFile(items, ref))
		if (files.length) {
			const { images } = conversationPayload(request, files)
			if (images?.length && provider && !provider.catalog.visionModels?.includes(provider.target.model))
				return { files, error: "This AI connection doesn’t report image support. Choose a vision model or save the files to Apps." }
		}
		return { files }
	} catch (e) {
		return { files, error: e instanceof Error ? e.message : "Check your files." }
	}
}

export const FileListPreview = function ({ files, remove }: {
	files: Attachment[]; remove?: (index: number) => void
}) {
	return <div className="file-selection">
		{files.map((file, index) => <div className="row" key={index}>
			{isPicture(file) ? <img src={file.url} /> : <FileText />}
			<span className="grow">{file.name}</span>
			<small>{Math.ceil(fileBytes(file.url) / 1000)} KB</small>
			{remove && <button className="plain" onClick={() => remove(index)}><X /></button>}
		</div>)}
	</div>
}

export const SavedFiles = function ({ items, selected, change }: {
	items: Item[]; selected: SelectedFile[]; change: (items: SelectedFile[]) => void
}) {
	const options = items.flatMap(item => {
		if (item.kind !== "data" || !canBind(item)) return []
		return records(item).flatMap(({ id, version, file }) => {
			if (!file || selected.some(({ ref }) => "data" in ref && ref.data === item.id && ref.row === id)) return []
			return [{ key: item.id + id, name: file.name, ref: { data: item.id, row: id, version } }]
		})
	})
	if (!options.length || selected.length >= fileLimit) return null
	return <select value="" onChange={event => {
		const option = options.find(item => item.key === event.target.value)
		if (option) change([...selected, option])
	}}>
		<option value="" disabled>Saved file…</option>
		{options.map(({ key, name }, index) => <option key={key} value={key}>
			{index + 1}. {name}
		</option>)}
	</select>
}
