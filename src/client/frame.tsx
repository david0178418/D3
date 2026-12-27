import { useState } from "react"
import { createRoot } from "react-dom/client"
import { Check, ChevronsLeftRight, Pencil, Plus } from "lucide-react"
import { imageSchema, viewSchema, type View, type Choice } from "../shared"
import { inputSchema, ready, type Input, type Reply } from "./frame.protocol"

const { port1, port2 } = new MessageChannel()
const send = function (reply: Reply) {
	port1.postMessage(reply)
}

type RenderProps = Input & { reply?: (reply: Reply) => void }

const Comparison = function ({ view, choice, revision, decidable, busy, reply = send }: RenderProps) {
	const [divider, setDivider] = useState(50)
	const [note, setNote] = useState("")
	if (view.kind !== "compare") return null
	const choose = function (index: 0 | 1) {
		reply({ type: "choose", revision, choice: { index, note: note.trim() } })
	}

	return (
		<>
			<div className="compare">
				<img src={view.images[1]} />
				<img src={view.images[0]} style={{ clipPath: `inset(0 ${100 - divider}% 0 0)` }} />
				{divider > 12 && <span className="badge">A</span>}
				{divider < 88 && <span className="badge b">B</span>}
				<div className="divider" style={{ left: divider + "%" }}>
					<ChevronsLeftRight />
				</div>
				<input
					type="range"
					min={0}
					max={100}
					value={divider}
					onChange={(e) => setDivider(e.target.valueAsNumber)}
				/>
			</div>
			<div className="positions">
				<button onClick={() => setDivider(100)}>Show A</button>
				<button onClick={() => setDivider(50)}>Split view</button>
				<button onClick={() => setDivider(0)}>Show B</button>
			</div>
			{choice && (
				<div className="choice">
					<b>Version {choice.index === 0 ? "A" : "B"} chosen</b>
					{choice.note && <div>{choice.note}</div>}
				</div>
			)}
			{decidable && (
				<>
					<input
						placeholder="Add a note with your choice (optional)"
						maxLength={1000}
						value={note}
						onChange={(e) => setNote(e.target.value)}
					/>
					<div className="buttons">
						<button disabled={busy} onClick={() => choose(0)}>
							Choose A
						</button>
						<button disabled={busy} onClick={() => choose(1)}>
							Choose B
						</button>
					</div>
				</>
			)}
		</>
	)
}

type Row = Extract<View, { kind: "list" }>["rows"][number]

const Editor = function ({
	original,
	save,
	cancel,
	remove,
	busy,
}: {
	original?: Row
	save: (row: Row) => void
	cancel?: () => void
	remove?: () => void
	busy: boolean
}) {
	const [label, setLabel] = useState(original?.label ?? "")
	const [group, setGroup] = useState(original?.group ?? "")
	const submit = function () {
		if (!label.trim() || busy) return
		save({ label: label.trim(), group: group.trim(), done: original?.done ?? false })
		setLabel("")
		setGroup("")
	}
	return (
		<div
			className={original ? "editor editing" : "editor"}
			onKeyDown={(e) => {
				if (e.key === "Enter" && e.target instanceof HTMLInputElement && !e.nativeEvent.isComposing) submit()
			}}
		>
			<input
				value={label}
				placeholder={original ? "Item" : "New item"}
				maxLength={200}
				onChange={(e) => setLabel(e.target.value)}
			/>
			<input
				value={group}
				placeholder="Group or aisle"
				maxLength={200}
				list="groups"
				onChange={(e) => setGroup(e.target.value)}
			/>
			<div className="buttons">
				{remove && (
					<button className="remove" disabled={busy} onClick={remove}>
						Remove
					</button>
				)}
				{cancel && (
					<button type="button" onClick={cancel}>
						Cancel
					</button>
				)}
				<button onClick={submit} disabled={!label.trim() || busy}>
					{original ? (
						"Save"
					) : (
						<>
							<Plus /> Add
						</>
					)}
				</button>
			</div>
		</div>
	)
}

const Checklist = function ({ view, rowIds, busy, revision, editable, reply = send }: RenderProps) {
	const [edit, setEdit] = useState<{ index: number; original: Row; id?: string }>()
	if (view.kind !== "list") return null
	const { rows } = view
	const groups = new Map<string, number[]>()
	rows.forEach(({ group }, index) => {
		const name = group.trim()
		const members = groups.get(name)
		if (members) members.push(index)
		else groups.set(name, [index])
	})
	const choices = Array.from(groups.keys()).filter(Boolean)
	const complete = rows.filter((row) => row.done).length
	const save = function (index: number, row: Row) {
		reply({ type: "item", index, row, revision })
		setEdit(undefined)
	}
	const conflict =
		edit &&
		(edit.id !== rowIds?.[edit.index] || JSON.stringify(edit.original) !== JSON.stringify(rows[edit.index]))

	return (
		<>
			<div className="progress">
				<b>
					{complete} of {rows.length} complete
				</b>
				<progress value={complete} max={rows.length || 1} />
			</div>
			{conflict && (
				<aside>
					This item changed. <button onClick={() => setEdit(undefined)}>Review the latest list</button>
				</aside>
			)}
			<datalist id="groups">
				{choices.map((group) => (
					<option key={group} value={group} />
				))}
			</datalist>
			{Array.from(groups, ([group, members]) => (
				<section key={group}>
					<h3 className={!group ? "unknown" : ""}>{group || "Unassigned"}</h3>
					{members.map((index) => {
						const row = rows[index]
						if (!row) return null
						if (editable && edit?.index === index && !conflict)
							return (
								<Editor
									key={index}
									original={row}
									save={(next) => save(index, next)}
									cancel={() => setEdit(undefined)}
									remove={rowIds ? () => {
										reply({ type: "remove", index, revision })
										setEdit(undefined)
									} : undefined}
									busy={busy}
								/>
							)
						const editRow = function () {
							setEdit({ index, original: row, id: rowIds?.[index] })
						}
						return (
							<div className="row" key={index}>
								<button
									disabled={!editable || busy}
									className={row.done ? "done" : ""}
									onClick={() => save(index, { ...row, done: !row.done })}
								>
									<span>{row.done && <Check />}</span>
									{row.label}
								</button>
								{editable && !group && (
									<select
										disabled={busy}
										value=""
										onChange={(event) => {
											if (event.target.value === "new") return editRow()
											const group = choices[Number(event.target.value)]
											if (group) save(index, { ...row, group })
										}}
									>
										<option disabled value="">Choose group</option>
										{choices.map((name, number) => <option key={name} value={number}>{name}</option>)}
										<option value="new">New group or aisle…</option>
									</select>
								)}
								{editable && (
									<button disabled={busy} title="Edit item" onClick={editRow}>
										<Pencil />
									</button>
								)}
							</div>
						)
					})}
				</section>
			))}
			{editable && rows.length < 500 && <Editor save={(row) => save(rows.length, row)} busy={busy} />}
		</>
	)
}

