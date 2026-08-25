<script lang="ts">
	import {
		HEAD_BODY_R_M,
		TARGET_MM_PER_WEEK,
		dripDrawing,
		headNozzleEnd,
		pipeRunLabel,
		pointInRing,
		polylineLengthM,
		ringCentroid
	} from '#lib';
	import type {
		DripDrawing,
		DripNetwork,
		DripSystem,
		Plot,
		PlotKind,
		Ring,
		Vec2,
		Yard
	} from '#lib';
	import type { HeadworksPart } from '#lib';
	import { Planner, plantable } from '../planner.svelte.ts';
	import { PLANTING_GLYPHS, PLANTING_LABELS } from '../planting.ts';
	import HeadworksStrip from './HeadworksStrip.svelte';
	import PipeRun from './PipeRun.svelte';

	let { planner, yard: given }: { planner: Planner; yard?: Yard } = $props();

	/**
	 * Normally we draw the yard the planner is working on. Hand a yard in and
	 * this is a preview of ground nobody has zoned yet: plots and the tap only,
	 * since heads, pipes and water all belong to the planner's yard.
	 */
	const yard = $derived(given ?? planner.yard);
	const preview = $derived(given !== undefined);

	/** Muted ground colors — the yard itself stays low-key under the data. */
	const PLOT_FILL: Record<PlotKind, string> = {
		lawn: '#b7cba4',
		bed: '#cbb391',
		'tree-well': '#cbb391',
		paving: '#e8e3d8',
		structure: '#efeae0'
	};

	const pts = (ring: Ring): string => ring.map(([x, y]) => `${x},${y}`).join(' ');
	const f = (n: number): number => Number(n.toFixed(3));

	/**
	 * Filled arc sector for a head. y grows down, so increasing angle turns
	 * clockwise on screen — which is SVG's sweep-flag 1 direction.
	 */
	function wedgePath(at: Vec2, r: number, startDeg: number, arcDeg: number): string {
		const a0 = (startDeg * Math.PI) / 180;
		const a1 = ((startDeg + arcDeg) * Math.PI) / 180;
		const large = arcDeg > 180 ? 1 : 0;
		const x0 = f(at[0] + r * Math.cos(a0));
		const y0 = f(at[1] + r * Math.sin(a0));
		const x1 = f(at[0] + r * Math.cos(a1));
		const y1 = f(at[1] + r * Math.sin(a1));
		return `M ${f(at[0])} ${f(at[1])} L ${x0} ${y0} A ${f(r)} ${f(r)} 0 ${large} 1 ${x1} ${y1} Z`;
	}

	interface Readout {
		px: number;
		py: number;
		name: string;
		water: string;
		target: string;
	}

	let readout: Readout | null = $state.raw(null);

	/** Where the pointer last was, in plan meters — what Enter picks. */
	let hover: Vec2 | null = $state.raw(null);

	function onPointerMove(event: PointerEvent): void {
		const svg = event.currentTarget as SVGSVGElement;
		const rect = svg.getBoundingClientRect();
		const [w, h] = yard.size;
		const x = ((event.clientX - rect.left) / rect.width) * w;
		const y = ((event.clientY - rect.top) / rect.height) * h;

		let mm = NaN;
		if (!preview) {
			const grid = planner.report.grid;
			const c = Math.floor((x - grid.origin[0]) / grid.cellM);
			const r = Math.floor((y - grid.origin[1]) / grid.cellM);
			if (c >= 0 && c < grid.cols && r >= 0 && r < grid.rows)
				mm = grid.mmPerWeek[r * grid.cols + c];
		}

		let plot: Plot | null = null;
		for (let i = yard.plots.length - 1; i >= 0; i--) {
			if (pointInRing([x, y], yard.plots[i].ring)) {
				plot = yard.plots[i];
				break;
			}
		}

		let target = '';
		if (plot) {
			target = plantable(plot)
				? `wants ${TARGET_MM_PER_WEEK[plot.kind]} mm/week`
				: `doesn't need watering`;
		}

		hover = [x, y];
		readout = {
			px: event.clientX - rect.left,
			py: event.clientY - rect.top,
			name: plot?.name ?? 'Open ground',
			water: Number.isFinite(mm)
				? `${mm.toFixed(1)} mm/week`
				: preview
					? 'no water planned yet'
					: 'no water counted here',
			target
		};
	}

	function onPlotKeydown(event: KeyboardEvent, plotId: string): void {
		if (event.key === 'Enter' || event.key === ' ') {
			event.preventDefault();
			planner.selectPlot(plotId);
		}
	}

	/**
	 * The tubing, resolved into continuous runs with their corners already
	 * decided — swept where the poly can sweep, square with a fitting dot where
	 * it cannot. Derived once per solve, not once per repaint.
	 */
	const drip: Array<{
		net: DripNetwork;
		drawing: DripDrawing;
		system: DripSystem | undefined;
		/** Where this zone's control-zone kit sits: the band-0 source cell. */
		kitAt: Vec2;
		name: string;
	}> = $derived(
		preview
			? []
			: planner.dripNets.map((net) => ({
					net,
					drawing: dripDrawing(net),
					system: planner.dripSystems.find((s) => s.zoneId === net.zoneId),
					kitAt: [
						net.grid.origin[0] + (net.source.col + 0.5) * net.grid.cellM,
						net.grid.origin[1] + (net.source.row + 0.5) * net.grid.cellM
					] as Vec2,
					name: planner.zones.find((z) => z.id === net.zoneId)?.name ?? 'Zone'
				}))
	);

	/** Straight-line distance, meters — what a supply run costs as the crow flies. */
	const spanM = (a: Vec2, b: Vec2): number => Math.hypot(b[0] - a[0], b[1] - a[1]);

	/**
	 * Where a zone's run tag hangs: the middle of its longest run. Every zone's
	 * kit sits at the tap, so tagging the kit would stack every chip in one
	 * corner; the middle of the longest run puts the name on the pipe it names.
	 */
	/** Half a run tag's height, meters — the chip is 0.9 m tall on the plan. */
	const TAG_HALF_H = 0.45;

	/** How wide a chip has to be to hold its name, meters. */
	const tagWidth = (name: string): number => name.length * 0.34 + 0.5;

	/**
	 * Put a run tag beside a point, nudged back inside the yard so a chip on a
	 * boundary run is still readable rather than half off the paper.
	 */
	function tagTransform(at: Vec2, name: string): string {
		const half = tagWidth(name) / 2;
		const [w, h] = yard.size;
		const x = Math.min(Math.max(at[0], half), Math.max(half, w - half));
		const y = Math.min(Math.max(at[1] - 0.85, TAG_HALF_H), Math.max(TAG_HALF_H, h - TAG_HALF_H));
		return `translate(${f(x)} ${f(y)})`;
	}

	function tagAt(drawing: DripDrawing, fallback: Vec2): Vec2 {
		let best: Vec2 | null = null;
		let bestLength = -1;
		for (const run of drawing.runs) {
			const length = polylineLengthM(run.points);
			if (length > bestLength) {
				bestLength = length;
				best = run.points[Math.floor(run.points.length / 2)];
			}
		}
		return best ?? fallback;
	}

	/**
	 * The smallest patch that gets its glyph drawn on the plan. Sixteen cells is
	 * a square meter of ground — under that the mark would sit on top of its own
	 * patch's edges and read as noise.
	 */
	const LABEL_MIN_CELLS = 16;

	/** Patches big enough to wear their glyph — and to be tabbed to. */
	const labelled = $derived(
		(planner.patchMap?.patches ?? []).filter((patch) => patch.cells >= LABEL_MIN_CELLS)
	);

	function onPlantingClick(event: MouseEvent): void {
		const rect = (event.currentTarget as SVGImageElement).getBoundingClientRect();
		const [w, h] = yard.size;
		planner.pickPatchAt([
			((event.clientX - rect.left) / rect.width) * w,
			((event.clientY - rect.top) / rect.height) * h
		]);
	}

	/** Enter on the layer picks whatever the pointer is over. */
	function onPlantingKeydown(event: KeyboardEvent): void {
		if ((event.key === 'Enter' || event.key === ' ') && hover) {
			event.preventDefault();
			planner.pickPatchAt(hover);
		}
	}

	function onPatchKeydown(event: KeyboardEvent, index: number): void {
		if (event.key === 'Enter' || event.key === ' ') {
			event.preventDefault();
			planner.pickPatch(labelled[index]);
		}
	}

	/** The part of the assembly at the tap whose card is open. */
	let pickedPart: HeadworksPart | null = $state.raw(null);

	/**
	 * The panel the assembly sits on, plan meters. It is a drawn object rather
	 * than more ground: eight labelled valves take real room, and a panel says
	 * "this is the gear, not another bed" at a glance. A leader ties it back to
	 * the tap it belongs to.
	 */
	const panel = $derived.by(() => {
		const { origin, unitM } = planner.headworksPlacement;
		const pad = 0.3 * unitM;
		const [w, h] = yard.size;
		const x0 = Math.max(0, origin[0] - pad);
		const y0 = Math.max(0, origin[1] - pad);
		const x1 = Math.min(w, origin[0] + planner.headworks.size[0] * unitM + pad);
		const y1 = Math.min(h, origin[1] + planner.headworks.size[1] * unitM + pad);
		return { x: x0, y: y0, w: x1 - x0, h: y1 - y0, r: 0.3 * unitM };
	});

	/** Where the leader meets the panel: the point on its border nearest the tap. */
	const leader = $derived.by((): Vec2 => {
		const [px, py] = yard.poc;
		return [
			Math.min(panel.x + panel.w, Math.max(panel.x, px)),
			Math.min(panel.y + panel.h, Math.max(panel.y, py))
		];
	});

	/**
	 * What the parts list calls that part — the list itself, looked up, never a
	 * second copy of the words. A part the list does not buy on its own line
	 * (the backflow, before any drip zone exists) says so instead.
	 */
	const pickedLine = $derived.by(() => {
		const item = pickedPart?.bomItem;
		if (item === undefined) return null;
		return planner.bom.find((line) => line.item === item) ?? null;
	});
