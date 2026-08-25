<script lang="ts">
	import {
		HEAD_BODY_R_M,
		LATERAL_PIPE_CLASS,
		MAINLINE_PIPE_CLASS,
		TARGET_MM_PER_WEEK,
		cellCenter,
		dripDrawing,
		headNozzleEnd,
		pipeRunLabel,
		pointInRing,
		polylineLengthM,
		rectRing,
		ringCentroid,
		structureWalls,
		nearestOnRing,
		valveBoxOf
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
	import type { HeadworksPart, TapDeltaRow, TapWall } from '#lib';
	import { Planner, plantable } from '../planner.svelte.ts';
	import { PLANTING_GLYPHS, PLANTING_LABELS } from '../planting.ts';
	import CardSlot from './CardSlot.svelte';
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

	function onPlotKeydown(event: KeyboardEvent, plot: Plot): void {
		if (event.key === 'Enter' || event.key === ' ') {
			event.preventDefault();
			onPlotClick(plot);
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
		/** Where its water comes from: the valve box holding its solenoid. */
		feedAt: Vec2;
		name: string;
	}> = $derived(
		preview
			? []
			: planner.dripNets.map((net) => {
					const station = planner.stations.find(
						(s) => s.zoneId === net.zoneId && s.emitterCells !== undefined
					);
					const box = station ? valveBoxOf(planner.manifold, station.id) : null;
					return {
						net,
						drawing: dripDrawing(net),
						system: planner.dripSystems.find((s) => s.zoneId === net.zoneId),
						kitAt: [
							net.grid.origin[0] + (net.source.col + 0.5) * net.grid.cellM,
							net.grid.origin[1] + (net.source.row + 0.5) * net.grid.cellM
						] as Vec2,
						feedAt: box?.at ?? yard.poc,
						name: planner.zones.find((z) => z.id === net.zoneId)?.name ?? 'Zone'
					};
				})
	);

	/**
	 * How wide a valve box is drawn, meters. A jumbo box is about 0.6 × 0.4 m of
	 * lid, which is what this draws — small enough to sit under the headworks
	 * panel without competing with it.
	 */
	const VALVE_BOX_M = 0.6;

	/** Straight-line distance, meters — what a supply run costs as the crow flies. */
	const spanM = (a: Vec2, b: Vec2): number => Math.hypot(b[0] - a[0], b[1] - a[1]);

	// -----------------------------------------------------------------------
	// The supply side: mainline out to the valves, laterals out to the heads
	// -----------------------------------------------------------------------

	/**
	 * The buried mainline, leg by leg — tap → first valve box, box → box where
	 * the yard needs two. Drawn from the routed trench (manifold.ts), not from a
	 * straight line between the ends, and resolved as PVC so its corners keep
	 * their elbows instead of sweeping the way poly does.
	 */
	const mainline: Array<{ key: string; drawing: DripDrawing; lengthM: number }> = $derived(
		preview
			? []
			: planner.manifold.runs
					.filter((run) => run.net !== null)
					.map((run) => ({
						key: `${run.fromId}->${run.toId}`,
						drawing: dripDrawing(run.net!, undefined, MAINLINE_PIPE_CLASS),
						lengthM: run.lengthM
					}))
	);

	/** Every head on the plan, by id — what a lateral's feed cell has to reach. */
	const headById = $derived(
		new Map(planner.sprinklers.flatMap((layout) => layout.heads.map((head) => [head.id, head])))
	);

	/**
	 * One station's lateral run: the 19 mm poly tree from its valve, plus the
	 * short riser stub from each feed cell to the head standing on it. Without
	 * the stubs a head half a cell off the pipe reads as floating, which is the
	 * one thing this layer exists to prevent.
	 */
	const laterals: Array<{
		stationId: string;
		drawing: DripDrawing;
		risers: Array<{ key: string; from: Vec2; to: Vec2; lengthM: number }>;
	}> = $derived(
		preview
			? []
			: planner.laterals
					.filter((lateral) => lateral.net !== null)
					.map((lateral) => {
						const net = lateral.net!;
						return {
							stationId: lateral.stationId,
							drawing: dripDrawing(net, undefined, LATERAL_PIPE_CLASS),
							risers: lateral.heads.flatMap((feed) => {
								const head = headById.get(feed.headId);
								if (!head) return [];
								const at = cellCenter(net.grid, feed.col, feed.row);
								if (spanM(at, head.at) < 1e-6) return [];
								return [{ key: feed.headId, from: at, to: head.at, lengthM: spanM(at, head.at) }];
							})
						};
					})
	);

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
		const layer = event.currentTarget as SVGImageElement;
		const rect = layer.getBoundingClientRect();
		const [w, h] = yard.size;
		planner.pickPatchAt(
			[
				((event.clientX - rect.left) / rect.width) * w,
				((event.clientY - rect.top) / rect.height) * h
			],
			layer
		);
	}

	/** Enter on the layer picks whatever the pointer is over. */
	function onPlantingKeydown(event: KeyboardEvent): void {
		if ((event.key === 'Enter' || event.key === ' ') && hover) {
			event.preventDefault();
			planner.pickPatchAt(hover, event.currentTarget as Element);
		}
	}

	function onPatchKeydown(event: KeyboardEvent, index: number): void {
		if (event.key === 'Enter' || event.key === ' ') {
			event.preventDefault();
			planner.pickPatch(labelled[index], event.currentTarget as Element);
		}
	}

	/**
	 * Where a part of the assembly stands in plan meters — the strip is laid in
	 * its own units, and the card has to hang beside the glyph as drawn.
	 */
	function partAt(part: HeadworksPart): Vec2 {
		const { origin, unitM } = planner.headworksPlacement;
		return [origin[0] + part.at[0] * unitM, origin[1] + part.at[1] * unitM];
	}

	/** The part of the assembly at the tap whose card is open, if that is the card. */
	const pickedPart: HeadworksPart | null = $derived.by(() => {
		const card = planner.card;
		if (card?.kind !== 'part') return null;
		return planner.headworks.parts.find((part) => part.id === card.id) ?? null;
	});

	/** Open a part's card, or put it away again if it was the one showing. */
	function pickPart(part: HeadworksPart, opener: Element): void {
		planner.toggleCard({ kind: 'part', id: part.id, at: partAt(part) }, opener);
	}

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

	// -----------------------------------------------------------------------
	// Ground that must not be dug up
	// -----------------------------------------------------------------------

	/** What the tool is for, said the way you would say it to a neighbor. */
	const KEEP_OUT_TIP = 'Mark ground that must not be dug up — a deck, a slab, roots';

	/** The words on the chip that sits on hatched ground. */
	const NO_DIG = 'no digging here';

	/** A box smaller than this in either direction is a stray click, not a keep-out. */
	const MIN_KEEP_OUT_M = 0.3;

	/** How big a keep-out the keyboard drops, meters square. */
	const KEY_KEEP_OUT_M = 2;

	/**
	 * Every piece of hatched ground on the plan: plots someone flagged, and the
	 * standalone rings that belong to no plot. Hard standing is NOT in here —
	 * the house and the driveway already read as hard standing, and hatching
	 * them would bury the one thing the hatch is for: ground someone said stay
	 * off. `plotIsKeepOut` still refuses to trench them either way.
	 */
	const keepOuts: Array<{ key: string; ring: Ring; at: Vec2; ringIndex: number }> = $derived([
		...yard.plots
			.filter((plot) => plot.keepOut === true)
			.map((plot) => ({
				key: `plot-${plot.id}`,
				ring: plot.ring,
				at: ringCentroid(plot.ring),
				ringIndex: -1
			})),
		...(yard.keepOuts ?? []).map((ring, i) => ({
			key: `area-${i}`,
			ring,
			at: ringCentroid(ring),
			ringIndex: i
		}))
	]);

	/** The box being dragged out right now, or null between drags. */
	let draw: { from: Vec2; to: Vec2 } | null = $state.raw(null);

	/**
	 * The open-ground rect: it covers the yard exactly, so it is the one frame
	 * that turns screen pixels into plan meters no matter which element the
	 * pointer went down on — a plot, or the ground between them.
	 */
	let groundEl: SVGRectElement | undefined = $state.raw();

	function planPointOf(event: MouseEvent): Vec2 {
		const frame = groundEl ?? (event.currentTarget as SVGGraphicsElement);
		const rect = frame.getBoundingClientRect();
		const [w, h] = yard.size;
		return [
			((event.clientX - rect.left) / rect.width) * w,
			((event.clientY - rect.top) / rect.height) * h
		];
	}

	/** The topmost plot under a point, the way the hover readout picks one. */
	function plotAt(p: Vec2): Plot | null {
		for (let i = yard.plots.length - 1; i >= 0; i--) {
			if (pointInRing(p, yard.plots[i].ring)) return yard.plots[i];
		}
		return null;
	}

	const boxOf = (a: Vec2, b: Vec2) => ({
		x: Math.min(a[0], b[0]),
		y: Math.min(a[1], b[1]),
		w: Math.abs(b[0] - a[0]),
		h: Math.abs(b[1] - a[1])
	});

	function onDrawDown(event: PointerEvent): void {
		(event.currentTarget as SVGGraphicsElement).setPointerCapture(event.pointerId);
		const at = planPointOf(event);
		draw = { from: at, to: at };
	}

	function onDrawMove(event: PointerEvent): void {
		if (draw) draw = { from: draw.from, to: planPointOf(event) };
	}

	/**
	 * Letting go. A box that was really dragged out becomes a keep-out area; a
	 * press that went nowhere is a click, and marks whichever plot it landed on.
	 * Same gesture either way, so the tool works over the whole yard rather than
	 * only over the gaps between plots.
	 */
	function onDrawUp(event: PointerEvent): void {
		if (!draw) return;
		const { from } = draw;
		const to = planPointOf(event);
		draw = null;
		const box = boxOf(from, to);
		if (box.w >= MIN_KEEP_OUT_M || box.h >= MIN_KEEP_OUT_M) {
			planner.addKeepOut(rectRing(box.x, box.y, box.w, box.h));
			return;
		}
		const plot = plotAt(to);
		if (plot) planner.togglePlotKeepOut(plot.id);
	}

	/**
	 * No pointer to drag with: drop a 2 m square where the pointer last was —
	 * the middle of the yard if it has never been there — and let it be dragged
	 * out or dropped again from there.
	 */
	function onDrawKeydown(event: KeyboardEvent): void {
		if (event.key !== 'Enter' && event.key !== ' ') return;
		event.preventDefault();
		const [w, h] = yard.size;
		const at = hover ?? [w / 2, h / 2];
		const side = KEY_KEEP_OUT_M;
		const x = Math.min(Math.max(at[0] - side / 2, 0), Math.max(0, w - side));
		const y = Math.min(Math.max(at[1] - side / 2, 0), Math.max(0, h - side));
		planner.addKeepOut(rectRing(x, y, side, side));
	}

	function onAreaKeydown(event: KeyboardEvent, ringIndex: number): void {
		if (event.key === 'Enter' || event.key === ' ') {
			event.preventDefault();
			planner.removeKeepOut(ringIndex);
		}
	}

	/** Escape drops the box being drawn, then puts the tool down. */
	function onWindowKeydown(event: KeyboardEvent): void {
		if (event.key !== 'Escape' || preview) return;
		// The card is the topmost thing on the surface, so it goes first. (Its
		// own handler catches Escape while focus is inside it; this is the same
		// key pressed from anywhere else on the page.)
		if (planner.cardOpen) {
			planner.closeCard();
			return;
		}
		if (draw) {
			draw = null;
			return;
		}
		if (planner.tool !== 'select') planner.exitTool();
	}

	/**
	 * A click on a plot, from the keyboard or from the pointer in the ordinary
	 * tool. While the keep-out tool is in hand the pointer goes through
	 * `onDrawUp` instead — one gesture that can end as a box or as a plot — so
	 * this must not also fire, or the mark would go on and straight back off.
	 */
	function onPlotClick(plot: Plot): void {
		if (preview) return;
		if (planner.tool === 'keep-out') planner.togglePlotKeepOut(plot.id);
		else if (planner.tool === 'move-tap') {
			// No pointer, so no point: the spot on this plot's outline closest to
			// where the tap already is. On a building that is the nearest wall,
			// which is where a bib goes anyway.
			planner.moveTap(nearestOnRing(plot.ring, yard.poc) ?? ringCentroid(plot.ring));
		} else planner.selectPlot(plot.id);
	}

	/** A click on a plot with the pointer — the point itself is what was meant. */
	function onPlotPointer(event: MouseEvent, plot: Plot): void {
		if (preview) return;
		if (planner.tool === 'select') onPlotClick(plot);
		else if (planner.tool === 'move-tap') planner.moveTap(planPointOf(event));
	}

	function plotLabel(plot: Plot): string {
		if (planner.tool === 'move-tap') {
			return plot.kind === 'structure'
				? `${plot.name} — put the tap on this wall`
				: `${plot.name} — put the tap here, on open ground`;
		}
		if (planner.tool !== 'keep-out') return `${plot.name} — pick this plot`;
		return plot.keepOut
			? `${plot.name} — let this ground be dug again`
			: `${plot.name} — mark as no digging here`;
	}

	/** Half a no-digging chip, meters — same idea as a run tag, one size down. */
	const NO_DIG_W = NO_DIG.length * 0.28 + 0.6;
	const NO_DIG_HALF_H = 0.4;

	// -----------------------------------------------------------------------
	// Moving the tap
	// -----------------------------------------------------------------------

	/** What the tool is for, said the way you would say it to a neighbor. */
	const MOVE_TAP_TIP = 'Put the tap somewhere else — the whole plan is measured again from there';

	/** Every wall a tap could be bolted to. Only drawn while the tool is in hand. */
	const walls: TapWall[] = $derived(preview ? [] : structureWalls(yard));

	/** A click on ground nobody owns, while the tap is in hand. */
	function onTapGroundClick(event: MouseEvent): void {
		planner.moveTap(planPointOf(event));
	}

	/** No pointer to aim with: put it where the pointer last was, or in the middle. */
	function onTapGroundKeydown(event: KeyboardEvent): void {
		if (event.key !== 'Enter' && event.key !== ' ') return;
		event.preventDefault();
		const [w, h] = yard.size;
		planner.moveTap(hover ?? [w / 2, h / 2]);
	}

	/** Enter on the tap itself picks the tool up, the way clicking it does. */
	function onTapKeydown(event: KeyboardEvent): void {
		if (event.key !== 'Enter' && event.key !== ' ') return;
		event.preventDefault();
		planner.toggleTool('move-tap');
	}

	/**
	 * What the one floating card is showing right now, resolved down to the
	 * words and the spot on the plan it hangs beside. Null is a calm surface.
	 *
	 * The comparison card is held back while the pipe is still being laid: until
	 * the solve lands it would be comparing the old plan with itself, and a card
	 * that says "nothing changed" and then changes its mind is worse than no
	 * card at all.
	 */
	const card = $derived.by(() => {
		const open = preview ? null : planner.card;
		if (!open) return null;
		if (open.kind === 'part') {
			const part = pickedPart;
			return part ? { kind: 'part' as const, label: part.label, at: partAt(part) } : null;
		}
		if (open.kind === 'patch') {
			const patch = planner.pickedPatch;
			return patch
				? {
						kind: 'patch' as const,
						label: `${PLANTING_LABELS[patch.class]} — what could grow here`,
						at: patch.center
					}
				: null;
		}
		if (!planner.tapDelta || planner.busy) return null;
		return { kind: 'tap-delta' as const, label: 'What moving the tap did', at: null };
	});

	/** One figure of the comparison, signed, so a saving reads as a saving. */
	function signed(row: TapDeltaRow): string {
		const n = row.unit === 'each' ? Math.round(row.delta) : Math.round(row.delta * 10) / 10;
		const unit = row.unit === 'each' ? '' : ` ${row.unit}`;
		return `${n > 0 ? '+' : ''}${n}${unit}`;
	}

	/** Put a chip on hatched ground, nudged back inside the yard to stay readable. */
	function chipTransform(at: Vec2): string {
		const half = NO_DIG_W / 2;
		const [w, h] = yard.size;
		const x = Math.min(Math.max(at[0], half), Math.max(half, w - half));
		const y = Math.min(Math.max(at[1], NO_DIG_HALF_H), Math.max(NO_DIG_HALF_H, h - NO_DIG_HALF_H));
		return `translate(${f(x)} ${f(y)})`;
	}
</script>

<svelte:window onkeydown={onWindowKeydown} />

<div class="board clay-well">
	{#if !preview}
		<div class="toolbar" role="group" aria-label="Plan tools">
			<button
				class="clay-chip tool"
				aria-pressed={planner.tool === 'keep-out'}
				aria-label="Keep out — {KEEP_OUT_TIP}"
				title={planner.cardOpen ? undefined : KEEP_OUT_TIP}
				onclick={() => planner.toggleTool('keep-out')}
			>
				Keep out
			</button>
			<button
				class="clay-chip tool"
				aria-pressed={planner.tool === 'move-tap'}
				aria-label="Move the tap — {MOVE_TAP_TIP}"
				title={planner.cardOpen ? undefined : MOVE_TAP_TIP}
				onclick={() => planner.toggleTool('move-tap')}
			>
				Move the tap
			</button>
			{#if planner.tool === 'keep-out'}
				<p class="hint">
					Click a plot to mark it, or drag a box on open ground. Escape when you're done.
				</p>
			{:else if planner.tool === 'move-tap'}
				<p class="hint">
					Click where the tap should go. Walls are marked — a tap is bolted to one — and anywhere
					else works too, with a supply stub run out to it. Escape when you're done.
				</p>
			{/if}
		</div>
	{/if}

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
				<!--
					The drafting convention for ground you may not break: a diagonal
					hatch. Drawn in ink at low alpha rather than a fixed gray, so it
					holds on both the light and the dark clay ground, and pitched in
					plan meters so the spacing never changes with the board's size.
				-->
				<pattern
					id="keep-out-hatch"
					width="0.55"
					height="0.55"
					patternUnits="userSpaceOnUse"
					patternTransform="rotate(45)"
				>
					<line
						x1="0"
						y1="0"
						x2="0"
						y2="0.55"
						stroke="var(--clay-ink)"
						stroke-opacity="0.45"
						stroke-width="0.11"
					/>
				</pattern>
			</defs>

			<!-- ground -->
			<rect x="0" y="0" width={yard.size[0]} height={yard.size[1]} fill="#ded6c4" />

			<!--
				Open ground, while the keep-out tool is in hand: drawn UNDER the plots
				on purpose, so a click that lands on a plot still marks the plot and
				only a drag on ground nobody owns draws a new area.
			-->
			{#if !preview && planner.tool !== 'select'}
				{@const marking = planner.tool === 'keep-out'}
				<rect
					bind:this={groundEl}
					class="draw-ground"
					x="0"
					y="0"
					width={yard.size[0]}
					height={yard.size[1]}
					fill="transparent"
					role="button"
					tabindex="0"
					aria-label={marking
						? 'Open ground — drag a box to mark ground that must not be dug up, or press Enter to mark two metres square where the pointer is'
						: 'Open ground — click to put the tap here, or press Enter to put it where the pointer is. It will need a supply stub run out to it.'}
					onpointerdown={marking ? onDrawDown : undefined}
					onpointermove={marking ? onDrawMove : undefined}
					onpointerup={marking ? onDrawUp : undefined}
					onpointercancel={marking ? () => (draw = null) : undefined}
					onclick={marking ? undefined : onTapGroundClick}
					onkeydown={marking ? onDrawKeydown : onTapGroundKeydown}
				/>
			{/if}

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
						aria-label={plotLabel(plot)}
						aria-pressed={planner.tool === 'keep-out' ? plot.keepOut === true : undefined}
						onpointerdown={planner.tool === 'keep-out' ? onDrawDown : undefined}
						onpointermove={planner.tool === 'keep-out' ? onDrawMove : undefined}
						onpointerup={planner.tool === 'keep-out' ? onDrawUp : undefined}
						onpointercancel={planner.tool === 'keep-out' ? () => (draw = null) : undefined}
						onclick={(event) => onPlotPointer(event, plot)}
						onkeydown={(event) => onPlotKeydown(event, plot)}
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
					pointer-events={planner.tool === 'keep-out' ? 'none' : 'auto'}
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
							pointer-events={planner.tool === 'keep-out' ? 'none' : 'auto'}
							onclick={(event) => planner.pickPatch(patch, event.currentTarget as Element)}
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

			<!--
				Ground that must not be dug up. Hatched plots stay click-through so the
				plot underneath keeps answering; a standalone area is its own button
				while the tool is in hand, since it belongs to no plot and there is
				nothing else to click to take it back off.
			-->
			<g class="keep-out">
				{#each keepOuts as area (area.key)}
					{#if !preview && planner.tool === 'keep-out' && area.ringIndex >= 0}
						<polygon
							class="area"
							points={pts(area.ring)}
							fill="url(#keep-out-hatch)"
							stroke="var(--clay-ink)"
							stroke-opacity="0.5"
							stroke-width="0.07"
							role="button"
							tabindex="0"
							aria-label="Marked no digging here — press to let this ground be dug again"
							onclick={() => planner.removeKeepOut(area.ringIndex)}
							onkeydown={(event) => onAreaKeydown(event, area.ringIndex)}
						/>
					{:else}
						<polygon
							points={pts(area.ring)}
							fill="url(#keep-out-hatch)"
							stroke="var(--clay-ink)"
							stroke-opacity="0.5"
							stroke-width="0.07"
							pointer-events="none"
						/>
					{/if}
				{/each}
				<g pointer-events="none">
					{#each keepOuts as area (area.key)}
						<g class="no-dig" transform={chipTransform(area.at)}>
							<rect
								x={-NO_DIG_W / 2}
								y={-NO_DIG_HALF_H}
								width={NO_DIG_W}
								height={NO_DIG_HALF_H * 2}
								rx={NO_DIG_HALF_H}
								fill="var(--clay-surface-raised)"
								stroke="var(--clay-ink)"
								stroke-opacity="0.35"
								stroke-width="0.04"
							/>
							<text x="0" y="0" text-anchor="middle">{NO_DIG}</text>
						</g>
					{/each}
				</g>
			</g>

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

			<!--
				The supply side: the buried mainline out to the valve boxes, and the
				19 mm poly laterals from each valve out to its sprinklers. Drawn under
				the heads on purpose — pipe goes in the ground first, and a head glyph
				should sit ON its lateral rather than behind it. No zone color comes
				near any of it; these are materials, and they read as materials.
			-->
			{#if !preview && planner.layers.pipes}
				<g pointer-events={planner.tool === 'select' ? 'stroke' : 'none'}>
					{#each mainline as leg (leg.key)}
						{#each leg.drawing.runs as run, i (i)}
							<PipeRun
								cls={MAINLINE_PIPE_CLASS}
								d={run.d}
								label={pipeRunLabel(MAINLINE_PIPE_CLASS, polylineLengthM(run.points))}
							/>
						{/each}
					{/each}
					{#each laterals as lateral (lateral.stationId)}
						{#each lateral.drawing.runs as run, i (i)}
							<PipeRun
								cls={LATERAL_PIPE_CLASS}
								d={run.d}
								label={pipeRunLabel(LATERAL_PIPE_CLASS, polylineLengthM(run.points))}
							/>
						{/each}
						<!-- the riser: the last handspan from the trench up to the head -->
						{#each lateral.risers as riser (riser.key)}
							<PipeRun
								cls={LATERAL_PIPE_CLASS}
								from={riser.from}
								to={riser.to}
								label={pipeRunLabel(LATERAL_PIPE_CLASS, riser.lengthM)}
							/>
						{/each}
					{/each}
				</g>
				<!-- an elbow the mainline really needs: a ring, the way drip draws one -->
				<g pointer-events="none">
					{#each mainline as leg (leg.key)}
						{#each leg.drawing.fittings as at, i (i)}
							<circle
								cx={at[0]}
								cy={at[1]}
								r="0.11"
								fill="var(--clay-surface-raised)"
								stroke="var(--clay-ink)"
								stroke-width="0.035"
							/>
						{/each}
					{/each}
					{#each laterals as lateral (lateral.stationId)}
						{#each lateral.drawing.fittings as at, i (i)}
							<circle
								cx={at[0]}
								cy={at[1]}
								r="0.11"
								fill="var(--clay-surface-raised)"
								stroke="var(--clay-ink)"
								stroke-width="0.035"
							/>
						{/each}
					{/each}
					<!-- where the valves live: a box on the ground, drawn as a box -->
					{#each planner.manifold.boxes as box (box.id)}
						<rect
							x={f(box.at[0] - VALVE_BOX_M / 2)}
							y={f(box.at[1] - VALVE_BOX_M * 0.35)}
							width={f(VALVE_BOX_M)}
							height={f(VALVE_BOX_M * 0.7)}
							rx="0.08"
							fill="var(--clay-surface-raised)"
							stroke="var(--clay-ink)"
							stroke-width="0.05"
						/>
					{/each}
				</g>
			{/if}

			<!-- pipe: material first, zone identity on the emitters and the run tags -->
			{#if !preview && planner.layers.drip}
				<!--
					The pipe answers the pointer for its own labels — but not while a
					tool is in hand. A lateral runs down the middle of a narrow bed, and
					a click meant for the ground must not be caught by the pipe on it.
				-->
				<g pointer-events={planner.tool === 'select' ? 'stroke' : 'none'}>
					{#each drip as { net, drawing, system, kitAt, feedAt } (net.zoneId)}
						<!--
							Supply to this zone's control-zone kit: 25 mm PVC, buried, from the
							valve box its own solenoid sits in (manifold.ts) rather than from
							the tap. The trench out to that box is drawn by the pipes layer;
							this last hop is still a straight line.
						-->

						<PipeRun
							cls="mainline"
							from={feedAt}
							to={kitAt}
							label={pipeRunLabel('mainline', spanM(feedAt, kitAt))}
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

			<!--
				Where a tap may go, while it is in hand: every wall, marked. A bib is
				bolted through a wall, so these are the spots that need nothing else
				— everything else on the plan is still allowed and says what it costs.
			-->
			{#if !preview && planner.tool === 'move-tap'}
				<g class="walls" pointer-events="none">
					{#each walls as wall, i (i)}
						<line x1={f(wall.from[0])} y1={f(wall.from[1])} x2={f(wall.to[0])} y2={f(wall.to[1])} />
					{/each}
				</g>
			{/if}

			<!--
				The tap everything runs from — and, on a plan someone is working on,
				the handle for moving it. A preview draws the same mark and answers
				to nothing: there is no plan behind it to re-measure.
			-->
			{#snippet tapGlyph()}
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
			{/snippet}
			{#if preview}
				<g pointer-events="none" transform="translate({yard.poc[0]} {yard.poc[1]})">
					{@render tapGlyph()}
				</g>
			{:else}
				<g
					class="tap"
					transform="translate({yard.poc[0]} {yard.poc[1]})"
					role="button"
					tabindex="0"
					aria-label="Move the tap — {MOVE_TAP_TIP}"
					aria-pressed={planner.tool === 'move-tap'}
					pointer-events={planner.tool === 'select' ? 'auto' : 'none'}
					onclick={() => planner.toggleTool('move-tap')}
					onkeydown={onTapKeydown}
				>
					{#if !planner.cardOpen}<title>{MOVE_TAP_TIP}</title>{/if}
					{@render tapGlyph()}
				</g>
			{/if}

			<!--
				The gear at the tap. Laid out in strip units by headworks.ts and put
				beside the point of connection here — the one transform between the
				assembly's own units and plan meters.
			-->
			{#if !preview && planner.headworks.parts.length > 0}
				{@const place = planner.headworksPlacement}
				<line
					class="leader"
					pointer-events="none"
					x1={f(yard.poc[0])}
					y1={f(yard.poc[1])}
					x2={f(leader[0])}
					y2={f(leader[1])}
					stroke="var(--clay-ink)"
					stroke-width="0.07"
					stroke-dasharray="0.3 0.22"
				/>
				<!--
					The panel is drawn paper, not a target: the parts on it answer for
					themselves, so it must not stand between the pointer and the ground
					it happens to cover.
				-->
				<rect
					class="panel"
					pointer-events="none"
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
						tooltips={!planner.cardOpen}
						zoneColor={(zoneId) => planner.zoneColor(zoneId).hex}
						onpick={pickPart}
					/>
				</g>
			{/if}
			<!-- the box being dragged out right now -->
			{#if draw}
				{@const box = boxOf(draw.from, draw.to)}
				<rect
					x={f(box.x)}
					y={f(box.y)}
					width={f(box.w)}
					height={f(box.h)}
					fill="url(#keep-out-hatch)"
					stroke="var(--clay-ink)"
					stroke-width="0.09"
					stroke-dasharray="0.3 0.22"
					pointer-events="none"
				/>
			{/if}
		</svg>

		{#if !preview && planner.busy}
			<div class="busy clay-chip" role="status">Laying pipe…</div>
		{/if}

		<!--
			The one floating card. Whatever the plan has to say at length says it
			here, one thing at a time — see CardSlot for where it lands and how it
			behaves while it is up.
		-->
		{#if card}
			<CardSlot
				label={card.label}
				at={card.at}
				size={yard.size}
				opener={planner.cardOpener}
				onclose={() => planner.closeCard()}
			>
				{#if card.kind === 'patch' && planner.pickedPatch}
					<p class="note">
						<span class="glyph-chip" aria-hidden="true"
							>{PLANTING_GLYPHS[planner.pickedPatch.class]}</span
						>{planner.pickedPatchNote}
					</p>
				{:else if card.kind === 'part' && pickedPart}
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
				{:else if card.kind === 'tap-delta' && planner.tapDelta}
					<p class="what">{planner.tapDelta.sentence}</p>
					{#if planner.tapNote}
						<p class="note">{planner.tapNote}</p>
					{/if}
					<dl>
						{#each planner.tapDelta.rows as row (row.what)}
							<div>
								<dt>{row.what}</dt>
								<dd>{signed(row)}</dd>
							</div>
						{/each}
					</dl>
				{/if}
			</CardSlot>
		{/if}

		<!--
			What the marking costs: ground a zone waters that no trench can reach.
			It steps aside while a card is up — the card is what you just asked
			for, and two things floating over the yard is one too many.
		-->
		{#if !preview && !planner.cardOpen && planner.blockedNotes.length > 0}
			<aside class="blocked-card clay-surface" role="status" aria-live="polite">
				<p class="what">No pipe can get there</p>
				<ul>
					{#each planner.blockedNotes as note (note)}
						<li>{note}</li>
					{/each}
				</ul>
			</aside>
		{/if}

		{#if readout && !planner.cardOpen}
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

	/*
	 * What goes inside the one floating card (CardSlot). The slot itself owns
	 * where it lands and its Close button; these are the words in it.
	 */
	.what {
		margin: 0;
		font-size: 0.92rem;
		font-weight: 700;
		line-height: 1.4;
		color: var(--clay-ink);
	}
	.note {
		margin: 0;
		font-size: 0.9rem;
		line-height: 1.45;
		color: var(--clay-ink);
	}
	.what + .note {
		margin-top: 0.3rem;
		font-size: 0.82rem;
		color: var(--clay-ink-soft);
	}
	.line {
		margin: 0.25rem 0 0;
		font-size: 0.82rem;
		line-height: 1.4;
		color: var(--clay-ink-soft);
	}
	.line strong {
		color: var(--clay-ink);
	}
	.glyph-chip {
		margin-right: 0.4em;
		font-size: 1.05em;
	}

	/* The five figures a tap move changes, each on its own pressed pill. */
	dl {
		display: flex;
		flex-wrap: wrap;
		gap: 0.3rem 0.5rem;
		margin: 0.55rem 0 0;
	}
	dl div {
		display: flex;
		align-items: baseline;
		gap: 0.35em;
		border-radius: var(--clay-radius-pill);
		padding: 0.15em 0.7em;
		background: var(--clay-surface-raised);
		box-shadow: var(--clay-shadow-pressed);
	}
	dt {
		font-size: 0.76rem;
		color: var(--clay-ink-soft);
	}
	dd {
		margin: 0;
		font-size: 0.82rem;
		font-weight: 700;
		font-variant-numeric: tabular-nums;
		color: var(--clay-ink);
	}

	/* The plan's own toolbar — what a click on the board does. */
	.toolbar {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.5rem;
		margin-bottom: 0.7rem;
	}
	.tool {
		border: none;
		padding: 0.35em 0.9em;
		font-family: var(--clay-font-body);
		font-size: 0.85rem;
		font-weight: 700;
		color: var(--clay-ink);
		cursor: pointer;
		transition: var(--clay-press);
	}
	.tool[aria-pressed='true'] {
		box-shadow: var(--clay-shadow-pressed);
		background: color-mix(in srgb, var(--clay-primary) 14%, var(--clay-surface-raised));
	}
	.hint {
		margin: 0;
		font-size: 0.8rem;
		color: var(--clay-ink-soft);
	}

	.draw-ground {
		cursor: crosshair;
	}
	.draw-ground:focus-visible {
		outline: 2px dashed var(--clay-primary);
		outline-offset: -2px;
	}

	.keep-out .area {
		cursor: pointer;
	}
	.keep-out .area:focus-visible {
		outline: none;
		stroke: var(--clay-primary);
		stroke-opacity: 1;
		stroke-width: 3px;
		vector-effect: non-scaling-stroke;
	}
	.no-dig text {
		font-family: var(--clay-font-body);
		font-size: 0.48px;
		font-weight: 700;
		fill: var(--clay-ink);
		dominant-baseline: central;
	}

	/* Where a tap may go: the walls, marked while the tool is in hand. */
	.walls line {
		stroke: var(--clay-primary);
		stroke-width: 0.22px;
		stroke-linecap: round;
		stroke-dasharray: 0.7px 0.35px;
	}

	.tap {
		cursor: pointer;
	}
	.tap:focus-visible {
		outline: none;
	}
	.tap:focus-visible circle {
		stroke: var(--clay-primary);
		stroke-width: 3px;
	}

	/* What the marking costs: ground a zone waters that no trench can reach. */
	.blocked-card {
		position: absolute;
		right: 0.6rem;
		top: 0.6rem;
		max-width: min(24rem, calc(100% - 1.2rem));
		padding: 0.7rem 0.9rem;
	}
	.blocked-card .what {
		margin: 0;
		font-size: 0.9rem;
		font-weight: 700;
		color: var(--clay-ink);
	}
	.blocked-card ul {
		margin: 0.25rem 0 0;
		padding-left: 1.1em;
	}
	.blocked-card li {
		font-size: 0.82rem;
		line-height: 1.4;
		color: var(--clay-ink-soft);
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
