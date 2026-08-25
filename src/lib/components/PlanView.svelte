<script lang="ts">
	import { TARGET_MM_PER_WEEK, dripDrawing, pointInRing, ringCentroid } from '#lib';
	import type { DripDrawing, DripNetwork, Plot, PlotKind, Ring, Vec2, Yard } from '#lib';
	import { Planner, plantable } from '../planner.svelte.ts';
	import { PLANTING_GLYPHS, PLANTING_LABELS } from '../planting.ts';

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
	const drip: Array<{ net: DripNetwork; drawing: DripDrawing }> = $derived(
		preview ? [] : planner.dripNets.map((net) => ({ net, drawing: dripDrawing(net) }))
	);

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

			<!-- drip pipes -->
			{#if !preview && planner.layers.drip}
				<g pointer-events="none">
					{#each drip as { net, drawing } (net.zoneId)}
						{@const color = planner.zoneColor(net.zoneId).hex}
						{@const g = net.grid}
						{#each drawing.runs as run, i (i)}
							<path
								d={run.d}
								fill="none"
								stroke={color}
								stroke-width="0.08"
								stroke-linecap="round"
								stroke-linejoin="miter"
							/>
						{/each}
						<!-- a fitting the pipe really needs: a ring, so it never reads as an emitter -->
						{#each drawing.fittings as at, i (i)}
							<circle
								cx={at[0]}
								cy={at[1]}
								r="0.12"
								fill="var(--clay-surface-raised)"
								stroke={color}
								stroke-width="0.05"
							/>
						{/each}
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
							<circle cx={head.at[0]} cy={head.at[1]} r="0.15" fill={color} />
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
