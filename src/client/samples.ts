// Repaint the same print at two times of day so even fine details line up.
const landscape = function (twilight: boolean) {
	const canvas = document.createElement("canvas")
	canvas.width = 1200
	canvas.height = 720
	const ctx = canvas.getContext("2d")
	if (!ctx) throw new Error("Could not draw the sample images.")
	const ink = twilight ? "#111637" : "#073033"
	const light = twilight ? "#ffe5b5" : "#fff7ca"
	const gradient = function (from: number, to: number, a: string, b: string) {
		const result = ctx.createLinearGradient(0, from, 0, to)
		result.addColorStop(0, a)
		result.addColorStop(1, b)
		return result
	}
	const shape = function (fill: string | CanvasGradient, path: string) {
		ctx.fillStyle = fill
		ctx.fill(new Path2D(path))
	}
	let seed = 1357
	const random = function () {
		seed = (seed * 16807) % 2147483647
		return seed / 2147483647
	}

	const sky = gradient(0, 435, twilight ? "#2d327b" : "#ee7054", twilight ? "#ffc079" : "#fff291")
	sky.addColorStop(0.6, twilight ? "#d67088" : "#ffb762")
	ctx.fillStyle = sky
	ctx.fillRect(0, 0, 1200, 440)
	ctx.fillStyle = light
	ctx.beginPath()
	ctx.arc(528, 237, 124, 0, 2 * Math.PI)
	ctx.fill()

	ctx.globalAlpha = 0.46
	shape(
		light,
		"M0 104 Q95 100 158 105 L267 114 H0 M247 124 H430 L352 119 M860 166 L995 156 L985 151 L1200 140 V166 M677 180 H1030 L825 174",
	)
	ctx.globalAlpha = 1
	shape(
		twilight ? "#ad5379" : "#ea7955",
		"M0 398 L277 222 L521 365 L580 337 L602 342 L731 241 L743 244 L808 197 L832 215 L884 227 L1200 413 V470 H0",
	)
	shape(
		twilight ? "#ffab84" : "#ffcb89",
		"M584 337 L732 241 L742 244 L808 197 L772 244 L751 249 L735 273 L729 259 L660 313 L674 292",
	)
	shape(
		twilight ? "#633c78" : "#b75351",
		"M0 129 L98 149 L225 228 L246 228 L323 296 L343 297 L437 350 L468 356 L588 434 H0",
	)
	shape(
		twilight ? "#413775" : "#385463",
		"M1200 89 L1040 201 L1021 203 L933 264 L912 266 L884 292 L751 344 L642 437 H1200",
	)
	shape(
		twilight ? "#242659" : "#176568",
		"M0 211 L167 331 L265 364 L390 438 H0 M1200 240 L962 365 L816 436 H1200",
	)

	ctx.fillStyle = gradient(430, 720, twilight ? "#f59186" : "#ffde84", twilight ? "#31357c" : "#0c8790")
	ctx.fillRect(0, 430, 1200, 290)
	for (let i = 0; i < 420; i++) {
		const dy = random() * 290
		ctx.fillStyle = random() < 0.42 ? ink : light
		ctx.globalAlpha = 0.19
		ctx.fillRect(random() * 1200, 430 + dy, random() * (15 + dy / 3), 1 + dy / 180)
	}
	ctx.fillStyle = light
	ctx.globalAlpha = 0.83
	for (let i = 0; i < 112; i++) {
		const dy = random() * 280
		ctx.fillRect(
			528 + (random() - 0.6) * (30 + dy * 0.9),
			430 + dy,
			8 + random() * (8 + dy * 0.31),
			random() * 4,
		)
	}
	ctx.globalAlpha = 1

	const pine = function (x: number, y: number, h: number) {
		ctx.save()
		ctx.translate(x, y)
		ctx.scale(h / 100, h / 100)
		shape(
			ink,
			"M0 -100 L6 -70 L3 -71 L11 -51 L6 -53 L15 -30 L9 -32 L20 -8 L1 -14 L1 3 H-1 L-1 -14 L-17 -10 L-9 -28 L-14 -26 L-6 -48 L-11 -46 L-3 -69 L-6 -67 Z",
		)
		ctx.restore()
	}
	shape(
		ink,
		"M0 355 L163 398 L370 450 H0 M1200 344 L881 444 L1200 448 M0 527 Q111 551 185 598 L426 720 H0 M1200 497 L1086 543 L1013 627 L887 652 L704 720 H1200",
	)
	for (let i = 0; i < 300; i++) {
		const x = random() * 300
		pine(x, 364 + x * 0.25, random() * 58 + 10)
		pine(1200 - x, 354 + x * 0.3, random() * 49 + 8)
	}
	for (let i = 0; i < 45; i++) {
		const x = random() * 232
		pine(x, 551 + x * 0.5, random() * (380 - x) + 50)
		pine(1200 - x, 526 + x * 0.65, random() * (364 - x) + 45)
	}
	shape(ink, "M0 700 H1200 V720 H0")
	for (const [x, y, size] of [
		[737, 119, 1],
		[819, 93, 0.64],
		[801, 129, 0.54],
	] as const) {
		ctx.save()
		ctx.translate(x, y)
		ctx.scale(size, size)
		shape(ink, "M-32 -10 Q-8 -8 0 1 Q13 -16 30 -16 Q7 -6 0 9 Q-16 -6 -32 -10")
		ctx.restore()
	}
	const pixels = ctx.getImageData(0, 0, 1200, 720)
	for (let i = 0; i < pixels.data.length; i += 4) {
		const grain = (random() - 0.5) * 21
		for (let c = i; c < i + 3; c++) pixels.data[c] = (pixels.data[c] ?? 0) + grain
	}
	ctx.putImageData(pixels, 0, 0)
	return canvas.toDataURL("image/jpeg", 0.91)
}

export const sampleImages = function (): [string, string] {
	return [landscape(false), landscape(true)]
}