</script>

<div class="board clay-well">
	<div class="inner">
		<svg
			viewBox="0 0 {yard.size[0]} {yard.size[1]}"
			role="group"
			aria-label="Plan of the yard"
			onpointermove={onPointerMove}
			onpointerleave={() => {
				readout = null;
				hover = null;
			}}
		>
			<defs>
				{#each yard.plots as plot (plot.id)}
					<clipPath id="clip-{plot.id}"><polygon points={pts(plot.ring)} /></clipPath>
				{/each}
			</defs>

			<!-- ground -->
			<rect x="0" y="0" width={yard.size[0]} height={yard.size[1]} fill="#ded6c4" />

			<!-- plots: every one clickable, unless this is a preview -->
			{#each yard.plots as plot (plot.id)}
				{#if preview}
					<polygon
						points={pts(plot.ring)}
						fill={PLOT_FILL[plot.kind]}
						stroke={plot.kind === 'structure' ? 'var(--clay-border)' : 'rgba(28, 25, 23, 0.28)'}
						vector-effect="non-scaling-stroke"
					/>
				{:else}
					<polygon
						class="plot"
						points={pts(plot.ring)}
						fill={PLOT_FILL[plot.kind]}
						stroke={plot.kind === 'structure' ? 'var(--clay-border)' : 'rgba(28, 25, 23, 0.28)'}
						vector-effect="non-scaling-stroke"
						role="button"
						tabindex="0"
						aria-label="{plot.name} — pick this plot"
						onclick={() => planner.selectPlot(plot.id)}
						onkeydown={(event) => onPlotKeydown(event, plot.id)}
					/>
				{/if}
			{/each}

			<!-- water heatmap -->
			{#if !preview && planner.layers.water && planner.heatmap.url}
				<image
					href={planner.heatmap.url}
					x="0"
					y="0"
					width={yard.size[0]}
					height={yard.size[1]}
					preserveAspectRatio="none"
					opacity="0.78"
					pointer-events="none"
				/>
			{/if}

			<!-- what could grow here: the planting, and a glyph on every patch big enough to read -->
			{#if !preview && planner.layers.plants && planner.plantingUrl}
				<image
					class="planting"
					href={planner.plantingUrl}
					x="0"
					y="0"
					width={yard.size[0]}
					height={yard.size[1]}
					preserveAspectRatio="none"
					opacity="0.72"
					role="button"
					tabindex="0"
					aria-label="What could grow here — click a patch to read it"
					onclick={onPlantingClick}
					onkeydown={onPlantingKeydown}
				/>
				<g pointer-events="none">
					{#each labelled as patch, i (patch.id)}
						<g
							class="patch-mark"
							role="button"
							tabindex="0"
							aria-label="{PLANTING_LABELS[patch.class]} — read this patch"
							aria-pressed={planner.pickedPatchId === patch.id}
							pointer-events="auto"
							onclick={() => planner.pickPatch(patch)}
							onkeydown={(event) => onPatchKeydown(event, i)}
						>
							<circle cx={patch.center[0]} cy={patch.center[1]} r="0.55" fill="transparent" />
							{#if planner.pickedPatchId === patch.id}
								<circle
									cx={patch.center[0]}
									cy={patch.center[1]}
									r="0.55"
									fill="none"
									stroke="var(--clay-ink)"
									stroke-width="0.08"
								/>
							{/if}
							<text class="glyph" x={patch.center[0]} y={patch.center[1]} text-anchor="middle"
								>{PLANTING_GLYPHS[patch.class]}</text
							>
						</g>
					{/each}
				</g>
			{/if}

			<!-- zone membership, selection, tree trunks — kept legible above the heatmap -->
			<g pointer-events="none">
				{#each yard.plots as plot (plot.id)}
					{@const zone = preview ? undefined : planner.zoneOf(plot.id)}
					{#if zone}
						<polygon
							points={pts(plot.ring)}
							fill="none"
							stroke={planner.zoneColor(zone.id).hex}
							stroke-width="0.24"
							clip-path="url(#clip-{plot.id})"
						/>
					{/if}
					{#if plot.kind === 'tree-well'}
						{@const [tx, ty] = ringCentroid(plot.ring)}
						<circle cx={tx} cy={ty} r="0.18" fill="#8a6f4d" />
					{/if}
				{/each}
				{#if !preview && planner.selectedPlot}
					<polygon
						points={pts(planner.selectedPlot.ring)}
						fill="none"
						stroke="var(--clay-ink)"
						stroke-width="0.14"
						stroke-linejoin="round"
					/>
				{/if}
			</g>

			<!-- pipe: material first, zone identity on the emitters and the run tags -->
			{#if !preview && planner.layers.drip}
				<g pointer-events="stroke">
					{#each drip as { net, drawing, system, kitAt } (net.zoneId)}
						<!--
							Supply to this zone's control-zone kit: 25 mm PVC, buried, and for
							now a straight line from the tap. T-009-02 routes it down real
							trenches; the linework it draws in will not change.
						-->
						<PipeRun
							cls="mainline"
							from={yard.poc}
							to={kitAt}
							label={pipeRunLabel('mainline', spanM(yard.poc, kitAt))}
						/>
						{#each drawing.runs as run, i (i)}
							<PipeRun
								cls="lateral-13mm"
								d={run.d}
								label={pipeRunLabel('lateral-13mm', polylineLengthM(run.points))}
							/>
						{/each}
						<!-- the ¼″ stub a point emitter jumps off the lateral on -->
						{#each system?.segments.filter((seg) => seg.class === 'feeder-6mm') ?? [] as seg (seg.id)}
							<PipeRun
								cls="feeder-6mm"
								from={seg.from}
								to={seg.to}
								label={pipeRunLabel('feeder-6mm', seg.lengthM)}
							/>
						{/each}
					{/each}
				</g>
				<g pointer-events="none">
					{#each drip as { net, drawing, system, kitAt, name } (net.zoneId)}
						{@const color = planner.zoneColor(net.zoneId).hex}
						{@const g = net.grid}
						<!-- a fitting the pipe really needs: a ring, so it never reads as an emitter -->
						{#each drawing.fittings as at, i (i)}
							<circle
								cx={at[0]}
								cy={at[1]}
								r="0.11"
								fill="var(--clay-surface-raised)"
								stroke="var(--clay-ink)"
								stroke-width="0.035"
							/>
						{/each}
						<!-- emitters: where the water actually leaves the pipe, in the zone color -->
						{#if system}
							{#each system.devices as device (device.id)}
								<circle cx={device.at[0]} cy={device.at[1]} r="0.11" fill={color} />
							{/each}
						{:else}
							{#each net.cells as cell (`${cell.col}:${cell.row}`)}
								{#if cell.emitter}
									<circle
										cx={g.origin[0] + (cell.col + 0.5) * g.cellM}
										cy={g.origin[1] + (cell.row + 0.5) * g.cellM}
										r="0.11"
										fill={color}
									/>
								{/if}
							{/each}
						{/if}
						<!-- the run tag: which zone this pipe belongs to, said on the pipe -->
						{@const tag = tagAt(drawing, kitAt)}
						{@const tagW = tagWidth(name)}
						<g class="run-tag" transform={tagTransform(tag, name)}>
							<rect x={-tagW / 2} y="-0.45" width={tagW} height="0.9" rx="0.45" fill={color} />
							<text x="0" y="0" text-anchor="middle">{name}</text>
						</g>
					{/each}
				</g>
			{/if}

			<!-- drip tape: a flat band down each row of a raised bed, ticked at its outlets -->
			{#if !preview && planner.layers.drip}
				<g pointer-events="stroke">
					{#each planner.tapes as tape (`${tape.zoneId}:${tape.plotId}`)}
						{#if tape.rows.length > 1}
							<PipeRun
								cls="lateral-13mm"
								from={tape.header.from}
								to={tape.header.to}
								label={pipeRunLabel('lateral-13mm', tape.header.lengthM)}
							/>
						{/if}
						{#each tape.rows as row (row.index)}
							<PipeRun
								cls="drip-tape"
								from={row.start}
								to={row.end}
								label={pipeRunLabel('drip-tape', row.lengthM)}
							/>
						{/each}
					{/each}
				</g>
				<g pointer-events="none">
					<!--
						A tape bed whose zone also has solved tubing is already tagged by that
						run — one name per zone, not one per piece of hardware.
					-->
					{#each planner.tapes.filter((tape) => !planner.dripNets.some((net) => net.zoneId === tape.zoneId)) as tape (`${tape.zoneId}:${tape.plotId}`)}
						{@const color = planner.zoneColor(tape.zoneId).hex}
						{@const tapeName = planner.zones.find((z) => z.id === tape.zoneId)?.name ?? 'Zone'}
						{@const mid = tape.rows[Math.floor(tape.rows.length / 2)]}
						{@const tagW = tagWidth(tapeName)}
						<g
							class="run-tag"
							transform={tagTransform(
								[(mid.start[0] + mid.end[0]) / 2, (mid.start[1] + mid.end[1]) / 2],
								tapeName
							)}
						>
							<rect x={-tagW / 2} y="-0.45" width={tagW} height="0.9" rx="0.45" fill={color} />
							<text x="0" y="0" text-anchor="middle">{tapeName}</text>
						</g>
					{/each}
				</g>
			{/if}

			<!-- sprinkler heads: wedge per head, overlaps darken where throws meet -->
			{#if !preview && planner.layers.heads}
				<g pointer-events="none">
					{#each planner.sprinklers as layout (layout.zoneId)}
						{@const color = planner.zoneColor(layout.zoneId).hex}
						{#each layout.heads as head (head.id)}
							{@const radius = head.radiusM}
							{#if head.arcDeg >= 360}
								<circle
									cx={head.at[0]}
									cy={head.at[1]}
									r={radius}
									fill={color}
									fill-opacity="0.12"
									stroke={color}
									stroke-opacity="0.45"
									vector-effect="non-scaling-stroke"
								/>
							{:else}
								<path
									d={wedgePath(head.at, radius, head.arcStartDeg, head.arcDeg)}
									fill={color}
									fill-opacity="0.12"
									stroke={color}
									stroke-opacity="0.45"
									vector-effect="non-scaling-stroke"
								/>
							{/if}
							<!--
								The head itself: a pop-up body with a nozzle tick down the
								middle of the arc it throws. A full circle has no middle worth
								pointing at, so it wears the body alone.
							-->
							{#if head.arcDeg < 360}
								{@const nozzle = headNozzleEnd(head.at, head.arcStartDeg, head.arcDeg)}
								<line
									x1={head.at[0]}
									y1={head.at[1]}
									x2={nozzle[0]}
									y2={nozzle[1]}
									stroke="var(--clay-ink)"
									stroke-width="0.05"
									stroke-linecap="round"
								/>
							{/if}
							<circle
								cx={head.at[0]}
								cy={head.at[1]}
								r={HEAD_BODY_R_M}
								fill={color}
								stroke="var(--clay-ink)"
								stroke-width="0.035"
							/>
						{/each}
					{/each}
				</g>
			{/if}

			<!-- the tap everything runs from -->
			<g pointer-events="none" transform="translate({yard.poc[0]} {yard.poc[1]})">
				<circle
					r="0.42"
					fill="var(--clay-surface-raised)"
					stroke="var(--clay-ink)"
					vector-effect="non-scaling-stroke"
				/>
				<path
					d="M 0 -0.22 C 0.17 -0.03 0.19 0.09 0 0.2 C -0.19 0.09 -0.17 -0.03 0 -0.22 Z"
					fill="var(--clay-primary)"
				/>
				<text class="tap-label" y="1.15" text-anchor="middle">Tap</text>
			</g>

			<!--
				The gear at the tap. Laid out in strip units by headworks.ts and put
				beside the point of connection here — the one transform between the
				assembly's own units and plan meters.
			-->
			{#if !preview && planner.headworks.parts.length > 0}
				{@const place = planner.headworksPlacement}
				<line
					class="leader"
					x1={f(yard.poc[0])}
					y1={f(yard.poc[1])}
					x2={f(leader[0])}
					y2={f(leader[1])}
					stroke="var(--clay-ink)"
					stroke-width="0.07"
					stroke-dasharray="0.3 0.22"
				/>
				<rect
					class="panel"
					x={f(panel.x)}
					y={f(panel.y)}
					width={f(panel.w)}
					height={f(panel.h)}
					rx={f(panel.r)}
					fill="var(--clay-surface)"
					fill-opacity="0.94"
					stroke="var(--clay-border)"
					vector-effect="non-scaling-stroke"
				/>
				<g transform="translate({f(place.origin[0])} {f(place.origin[1])}) scale({f(place.unitM)})">
					<HeadworksStrip
						works={planner.headworks}
						picked={pickedPart?.id ?? null}
						zoneColor={(zoneId) => planner.zoneColor(zoneId).hex}
						onpick={(part) => (pickedPart = part)}
					/>
				</g>
			{/if}
		</svg>

		{#if !preview && planner.busy}
			<div class="busy clay-chip" role="status">Laying pipe…</div>
		{/if}

		{#if !preview && planner.pickedPatch}
			<aside class="patch-card clay-surface">
				<p class="note">
					<span class="glyph-chip" aria-hidden="true"
						>{PLANTING_GLYPHS[planner.pickedPatch.class]}</span
					>{planner.pickedPatchNote}
				</p>
				<button
					class="clay-button clay-button--soft close"
					onclick={() => (planner.pickedPatchId = null)}>Close</button
				>
			</aside>
		{/if}

		{#if pickedPart}
			<aside class="part-card clay-surface" aria-live="polite">
				<div class="words">
					<p class="what">
						<span class="glyph-chip" aria-hidden="true">{pickedPart.glyph}</span>{pickedPart.label}
					</p>
					{#if pickedLine}
						<p class="line">
							<strong>{pickedLine.item}</strong> — {pickedLine.spec}. Buy {pickedLine.quantity}{pickedLine.unit ===
							'm'
								? ' m'
								: ''}.
						</p>
					{:else}
						<p class="line">Not a line of its own on the parts list — it comes with the kit.</p>
					{/if}
				</div>
				<button class="clay-button clay-button--soft close" onclick={() => (pickedPart = null)}
					>Close</button
				>
			</aside>
		{/if}

		{#if readout}
			<div class="readout clay-chip" style="left: {readout.px + 14}px; top: {readout.py + 14}px">
				<strong>{readout.name}</strong>
				<span>{readout.water}</span>
				{#if readout.target}<span>{readout.target}</span>{/if}
			</div>
		{/if}
	</div>
</div>

<style>
	.board {
		padding: 0.9rem;
	}

	.inner {
		position: relative;
	}

	svg {
		display: block;
		width: 100%;
		height: auto;
		aspect-ratio: 3 / 2;
		border-radius: var(--clay-radius-sm);
	}

	.plot {
		cursor: pointer;
		stroke-width: 1px;
	}
	.plot:focus-visible {
		outline: none;
		stroke: var(--clay-primary);
		stroke-width: 3px;
	}

	/* The run tag: zone identity, off the pipe and onto a chip beside it. */
	.run-tag text {
		font-family: var(--clay-font-body);
		font-size: 0.6px;
		font-weight: 700;
		fill: var(--clay-on-primary);
		dominant-baseline: central;
	}

	.tap-label {
		font-family: var(--clay-font-body);
		font-size: 0.72px;
		font-weight: 700;
		fill: var(--clay-ink);
	}

	.busy {
		position: absolute;
		left: 50%;
		top: 50%;
		transform: translate(-50%, -50%);
		padding: 0.6em 1.2em;
		font-weight: 700;
		color: var(--clay-ink);
	}

	.planting {
		cursor: pointer;
	}
	.planting:focus-visible {
		outline: 3px solid var(--clay-primary);
	}

	.patch-mark {
		cursor: pointer;
	}
	.patch-mark:focus-visible {
		outline: none;
	}
	.patch-mark:focus-visible .glyph {
		stroke: var(--clay-primary);
		stroke-width: 0.14px;
		paint-order: stroke fill;
	}
	.glyph {
		font-family: var(--clay-font-body);
		font-size: 0.7px;
		fill: var(--clay-surface-raised);
		stroke: rgba(28, 25, 23, 0.55);
		stroke-width: 0.06px;
		paint-order: stroke fill;
		dominant-baseline: central;
	}

	.patch-card {
		position: absolute;
		left: 0.6rem;
		bottom: 0.6rem;
		display: flex;
		align-items: flex-start;
		gap: 0.75rem;
		max-width: min(26rem, calc(100% - 1.2rem));
		padding: 0.75rem 0.9rem;
	}
	.patch-card .note {
		margin: 0;
		font-size: 0.92rem;
		line-height: 1.45;
		color: var(--clay-ink);
	}
	.glyph-chip {
		margin-right: 0.4em;
		font-size: 1.05em;
	}
	.patch-card .close {
		flex: none;
		padding: 0.3em 0.8em;
		font-size: 0.8rem;
	}

	/*
	 * Top-left, and drawn before the hover readout in the markup — so the
	 * readout that follows the pointer over the tap always paints on top of
	 * this card, never under it.
	 */
	.part-card {
		position: absolute;
		left: 0.6rem;
		top: 0.6rem;
		display: flex;
		align-items: flex-start;
		gap: 0.75rem;
		max-width: min(28rem, calc(100% - 1.2rem));
		padding: 0.7rem 0.9rem;
	}
	.part-card .what {
		margin: 0;
		font-size: 0.92rem;
		font-weight: 700;
		line-height: 1.4;
		color: var(--clay-ink);
	}
	.part-card .line {
		margin: 0.25rem 0 0;
		font-size: 0.82rem;
		line-height: 1.4;
		color: var(--clay-ink-soft);
	}
	.part-card .line strong {
		color: var(--clay-ink);
	}
	.part-card .close {
		flex: none;
		margin-left: auto;
		padding: 0.3em 0.8em;
		font-size: 0.8rem;
	}

	.readout {
		position: absolute;
		display: flex;
		flex-direction: column;
		gap: 0.1em;
		max-width: 15rem;
		padding: 0.45em 0.8em;
		font-size: 0.85rem;
		color: var(--clay-ink);
		pointer-events: none;
	}
	.readout span {
		color: var(--clay-ink-soft);
	}
</style>