const Renderer = function (input: RenderProps) {
	const { view } = input
	switch (view.kind) {
		case "compare":
			return <Comparison {...input} />
		case "list":
			return <Checklist {...input} />
		case "document":
			return <article>{view.text}</article>
		case "chart": {
			const max = Math.max(...view.bars.map((item) => Math.abs(item.value))) || 1
			return (
				<div className="chart">
					{view.bars.map(({ label, value }, index) => (
						<section key={index}>
							<div>
								{label}
								<b>{value.toLocaleString()}</b>
							</div>
							<div>
								<span
									className={value < 0 ? "negative" : ""}
									style={{ width: (Math.abs(value) / max) * 100 + "%" }}
								/>
							</div>
						</section>
					))}
				</div>
			)
		}
	}
}

// Downloaded templates have neither a parent channel nor a remote data source.
const Offline = function ({ initial }: { initial: View }) {
	const [view, setView] = useState(initial)
	const [choice, setChoice] = useState<Choice>()
	const [error, setError] = useState("")
	const [bars, setBars] = useState(
		view.kind === "chart" ? view.bars.map((bar) => bar.label + " " + bar.value).join("\n") : "",
	)
	const reply = function (action: Reply) {
		if (action.type === "choose") setChoice(action.choice)
		if (action.type === "item" && view.kind === "list") {
			const rows = view.rows.slice()
			rows[action.index] = action.row
			setView({ kind: "list", rows })
		}
	}
	const replace = function (files: FileList | null) {
		if (!files?.[0] || !files[1] || files.length !== 2 || Array.from(files).some((f) => f.size > 3_200_000)) {
			setError("Select two PNG, JPEG or WebP files up to 3 MB each.")
			return
		}
		const reader = function (file: File) {
			return new Promise<string>((resolve, reject) => {
				const input = new FileReader()
				input.onerror = reject
				input.onload = () => {
					const image = imageSchema.safeParse(input.result)
					if (image.success) resolve(image.data)
					else reject()
				}
				input.readAsDataURL(file)
			})
		}
		void Promise.all([reader(files[0]), reader(files[1])])
			.then((images) => {
				setView({ kind: "compare", images })
				setChoice(undefined)
				setError("")
			})
			.catch(() => setError("Could not load these images."))
	}
	const updateChart = function () {
		const entries = bars
			.trim()
			.split("\n")
			.map((line) => {
				const parts = line.trim().split(/\s+/)
				const value = Number(parts.pop())
				return { label: parts.join(" "), value }
			})
		const parsed = viewSchema.safeParse({ kind: "chart", bars: entries })
		if (!parsed.success) return setError("Use a label followed by a number on each line.")
		setView(parsed.data)
		setError("")
	}
	return (
		<>
			<h2>D3 · Offline copy</h2>
			<p>Edits stay in this tab until you close or refresh it.</p>
			{view.kind === "compare" && (
				<label>
					Select a pair of images
					<input
						type="file"
						multiple
						accept="image/png,image/jpeg,image/webp"
						onChange={(e) => replace(e.target.files)}
					/>
				</label>
			)}
			{view.kind === "chart" && (
				<>
					<textarea rows={6} value={bars} onChange={(e) => setBars(e.target.value)} />
					<button onClick={updateChart}>Update chart</button>
				</>
			)}
			{error && <p>{error}</p>}
			{view.kind === "document" ? (
				<textarea
					rows={12}
					value={view.text}
					onChange={(e) => setView({ kind: "document", text: e.target.value })}
				/>
			) : (
				<Renderer
					view={view}
					choice={choice}
					revision={1}
					editable
					decidable={!choice}
					busy={false}
					reply={reply}
				/>
			)}
		</>
	)
}

const main = document.querySelector("main")
if (main && window.parent !== window) {
	const root = createRoot(main)
	port1.onmessage = function (event: MessageEvent<unknown>) {
		const result = inputSchema.safeParse(event.data)
		if (result.success) root.render(<Renderer {...result.data} />)
	}
	new ResizeObserver(() => send({ type: "height", height: main.offsetHeight })).observe(main)
	window.parent.postMessage(ready, location.origin, [port2])
}

const example = document.querySelector("#example")
if (main && example?.textContent && window.parent === window) {
	const initial = viewSchema.safeParse(JSON.parse(example.textContent))
	if (initial.success) createRoot(main).render(<Offline initial={initial.data} />)
}
