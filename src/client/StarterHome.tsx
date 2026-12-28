import { ArrowUpRight, ChevronRight, Home } from "lucide-react"
import { section } from "../lifecycle"
import { starterCatalog } from "../template-starters"
import type { SavedTemplate } from "../templates"
import type { Panel } from "./api"
import { AppIcon, iconName } from "./AppIcons"
import type { Open } from "./Apps"
import { catalog } from "./item-labels"

export const Starters = function ({ choose }: { choose: (template: SavedTemplate) => void }) {
	return <div className="starter-gallery">
		{starterCatalog.map(({ template, art }) => (
			<button className="starter-tile" key={template.id} onClick={() => choose(template)}>
				<img src={art} />
				<span>
					<b>{template.design.title} <ArrowUpRight /></b>
					<small>{template.design.description}</small>
				</span>
			</button>
		))}
	</div>
}

export const StarterHome = function ({ w, send, busy, now, open }: Panel & { busy: boolean; now: number; open: Open }) {
	const recent = catalog(w, now)
		.filter(item => item.kind === "application" && !item.personalFor && section(item.life, now) === "active")
		.sort((a, b) => (w.appPreferences?.[b.id]?.recent ?? b.updated) - (w.appPreferences?.[a.id]?.recent ?? a.updated))
		.slice(0, 3)
	return <section className="stack intro">
		<small className="eyebrow">Home</small>
		{recent.length ? <>
			<h1>Pick up where you left off</h1>
			<p>Choose any app or view as Home to open it first on this device.</p>
			<div className="rows">
				{recent.map(entry => {
					const app = w.items.find(item => item.id === entry.id)
					return <div className="library-entry" key={entry.id}>
						<button className="grow" onClick={() => open(entry.id)}>
							<AppIcon icon={iconName(entry)} />
							<span className="grow">{entry.title}</span><ChevronRight />
						</button>
						{app?.kind === "application" && <button disabled={busy} onClick={() => send({
							op: "setHome", id: app.id, view: app.preferredView ?? app.defaultView ?? app.id,
						})}><Home /> Set as Home</button>}
					</div>
				})}
			</div>
		</> : <>
			<h1>What would you like to make?</h1>
			<p>Try an example privately or describe your idea. You’ll find saved apps in Apps.</p>
		</>}
	</section>
}
