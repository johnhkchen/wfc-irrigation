<script lang="ts">
	/**
	 * One station's patch of ground, drawn small enough to sit on a card.
	 *
	 * Same coordinates as the big plan — meters, y down, viewBox = the yard box
	 * — so a card and the plan above it read as the same yard. What changes is
	 * emphasis: this station's heads and pipe at full strength in the zone
	 * color, everything else ghosted so you can still see where you are.
	 */
	import { E as CONN_E, S as CONN_S } from '#lib';
	import type { PlotKind, Ring, Vec2 } from '#lib';
	import type { Station } from '../irrigation/stations.ts';
	import { Planner } from '../planner.svelte.ts';

	let { planner, station }: { planner: Planner; station: Station } = $props();

	/** Muted ground colors — the same ones the big plan paints with. */
	const PLOT_FILL: Record<PlotKind, string> = {
		lawn: '#b7cba4',
		bed: '#cbb391',
		'tree-well': '#cbb391',
		paving: '#e8e3d8',
		structure: '#efeae0'
	};

	/** How faint everything that is not this station goes. */
	const GHOST = 0.15;

	const yard = $derived(planner.yard);
	const color = $derived(planner.zoneColor(station.zoneId).hex);

	const pts = (ring: Ring): string => ring.map(([x, y]) => `${x},${y}`).join(' ');
	const f = (n: number): number => Number(n.toFixed(3));

	/**
	 * Filled arc sector for a head — the same wedge the big plan draws. y grows
	 * down, so increasing angle turns clockwise on screen, which is SVG's
	 * sweep-flag 1 direction.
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

	/** The heads on this valve, by id — everything else draws ghosted. */
	const mine = $derived(new Set(station.headIds ?? []));

	/** The pipe cells on this valve, keyed `col:row` within its own network. */
	const myCells = $derived(new Set((station.emitterCells ?? []).map((c) => `${c.col}:${c.row}`)));

	/** A drip station's cells belong to its zone's network, and only that one. */
	const isMyNet = (zoneId: string): boolean =>
		station.emitterCells !== undefined && zoneId === station.zoneId;
</script>

<svg
	class="mini"
	viewBox="0 0 {yard.size[0]} {yard.size[1]}"
	style="aspect-ratio: {yard.size[0]} / {yard.size[1]}"
	role="img"
	aria-label="Where this station waters"
>
	<!-- ground -->
	<rect class="ground" x="0" y="0" width={yard.size[0]} height={yard.size[1]} fill="#ded6c4" />

	{#each yard.plots as plot (plot.id)}
		<polygon
			class="plot"
			points={pts(plot.ring)}
			fill={PLOT_FILL[plot.kind]}
			stroke="rgba(28, 25, 23, 0.22)"
			vector-effect="non-scaling-stroke"
		/>
	{/each}

	<!-- drip pipe: this station's cells at full strength, the rest ghosted -->
	{#each planner.dripNets as net (net.zoneId)}
		{@const netColor = planner.zoneColor(net.zoneId).hex}
		{@const g = net.grid}
		{#each net.cells as cell (`${cell.col}:${cell.row}`)}
			{@const cx = g.origin[0] + (cell.col + 0.5) * g.cellM}
			{@const cy = g.origin[1] + (cell.row + 0.5) * g.cellM}
			{@const own = isMyNet(net.zoneId) && myCells.has(`${cell.col}:${cell.row}`)}
			{@const stroke = own ? color : netColor}
			{@const opacity = own ? 1 : GHOST}
			{#if cell.connections & CONN_E}
				<line
					x1={cx}
					y1={cy}
					x2={cx + g.cellM}
					y2={cy}
					class={own ? 'own' : 'ghost'}
					{stroke}
					{opacity}
					stroke-width="0.1"
					stroke-linecap="round"
				/>
			{/if}
			{#if cell.connections & CONN_S}
				<line
					x1={cx}
					y1={cy}
					x2={cx}
					y2={cy + g.cellM}
					class={own ? 'own' : 'ghost'}
					{stroke}
					{opacity}
					stroke-width="0.1"
					stroke-linecap="round"
				/>
			{/if}
			{#if cell.emitter}
				<circle class={own ? 'own' : 'ghost'} {cx} {cy} r="0.14" fill={stroke} {opacity} />
			{/if}
		{/each}
	{/each}

	<!-- heads: this station's throws drawn, everyone else's ghosted -->
	{#each planner.sprinklers as layout (layout.zoneId)}
		{@const layoutColor = planner.zoneColor(layout.zoneId).hex}
		{#each layout.heads as head (head.id)}
			{@const own = mine.has(head.id)}
			{@const fill = own ? color : layoutColor}
			{#if head.arcDeg >= 360}
				<circle
					class={own ? 'own throw' : 'ghost throw'}
					cx={head.at[0]}
					cy={head.at[1]}
					r={head.radiusM}
					{fill}
					fill-opacity={own ? 0.16 : GHOST * 0.16}
					stroke={fill}
					stroke-opacity={own ? 0.5 : GHOST * 0.5}
					vector-effect="non-scaling-stroke"
				/>
			{:else}
				<path
					class={own ? 'own throw' : 'ghost throw'}
					d={wedgePath(head.at, head.radiusM, head.arcStartDeg, head.arcDeg)}
					{fill}
					fill-opacity={own ? 0.16 : GHOST * 0.16}
					stroke={fill}
					stroke-opacity={own ? 0.5 : GHOST * 0.5}
					vector-effect="non-scaling-stroke"
				/>
			{/if}
			<circle
				class={own ? 'own' : 'ghost'}
				cx={head.at[0]}
				cy={head.at[1]}
				r="0.22"
				{fill}
				opacity={own ? 1 : GHOST}
			/>
		{/each}
	{/each}

	<!-- the tap everything runs from -->
	<circle
		class="tap"
		cx={yard.poc[0]}
		cy={yard.poc[1]}
		r="0.5"
		fill="var(--clay-surface-raised)"
		stroke="var(--clay-ink)"
		vector-effect="non-scaling-stroke"
	/>
</svg>

<style>
	.mini {
		display: block;
		width: 100%;
		height: auto;
		border-radius: var(--clay-radius-sm);
	}

	/*
	 * Ink on white. The ground tints and the zone color are screen comfort;
	 * on paper the only thing that has to survive is which pipe is THIS
	 * station's — black — and which is somebody else's — light gray.
	 */
	@media print {
		.mini {
			border: 1px solid #000;
			border-radius: 0;
		}
		.ground {
			fill: #fff;
		}
		.plot {
			fill: #fff;
			stroke: #000;
		}
		.own {
			fill: #000;
			stroke: #000;
			opacity: 1;
		}
		.ghost {
			fill: #999;
			stroke: #999;
			opacity: 1;
		}
		.throw {
			fill: none;
		}
		.ghost.throw {
			display: none;
		}
		.tap {
			fill: #fff;
			stroke: #000;
		}
	}
</style>
