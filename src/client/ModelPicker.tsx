import { useState } from "react"
import { defaultEffort, selectedModel, type Cloud, type Effort, type ModelMenu } from "../providers"
import type { Workspace } from "../shared"
import { call } from "./api"

const effortNames: Record<Effort, string> = {
	none: "None", minimal: "Minimal", low: "Low", medium: "Medium", high: "High", xhigh: "Extra high", max: "Max",
}

export const modelLabel = function (menu?: ModelMenu) {
	const model = selectedModel(menu)
	return model && model.name + (menu?.effort ? " · " + effortNames[menu.effort] + " effort" : "")
}

type Props = { provider: Cloud; w: Workspace; reload: () => Promise<void>; disabled?: boolean }

export const ModelPicker = function ({ provider, w, reload, disabled }: Props) {
	const [saving, setSaving] = useState(false)
	const [error, setError] = useState("")
	const menu = provider === "ChatGPT" ? w.chatgpt : w.providerModels?.[provider]
	if (!w.desktop || !menu?.models.length) return null
	const model = selectedModel(menu)
	const change = async function (slug: string, effort?: Effort) {
		if (saving) return
		setSaving(true)
		setError("")
		try {
			await call("/provider", {
				provider, action: "select", model: slug, effort, providerSession: w.providerSession,
			})
		} catch (e) {
			setError(e instanceof Error && e.message ? e.message : "Couldn’t change the model. Try again.")
		} finally {
			await reload()
			setSaving(false)
		}
	}
	return (
		<div className="row model-picker">
			<label>
				Model
				<select disabled={disabled || saving} value={menu.selected ?? ""} onChange={({ target }) => {
					const next = menu.models.find(option => option.slug === target.value)
					if (next) void change(next.slug,
						menu.effort && next.efforts?.includes(menu.effort) ? menu.effort : defaultEffort(next))
				}}>
					{!model && <option value="" disabled>Choose a model</option>}
					{menu.models.map(({ slug, name }) => <option key={slug} value={slug}>{name}</option>)}
				</select>
			</label>
			{model && !!model.efforts?.length && (
				<label>
					Effort
					<select disabled={disabled || saving} value={menu.effort} onChange={({ target }) => {
						const effort = model.efforts?.find(level => level === target.value)
						if (effort) void change(model.slug, effort)
					}}>
						{model.efforts.map(level => <option key={level} value={level}>{effortNames[level]}</option>)}
					</select>
				</label>
			)}
			{saving && <span>Saving…</span>}
			{error && <span className="danger">{error}</span>}
		</div>
	)
}
