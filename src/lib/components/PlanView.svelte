<script lang="ts">
	import {
		HEAD_BODY_R_M,
		HOSE_LEGEND_WORDS,
		HOSE_LINEWORK,
		OVERLAND_DRIP_LEGEND_WORDS,
		hosePath,
		LATERAL_PIPE_CLASS,
		MAINLINE_PIPE_CLASS,
		TARGET_MM_PER_WEEK,
		dripDrawing,
		swingPath,
		headNozzleEnd,
		pipeRunLabel,
		pointInRing,
		polylineLengthM,
		rectRing,
		ringCentroid,
		structureWalls,
		nearestOnRing,
		placeTimer,
		HEADWORKS_GLYPHS,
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
	import type { TapDeltaRow, TapWall } from '#lib';
	import { Planner, plantable } from '../planner.svelte.ts';
	import { PLANTING_GLYPHS, PLANTING_LABELS } from '../planting.ts';
	import CardSlot from './CardSlot.svelte';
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
						drawing: dripDrawing(net, undefined, undefined, yard),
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
						drawing: dripDrawing(run.net!, undefined, MAINLINE_PIPE_CLASS, yard),
						lengthM: run.lengthM
					}))
	);

	/**
	 * One station's lateral run: the 19 mm poly tree from its valve, plus the
	 * last eighteen inches out to each head — the swing assembly (T-023-01),
	 * drawn as the short bowed flex it is rather than as more lateral.
	 */
	const laterals: Array<{
		stationId: string;
		drawing: DripDrawing;
		swings: Array<{ key: string; d: string; lengthM: number }>;
	}> = $derived(
		preview
			? []
			: planner.laterals
					.filter((lateral) => lateral.net !== null)
					.map((lateral) => ({
						stationId: lateral.stationId,
						drawing: dripDrawing(lateral.net!, undefined, LATERAL_PIPE_CLASS, yard),
						swings: lateral.swings
							.filter((swing) => swing.lengthM > 1e-6)
							.map((swing) => ({
								key: swing.headId,
								d: swingPath(swing.from, swing.to),
								lengthM: swing.lengthM
							}))
					}))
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
	function tagPoint(at: Vec2, name: string): Vec2 {
		const half = tagWidth(name) / 2;
		const [w, h] = yard.size;
		return [
			Math.min(Math.max(at[0], half), Math.max(half, w - half)),
			Math.min(Math.max(at[1] - 0.85, TAG_HALF_H), Math.max(TAG_HALF_H, h - TAG_HALF_H))
		];
	}

	function tagTransform(at: Vec2, name: string): string {
		const [x, y] = tagPoint(at, name);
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

	// -----------------------------------------------------------------------
	// The gear at the tap, as much of it as belongs on the plan
	// -----------------------------------------------------------------------

	/**
	 * How wide a valve box is drawn, meters. A jumbo box is about 0.6 × 0.4 m of
	 * lid, which is what this draws.
	 */
	const VALVE_BOX_M = 0.6;

	/** Side of the timer box on the wall, meters — a controller is about this. */
	const TIMER_BOX_M = 0.62;

	/** Where the controller hangs: on the wall beside the tap (tap.ts). */
	const timerAt = $derived(preview ? null : placeTimer(yard));

	/**
	 * The valves on the plan, one glyph per box in the ground — not one per
	 * valve. Eight labelled valves is a schematic, and the schematic is in the
	 * dock now; what stands on the ground is the box you would kneel at.
	 */
	const valveBoxes: Array<{ id: string; at: Vec2; word: string; label: string; parts: string[] }> =
		$derived(
			preview
				? []
				: planner.manifold.boxes.map((box) => {
						/**
						 * Which timer slots live in this box. They are not a run — the
						 * manifold puts whichever valves dig least together — so they are
						 * listed, never abbreviated to a range that would claim valves in
						 * the other box.
						 */
						const numbers = box.stationIds
							.map((id) => planner.stations.findIndex((station) => station.id === id) + 1)
							.filter((n) => n > 0)
							.sort((a, b) => a - b);
						const word =
							numbers.length === 0
								? 'Valve box'
								: numbers.length === 1
									? `Valve ${numbers[0]}`
									: `Valves ${numbers.join(', ')}`;
						/**
						 * A box out over a tee in the mainline holds its zone's filter
						 * and reducer too — the water steps down HERE, not at the tap —
						 * so the card follows through to the kit as well as the valve.
						 */
						const kits = box.remote
							? planner.zones
									.filter((zone) =>
										box.stationIds.some(
											(id) =>
												planner.stations.find((station) => station.id === id)?.zoneId === zone.id
										)
									)
									.map((zone) => `kit-${zone.id}`)
							: [];
						return {
							id: box.id,
							at: box.at,
							word,
							label: box.remote
								? `${word} — teed into the mainline ${(box.tapInAtM ?? 0).toFixed(1)} m from ` +
									`the tap, with this zone's filter and reducer in the same box`
								: `${word} — in a box in the ground; open the headworks to see them`,
							parts: [...numbers.map((n) => `valve-${n}`), ...kits]
						};
					})
		);

	/** Follow a glyph on the plan down to the assembly it is part of. */
	function showGear(ids: string[], note: string): void {
		planner.showHeadworks(ids, note);
	}

	function onGearKeydown(event: KeyboardEvent, ids: string[], note: string): void {
		if (event.key !== 'Enter' && event.key !== ' ') return;
		event.preventDefault();
		showGear(ids, note);
	}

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
		// A part of the assembly says its piece in the dock below the plan, where
		// the assembly itself is now — see HeadworksDock.
		if (open.kind === 'part') return null;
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
	function chipPoint(at: Vec2): Vec2 {
		const half = NO_DIG_W / 2;
		const [w, h] = yard.size;
		return [
			Math.min(Math.max(at[0], half), Math.max(half, w - half)),
			Math.min(Math.max(at[1], NO_DIG_HALF_H), Math.max(NO_DIG_HALF_H, h - NO_DIG_HALF_H))
		];
	}

	function chipTransform(at: Vec2): string {
		const [x, y] = chipPoint(at);
		return `translate(${f(x)} ${f(y)})`;
	}

	// -----------------------------------------------------------------------
	// Two view levels: the calm plan, and the hardware behind a Detail chip
	// -----------------------------------------------------------------------

	/**
	 * Detail is the close-up: every fitting, every emitter, the wire back to
	 * the timer, and the bands the drip solver worked in. A preview has none of
	 * it — there is no hardware behind a yard nobody has zoned yet.
	 */
	const detail = $derived(!preview && planner.detail);

	/**
	 * The low-voltage wire, drawn where it really runs: down the same trench as
	 * the mainline, from the timer on the wall out to the valve boxes.
	 * `electrical.ts` measures it that way too, so the picture and the meters on
	 * the parts list are the same wire.
	 */
	const wire: Array<{ key: string; d: string }> = $derived.by(() => {
		if (!detail || planner.electrical.wireRuns.length === 0) return [];
		const legs = mainline.flatMap((leg) =>
			leg.drawing.runs.map((run, i) => ({ key: `${leg.key}#${i}`, d: run.d }))
		);
		const stub = timerAt
			? [
					{
						key: 'timer',
						d: `M ${f(timerAt[0])} ${f(timerAt[1])} L ${f(yard.poc[0])} ${f(yard.poc[1])}`
					}
				]
			: [];
		return [...stub, ...legs];
	});

	/** What the wire is, for the hover readout — one run per valve, one gauge. */
	const wireLabel = $derived.by(() => {
		const runs = planner.electrical.wireRuns;
		if (runs.length === 0) return '';
		const total = runs.reduce((sum, run) => sum + run.lengthM, 0);
		return `${runs[0].gauge} wire — ${runs.length} run${runs.length === 1 ? '' : 's'} down the trench, ${total.toFixed(1)} m in all`;
	});

	/**
	 * The bands the drip solver counted out from each source: band 0 at the kit,
	 * one more for every cell of tubing walked. Shaded darkest at the source and
	 * fading outward, so the close-up shows the shape the collapse worked in.
	 */
	const bands: Array<{
		key: string;
		x: number;
		y: number;
		size: number;
		fill: string;
		opacity: number;
	}> = $derived.by(() => {
		if (!detail) return [];
		return drip.flatMap(({ net }) => {
			const color = planner.zoneColor(net.zoneId).hex;
			const g = net.grid;
			const deepest = net.cells.reduce((max, cell) => Math.max(max, cell.band), 0);
			return net.cells.map((cell) => ({
				key: `${net.zoneId}:${cell.col}:${cell.row}`,
				x: f(g.origin[0] + cell.col * g.cellM),
				y: f(g.origin[1] + cell.row * g.cellM),
				size: f(g.cellM),
				fill: color,
				opacity: f(0.26 - 0.2 * (deepest > 0 ? cell.band / deepest : 0))
			}));
		});
	});

	// -----------------------------------------------------------------------
	// Plot names, and the elbow room they need
	// -----------------------------------------------------------------------

	/** How wide the board is on screen, px — what decides which names fit. */
	let boardW = $state(0);

	/** Screen pixels per plan meter, at the size the board is drawn right now. */
	const pxPerM = $derived(boardW > 0 && yard.size[0] > 0 ? boardW / yard.size[0] : 0);

	/**
	 * A plot narrower than this on screen has no room for its name. Under about
	 * forty pixels the chip is wider than the ground it names, which is how a
	 * plan ends up reading as a pile of words.
	 */
	const MIN_PLOT_PX = 40;

	/** Half a plot-name chip's height, meters. */
	const NAME_HALF_H = 0.4;

	const nameWidth = (name: string): number => name.length * 0.3 + 0.7;

	interface Box {
		x: number;
		y: number;
		w: number;
		h: number;
	}

	const boxesOverlap = (a: Box, b: Box): boolean =>
		a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

	function ringBox(ring: Ring): Box {
		const xs = ring.map(([x]) => x);
		const ys = ring.map(([, y]) => y);
		const x = Math.min(...xs);
		const y = Math.min(...ys);
		return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
	}

	/** A chip of this width, centered on a point and nudged onto the paper. */
	function chipBox(at: Vec2, w: number): Box {
		const [yw, yh] = yard.size;
		const x = Math.min(Math.max(at[0] - w / 2, 0), Math.max(0, yw - w));
		const y = Math.min(Math.max(at[1] - NAME_HALF_H, 0), Math.max(0, yh - NAME_HALF_H * 2));
		return { x, y, w, h: NAME_HALF_H * 2 };
	}

	// -----------------------------------------------------------------------
	// The words on the gear, and the elbow room they need
	// -----------------------------------------------------------------------

	/** One line of gear lettering, meters — what a word drops by when it must. */
	const GEAR_LINE_H = 0.62;

	/** Half a line of gear lettering, meters. */
	const GEAR_HALF_H = 0.26;

	/** Roughly how wide a word is at the gear's own lettering size, meters. */
	const gearWordWidth = (word: string): number => word.length * 0.27 + 0.2;

	/**
	 * Where each piece of gear says its name. The words go down in the order
	 * you would look for them — the tap, the timer on the wall, then the boxes
	 * in the ground — and a word that would land on one already down drops a
	 * line until it is clear. Two valve boxes a metre apart is the ordinary
	 * case, and "Valves 1, 2, 4, 5" is the longest thing on the plan.
	 */
	const gearWords: { y: Record<string, number>; boxes: Box[] } = $derived.by(() => {
		const y: Record<string, number> = {};
		const boxes: Box[] = [];
		if (preview) return { y, boxes };

		/** The glyphs themselves. Nothing may be written over one of these. */
		const taken: Box[] = [{ x: yard.poc[0] - 0.5, y: yard.poc[1] - 0.5, w: 1, h: 1 }];
		const gear = planner.headworks.parts.length > 0;
		if (gear && timerAt)
			taken.push({
				x: timerAt[0] - TIMER_BOX_M / 2,
				y: timerAt[1] - TIMER_BOX_M / 2,
				w: TIMER_BOX_M,
				h: TIMER_BOX_M
			});
		if (gear)
			for (const box of valveBoxes)
				taken.push({
					x: box.at[0] - VALVE_BOX_M / 2,
					y: box.at[1] - (VALVE_BOX_M * 0.7) / 2,
					w: VALVE_BOX_M,
					h: VALVE_BOX_M * 0.7
				});

		const wanted: Array<{ key: string; at: Vec2; baseY: number; w: number }> = [
			{ key: 'tap', at: yard.poc, baseY: yard.poc[1] + 1.15, w: 'Tap'.length * 0.42 + 0.2 }
		];
		if (gear && timerAt)
			wanted.push({
				key: 'timer',
				at: timerAt,
				baseY: timerAt[1] + TIMER_BOX_M / 2 + 0.42,
				w: gearWordWidth('Timer')
			});
		if (gear)
			for (const box of valveBoxes)
				wanted.push({
					key: box.id,
					at: box.at,
					baseY: box.at[1] + (VALVE_BOX_M * 0.7) / 2 + 0.42,
					w: gearWordWidth(box.word)
				});

		for (const item of wanted) {
			let at = item.baseY;
			// Six lines is as far as a word may chase clear ground; past that it
			// is farther from its glyph than it is worth, and it stays put.
			const LAST = 6;
			for (let step = 0; step <= LAST; step++) {
				const box = {
					x: item.at[0] - item.w / 2,
					y: at - GEAR_HALF_H,
					w: item.w,
					h: GEAR_HALF_H * 2
				};
				if (!taken.some((other) => boxesOverlap(box, other)) || step === LAST) {
					y[item.key] = at;
					taken.push(box);
					boxes.push(box);
					break;
				}
				at += GEAR_LINE_H;
			}
		}
		return { y, boxes };
	});

	/** Where one gear word sits, relative to the glyph it belongs to. */
	const gearWordDy = (key: string, at: Vec2, fallback: number): number =>
		(gearWords.y[key] ?? at[1] + fallback) - at[1];

	/**
	 * Ground the plot names must not stand on. The gear at the tap goes down
	 * first and never moves: a name that covered the tap, a valve box, or the
	 * word under one would hide the very glyph someone is looking for. The run
	 * tags and the no-digging chips are words already on the plan, so they hold
	 * their ground too.
	 */
	const reserved: Box[] = $derived.by(() => {
		if (preview) return [];
		const out: Box[] = [
			{ x: yard.poc[0] - 0.5, y: yard.poc[1] - 0.5, w: 1, h: 1 },
			...gearWords.boxes
		];
		if (planner.headworks.parts.length > 0) {
			if (timerAt)
				out.push({
					x: timerAt[0] - TIMER_BOX_M / 2,
					y: timerAt[1] - TIMER_BOX_M / 2,
					w: TIMER_BOX_M,
					h: TIMER_BOX_M
				});
			for (const box of valveBoxes)
				out.push({
					x: box.at[0] - VALVE_BOX_M / 2,
					y: box.at[1] - (VALVE_BOX_M * 0.7) / 2,
					w: VALVE_BOX_M,
					h: VALVE_BOX_M * 0.7
				});
		}
		if (planner.layers.pipes) {
			for (const { drawing, kitAt, name } of drip) {
				const [tx, ty] = tagPoint(tagAt(drawing, kitAt), name);
				const w = tagWidth(name);
				out.push({ x: tx - w / 2, y: ty - TAG_HALF_H, w, h: TAG_HALF_H * 2 });
			}
		}
		for (const area of keepOuts) {
			const [cx, cy] = chipPoint(area.at);
			out.push({
				x: cx - NO_DIG_W / 2,
				y: cy - NO_DIG_HALF_H,
				w: NO_DIG_W,
				h: NO_DIG_HALF_H * 2
			});
		}
		return out;
	});

	/**
	 * Which plots get to wear their name, at the size the board is drawn right
	 * now. Only plots big enough on screen are even asked; the gear at the tap
	 * is placed first, then the plot you picked, then the rest biggest-first —
	 * and a chip that would land on something already down simply stays off.
	 * Nothing is drawn at all while a card is up: the card is what you asked
	 * for, and the yard behind it should be quiet.
	 */
	const plotNames: Array<{ id: string; name: string; x: number; y: number; w: number }> =
		$derived.by(() => {
			if (preview || pxPerM <= 0 || planner.cardOpen) return [];
			const candidates = yard.plots
				.map((plot) => ({ plot, box: ringBox(plot.ring) }))
				.filter(({ box }) => Math.min(box.w, box.h) * pxPerM > MIN_PLOT_PX)
				.sort((a, b) => {
					const picked = (c: typeof a) => (c.plot.id === planner.selectedPlotId ? 1 : 0);
					return picked(b) - picked(a) || b.box.w * b.box.h - a.box.w * a.box.h;
				});
			const taken = [...reserved];
			const out: Array<{ id: string; name: string; x: number; y: number; w: number }> = [];
			for (const { plot } of candidates) {
				const w = nameWidth(plot.name);
				const box = chipBox(ringCentroid(plot.ring), w);
				if (taken.some((other) => boxesOverlap(box, other))) continue;
				taken.push(box);
				out.push({
					id: plot.id,
					name: plot.name,
					x: f(box.x + w / 2),
					y: f(box.y + NAME_HALF_H),
					w: f(w)
				});
			}
			return out;
		});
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
			bind:clientWidth={boardW}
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
					data-testid="water-layer"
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
				The bands the drip solver counted out from each source: darkest at the
				kit, fading with every cell of tubing walked. The close-up only — it
				is the shape of the collapse, not something you would dig.
			-->
			{#if bands.length > 0}
				<g class="bands" pointer-events="none">
					{#each bands as band (band.key)}
						<rect
							x={band.x}
							y={band.y}
							width={band.size}
							height={band.size}
							fill={band.fill}
							fill-opacity={band.opacity}
						/>
					{/each}
				</g>
			{/if}

			<!--
				The supply side: the buried mainline out to the valve boxes, and the
				19 mm poly laterals from each valve out to its sprinklers. Drawn under
				the heads on purpose — pipe goes in the ground first, and a head glyph
				should sit ON its lateral rather than behind it. No zone color comes
				near any of it; these are materials, and they read as materials.
			-->
			<!--
				The hose runs (hose.ts, T-025-02). Drawn FIRST, under every buried
				run, and drawn as dots rather than dashes: a hose lies on top of the
				ground and is coiled back on its hook afterwards, so it must not read
				as one more thing that got trenched in. It is in the Plan view and not
				the close-up because it is how the yard actually works — a patch past
				the slab is watered by somebody walking a hose out to it.
			-->
			{#if !preview && planner.layers.pipes && planner.hoseRuns.length > 0}
				<g class="hose" pointer-events="none" data-testid="hose-layer">
					{#each planner.hoseRuns as run (run.islandId)}
						<path
							d={hosePath(run.path)}
							fill="none"
							stroke={HOSE_LINEWORK.stroke}
							stroke-width={HOSE_LINEWORK.widthM}
							stroke-dasharray={HOSE_LINEWORK.dashArray}
							stroke-linecap={HOSE_LINEWORK.cap}
							stroke-linejoin="round"
						>
							<title
								>{run.why === 'no-tap-overland' ? OVERLAND_DRIP_LEGEND_WORDS : HOSE_LEGEND_WORDS} — {run.pathM.toFixed(
									1
								)} m to {run.islandId}</title
							>
						</path>
					{/each}
				</g>
			{/if}

			{#if !preview && planner.layers.pipes}
				<g pointer-events={planner.tool === 'select' ? 'stroke' : 'none'} data-testid="pipes-layer">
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
					{/each}
				</g>
				<!--
					The swing joints, in the close-up only (S-012 layer rules): the
					last eighteen inches of flexible pipe from the lateral out to each
					head. Bowed and thin on purpose — it is not another run of
					lateral, it is the slack tail that lets the head be set to grade
					and bend under a boot.
				-->
				{#if detail}
					<g class="swing" pointer-events={planner.tool === 'select' ? 'stroke' : 'none'}>
						{#each laterals as lateral (lateral.stationId)}
							{#each lateral.swings as swing (swing.key)}
								<path d={swing.d}
									><title
										>swing joint — {swing.lengthM.toFixed(2)} m of flexible pipe out to {swing.key}</title
									></path
								>
							{/each}
						{/each}
					</g>
				{/if}
				<!-- an elbow the mainline really needs: a ring, the way drip draws one -->
				{#if detail}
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
					</g>
				{/if}
				<!--
					The wire, in the close-up only: low-voltage cable from the timer on
					the wall down the same trench the mainline is in, out to every
					valve box. Dashed and stepped back, because it is not pipe.
				-->
				{#if wire.length > 0}
					<g class="wire" pointer-events={planner.tool === 'select' ? 'stroke' : 'none'}>
						{#each wire as leg (leg.key)}
							<path d={leg.d}><title>{wireLabel}</title></path>
						{/each}
					</g>
				{/if}
			{/if}

			<!-- pipe: material first, zone identity on the emitters and the run tags -->
			{#if !preview && planner.layers.pipes}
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
						{#if detail}
							{#each system?.segments.filter((seg) => seg.class === 'feeder-6mm') ?? [] as seg (seg.id)}
								<PipeRun
									cls="feeder-6mm"
									from={seg.from}
									to={seg.to}
									label={pipeRunLabel('feeder-6mm', seg.lengthM)}
								/>
							{/each}
						{/if}
					{/each}
				</g>
				<g pointer-events="none">
					{#each drip as { net, drawing, system, kitAt, name } (net.zoneId)}
						{@const color = planner.zoneColor(net.zoneId).hex}
						{@const g = net.grid}
						<!--
							The hardware, in the close-up only. On the calm plan the run
							itself says where the water goes: a dot every half metre down
							every line of tubing is the noise this view exists to drop.
						-->
						{#if detail}
							<g class="hardware">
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
							</g>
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
				<g pointer-events="none" data-testid="heads-layer">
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
				Plot names, for the plots with room to wear one. Which ones those are
				is decided in `plotNames`, at the size the board is actually drawn —
				and nothing lands on the gear at the tap or on words already down.
			-->
			{#if plotNames.length > 0}
				<g class="plot-name" pointer-events="none">
					{#each plotNames as chip (chip.id)}
						<g transform="translate({chip.x} {chip.y})">
							<rect
								x={f(-chip.w / 2)}
								y={-NAME_HALF_H}
								width={chip.w}
								height={NAME_HALF_H * 2}
								rx={NAME_HALF_H}
								fill="var(--clay-surface-raised)"
								fill-opacity="0.88"
								stroke="var(--clay-ink)"
								stroke-opacity="0.3"
								stroke-width="0.04"
							/>
							<text x="0" y="0" text-anchor="middle">{chip.name}</text>
						</g>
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
				<text class="tap-label" y={f(gearWordDy('tap', yard.poc, 1.15))} text-anchor="middle"
					>Tap</text
				>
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
				What is left of the gear on the plan: the timer on the wall and the
				valve boxes in the ground. The schematic itself lives in the dock
				below (HeadworksDock) — a panel of eight labelled valves floating
				over the middle of the yard hid the very plan it was explaining.
				Following a glyph here opens that dock and rings what it stands for.
			-->
			{#if !preview && planner.headworks.parts.length > 0}
				{#snippet gearBox(w: number, h: number, glyph: string, word: string, wordY: number)}
					<!--
						The whole glyph answers the pointer, word and all: a word can be
						pushed a line or two clear of another one, and a target with a
						hole in the middle of it is a target that gets missed.
					-->
					<rect
						x={f(-w / 2)}
						y={f(-h / 2)}
						width={f(w)}
						height={f(Math.max(h, wordY + 0.3 + h / 2))}
						fill="transparent"
					/>
					<rect
						class="gear-box"
						x={f(-w / 2)}
						y={f(-h / 2)}
						width={f(w)}
						height={f(h)}
						rx="0.12"
						fill="var(--clay-surface-raised)"
						stroke="var(--clay-ink)"
						stroke-width="0.055"
					/>
					<text class="gear-mark" text-anchor="middle" font-size={f(h * 0.55)}>{glyph}</text>
					<text class="gear-word" y={f(wordY)} text-anchor="middle">{word}</text>
				{/snippet}

				{#if timerAt}
					{@const note = 'Ringed below: the timer — the one on the wall by the tap.'}
					<g
						class="gear"
						transform="translate({f(timerAt[0])} {f(timerAt[1])})"
						role="button"
						tabindex="0"
						aria-label="Timer — on the wall by the tap; open the headworks"
						onclick={() => showGear(['timer'], note)}
						onkeydown={(event) => onGearKeydown(event, ['timer'], note)}
					>
						{#if !planner.cardOpen}<title>The gear at the tap — open the headworks</title>{/if}
						{@render gearBox(
							TIMER_BOX_M,
							TIMER_BOX_M,
							HEADWORKS_GLYPHS.timer,
							'Timer',
							gearWordDy('timer', timerAt, TIMER_BOX_M / 2 + 0.42)
						)}
					</g>
				{/if}

				{#each valveBoxes as box (box.id)}
					{@const note = `Ringed below: ${box.word} — what lives in that box in the ground.`}
					<g
						class="gear"
						transform="translate({f(box.at[0])} {f(box.at[1])})"
						role="button"
						tabindex="0"
						aria-label="{box.label}; open the headworks"
						onclick={() => showGear(box.parts, note)}
						onkeydown={(event) => onGearKeydown(event, box.parts, note)}
					>
						{#if !planner.cardOpen}<title>The gear at the tap — open the headworks</title>{/if}
						{@render gearBox(
							VALVE_BOX_M,
							VALVE_BOX_M * 0.7,
							HEADWORKS_GLYPHS.valve,
							box.word,
							gearWordDy(box.id, box.at, (VALVE_BOX_M * 0.7) / 2 + 0.42)
						)}
					</g>
				{/each}

				<!--
					The control-zone kit, one per drip valve, drawn where it stands: the
					zone's one way in, the last point on the plan where the pipe is still
					at line pressure. Everything past it is drip tubing (T-016-04). It
					wears the VALVE mark, because one kit is one valve and the two are
					the same piece of the yard.
				-->
				{#each drip as { net, kitAt, name } (net.zoneId)}
					{@const note = `Ringed below: the filter and pressure reducer for ${name} — where the line pressure steps down to drip.`}
					<g
						class="gear"
						transform="translate({f(kitAt[0])} {f(kitAt[1])})"
						role="button"
						tabindex="0"
						aria-label="Filter and pressure reducer for {name}; open the headworks"
						onclick={() => showGear([`kit-${net.zoneId}`], note)}
						onkeydown={(event) => onGearKeydown(event, [`kit-${net.zoneId}`], note)}
					>
						{#if !planner.cardOpen}<title>The gear at the tap — open the headworks</title>{/if}
						{@render gearBox(
							VALVE_BOX_M,
							VALVE_BOX_M * 0.7,
							HEADWORKS_GLYPHS.valve,
							'Filter + reducer',
							gearWordDy(`kit-${net.zoneId}`, kitAt, (VALVE_BOX_M * 0.7) / 2 + 0.42)
						)}
					</g>
				{/each}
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

		<!--
			The one thing on the plan while there is nothing else on it. It is up
			from the moment the page paints — the ground is drawn, the chrome is
			drawn, and the solver has not been asked anything yet — and it stays up
			through every stage of the plan landing. Icon and word, never color
			alone, the way every status chip here reads.
		-->
		{#if !preview && planner.busy}
			<div class="busy clay-chip" role="status" data-testid="busy-chip">
				<span class="glyph-chip" aria-hidden="true">⏳</span>Planning the pipes…
			</div>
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
		stroke: var(--clay-surface-raised);
		stroke-width: 0.14px;
		paint-order: stroke fill;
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

	/*
	 * The swing joint in the close-up: flexible pipe, not lateral — half the
	 * weight of the 19 mm run it leaves, solid (it is above the trench, not in
	 * it) and round-capped like the poly it is.
	 */
	.swing path {
		fill: none;
		stroke: var(--clay-ink);
		stroke-opacity: 0.7;
		stroke-width: 0.05px;
		stroke-linecap: round;
	}

	/* The wire in the close-up: cable, not pipe — thin, dashed, stepped back. */
	.wire path {
		fill: none;
		stroke: var(--clay-ink);
		stroke-opacity: 0.55;
		stroke-width: 0.045px;
		stroke-dasharray: 0.24px 0.18px;
		stroke-linecap: round;
	}

	/* A plot wearing its name: the same chip a run tag is, in ink on clay. */
	.plot-name text {
		font-family: var(--clay-font-body);
		font-size: 0.5px;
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

	/* The gear left standing on the plan: the timer, and the valve boxes. */
	.gear {
		cursor: pointer;
	}
	.gear:focus-visible {
		outline: none;
	}
	.gear:focus-visible .gear-box {
		stroke: var(--clay-primary);
		stroke-width: 3px;
		vector-effect: non-scaling-stroke;
	}
	.gear-mark {
		font-family: var(--clay-font-body);
		fill: var(--clay-ink);
		dominant-baseline: central;
	}
	/*
	 * A gear word can end up standing over the trench it names, so it wears a
	 * halo of the clay behind it: the letters stay readable without a chip.
	 */
	.gear-word {
		font-family: var(--clay-font-body);
		font-size: 0.44px;
		font-weight: 700;
		fill: var(--clay-ink);
		stroke: var(--clay-surface-raised);
		stroke-width: 0.11px;
		paint-order: stroke fill;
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
