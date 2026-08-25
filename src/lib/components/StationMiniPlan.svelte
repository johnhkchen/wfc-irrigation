<script lang="ts">
	/**
	 * One station's patch of ground, drawn small enough to sit on a card.
	 *
	 * Same coordinates as the big plan — meters, y down, viewBox = the yard box
	 * — so a card and the plan above it read as the same yard. What changes is
	 * emphasis: this station's heads and pipe at full strength in the zone
	 * color, everything else ghosted so you can still see where you are.
	 */
	import {
		E as CONN_E,
		S as CONN_S,
		HEAD_BODY_R_M,
		LATERAL_PIPE_CLASS,
		MAINLINE_PIPE_CLASS,
		cellCenter,
		dripDrawing,
		headNozzleEnd,
		pipeRunLabel,
		polylineLengthM,
		valveBoxOf
	} from '#lib';
	import type { DripDrawing, PlotKind, Ring, Vec2 } from '#lib';
	import PipeRun from './PipeRun.svelte';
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

	/** How wide a valve box is drawn, meters — the same lid the big plan draws. */
	const VALVE_BOX_M = 0.6;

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

	/** Every head on the plan, by id — what a lateral's feed cell has to reach. */
	const headById = $derived(
		new Map(planner.sprinklers.flatMap((layout) => layout.heads.map((head) => [head.id, head])))
	);

	/**
	 * Every station's laterals, this one's marked as its own. Somebody else's run
	 * is still drawn — stepped back — because a card that showed only its own
	 * pipe would not say where in the yard's plumbing this valve sits.
	 */
	const laterals: Array<{
		stationId: string;
		own: boolean;
		drawing: DripDrawing;
		risers: Array<{ key: string; from: Vec2; to: Vec2; lengthM: number }>;
	}> = $derived(
		planner.laterals
			.filter((lateral) => lateral.net !== null)
			.map((lateral) => {
				const net = lateral.net!;
				return {
					stationId: lateral.stationId,
					own: lateral.stationId === station.id,
					drawing: dripDrawing(net, undefined, LATERAL_PIPE_CLASS, yard),
					risers: lateral.heads.flatMap((feed) => {
						const head = headById.get(feed.headId);
						if (!head) return [];
						const at = cellCenter(net.grid, feed.col, feed.row);
						const lengthM = Math.hypot(head.at[0] - at[0], head.at[1] - at[1]);
						if (lengthM < 1e-6) return [];
						return [{ key: feed.headId, from: at, to: head.at, lengthM }];
					})
				};
			})
	);

	/** The valve box this station's solenoid sits in — where its water arrives. */
	const myBox = $derived(valveBoxOf(planner.manifold, station.id));

	/**
	 * The mainline, leg by leg, with this station's takeoff picked out: every leg
	 * the water crosses to reach its box is its own; a leg that carries on to the
	 * other box is somebody else's. Legs run in the order the water takes them,
	 * so "up to and including mine" is a prefix.
	 */
	const mainline: Array<{ key: string; own: boolean; drawing: DripDrawing }> = $derived.by(() => {
		const runs = planner.manifold.runs.filter((run) => run.net !== null);
		const upto = myBox ? runs.findIndex((run) => run.toId === myBox.id) : -1;
		return runs.map((run, i) => ({
			key: `${run.fromId}->${run.toId}`,
			own: upto >= 0 && i <= upto,
			drawing: dripDrawing(run.net!, undefined, MAINLINE_PIPE_CLASS, yard)
		}));
	});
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

	<!--
		Drip pipe, in the same linework the big plan uses: 13 mm poly, ink, at its
		real width. What changes here is emphasis — this station's runs at full
		strength, everyone else's stepped back — and the zone color that used to
		ride on the pipe now rides on the emitter dots alone.
	-->
	{#each planner.dripNets as net (net.zoneId)}
		{@const netColor = planner.zoneColor(net.zoneId).hex}
		{@const g = net.grid}
		{#each net.cells as cell (`${cell.col}:${cell.row}`)}
			{@const cx = g.origin[0] + (cell.col + 0.5) * g.cellM}
			{@const cy = g.origin[1] + (cell.row + 0.5) * g.cellM}
			{@const own = isMyNet(net.zoneId) && myCells.has(`${cell.col}:${cell.row}`)}
			{#if cell.connections & CONN_E}
				<PipeRun
					cls="lateral-13mm"
					from={[cx, cy]}
					to={[cx + g.cellM, cy]}
					muted={!own}
					label={pipeRunLabel('lateral-13mm', g.cellM)}
				/>
			{/if}
			{#if cell.connections & CONN_S}
				<PipeRun
					cls="lateral-13mm"
					from={[cx, cy]}
					to={[cx, cy + g.cellM]}
					muted={!own}
					label={pipeRunLabel('lateral-13mm', g.cellM)}
				/>
			{/if}
			{#if cell.emitter}
				<circle
					class={own ? 'own' : 'ghost'}
					{cx}
					{cy}
					r="0.14"
					fill={own ? color : netColor}
					opacity={own ? 1 : GHOST}
				/>
			{/if}
		{/each}
	{/each}

	<!--
		The supply side, filtered to this card: the mainline legs the water crosses
		to reach this valve's box, and the 19 mm poly out to its own sprinklers.
		Everyone else's pipe stays on the card, stepped back, so the card still
		reads as a piece of the whole yard rather than a diagram of one valve.
	-->
	{#each mainline as leg (leg.key)}
		{#each leg.drawing.runs as run, i (i)}
			<PipeRun
				cls={MAINLINE_PIPE_CLASS}
				d={run.d}
				muted={!leg.own}
				label={pipeRunLabel(MAINLINE_PIPE_CLASS, polylineLengthM(run.points))}
			/>
		{/each}
	{/each}

	{#each laterals as lateral (lateral.stationId)}
		{#each lateral.drawing.runs as run, i (i)}
			<PipeRun
				cls={LATERAL_PIPE_CLASS}
				d={run.d}
				muted={!lateral.own}
				label={pipeRunLabel(LATERAL_PIPE_CLASS, polylineLengthM(run.points))}
			/>
		{/each}
		<!-- the riser: the last handspan from the trench up to the head -->
		{#each lateral.risers as riser (riser.key)}
			<PipeRun
				cls={LATERAL_PIPE_CLASS}
				from={riser.from}
				to={riser.to}
				muted={!lateral.own}
				label={pipeRunLabel(LATERAL_PIPE_CLASS, riser.lengthM)}
			/>
		{/each}
	{/each}

	<!-- where the valves live: this station's box drawn, the other stepped back -->
	{#each planner.manifold.boxes as box (box.id)}
		<rect
			class={myBox?.id === box.id ? 'own box' : 'ghost box'}
			x={f(box.at[0] - VALVE_BOX_M / 2)}
			y={f(box.at[1] - VALVE_BOX_M * 0.35)}
			width={f(VALVE_BOX_M)}
			height={f(VALVE_BOX_M * 0.7)}
			rx="0.08"
			fill="var(--clay-surface-raised)"
			stroke="var(--clay-ink)"
			stroke-width="0.05"
			opacity={myBox?.id === box.id ? 1 : GHOST}
		/>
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
			<g class={own ? 'own head' : 'ghost head'} opacity={own ? 1 : GHOST}>
				{#if head.arcDeg < 360}
					{@const nozzle = headNozzleEnd(head.at, head.arcStartDeg, head.arcDeg)}
					<line
						class="nozzle"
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
					class="body"
					cx={head.at[0]}
					cy={head.at[1]}
					r={HEAD_BODY_R_M}
					{fill}
					stroke="var(--clay-ink)"
					stroke-width="0.035"
				/>
			</g>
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
		/* The head glyph paints its own body and nozzle, so name them directly. */
		.own.head .body,
		.own.head .nozzle {
			fill: #000;
			stroke: #000;
		}
		.ghost.head .body,
		.ghost.head .nozzle {
			fill: #999;
			stroke: #999;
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
		/*
		 * A valve box is a lid, not a filled shape — on paper it has to stay an
		 * outline, or the `.own` rule above would paint it a solid black blob.
		 */
		.box {
			fill: #fff;
			opacity: 1;
		}
		.own.box {
			stroke: #000;
		}
		.ghost.box {
			stroke: #999;
		}
	}
</style>
