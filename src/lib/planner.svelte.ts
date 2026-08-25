/**
 * Soak's page state: which plots belong to which zone, how each zone runs,
 * and the plan + water report that fall out of that.
 *
 * Two speeds of recompute:
 * - buildPlan (laying heads and drip pipes) takes ~0.2–1 s, so it only reruns
 *   on structural change — plot assignment, method change, zone add/remove,
 *   reshuffle — and runs a frame later so the "Laying pipe…" chip paints first.
 * - analyze (where the water lands) is fast and runs as a $derived, so the
 *   regimen sliders re-report live.
 * - the planting layer ("what could grow here") sits on its own seed and is
 *   only laid while the layer is showing — reshuffling it moves no pipe.
 *
 * Determinism: no Math.random anywhere — reshuffling just bumps the seed.
 */
import {
	analyze,
	buildPlan,
	buildSuitability,
	collapseBiomes,
	MAD_PCT,
	materializeLaterals,
	sampleYard,
	sampleZones,
	simulate,
	TARGET_MM_PER_WEEK,
	unroutablePlots,
	zoneMoisturePct
} from '#lib';
import type {
	BiomeMosaic,
	DripNetwork,
	Hydrozone,
	LateralNetwork,
	Manifold,
	MoistureSeries,
	PlantingClass,
	Plot,
	Regimen,
	Ring,
	SprinklerLayout,
	UnroutablePlot,
	Vec2,
	WateringMethod,
	WaterReport,
	Yard
} from '#lib';
import { billOfMaterials } from './irrigation/bom.ts';
import type { BomLine } from './irrigation/bom.ts';
import { electricalBom, planElectrical } from './irrigation/electrical.ts';
import type { ElectricalPlan } from './irrigation/electrical.ts';
import { emptyManifold } from './irrigation/manifold.ts';
import { placeHeadworks, planHeadworks } from './irrigation/headworks.ts';
import type { Headworks, HeadworksPlacement } from './irrigation/headworks.ts';
import { materialize } from './irrigation/materialize.ts';
import type { DripSystem } from './irrigation/components.ts';
import { DEFAULT_WINDOW, programForPlan } from './irrigation/program.ts';
import type { Program } from './irrigation/program.ts';
import { buildStations } from './irrigation/stations.ts';
import type { Station } from './irrigation/stations.ts';
import { mergeZones, suggestZoneMerges } from './irrigation/unify.ts';
import type { MergeSuggestion } from './irrigation/unify.ts';
import { buildTargetRaster, momentLabel, renderHeatmap, renderMoistureFrame } from './heatmap.ts';
import type { Heatmap, HeatmapMode } from './heatmap.ts';
import {
	classCounts,
	mapPatches,
	patchAtPoint,
	patchMoisturePct,
	patchSentence,
	renderPlantingLayer
} from './planting.ts';
import type { Patch, PatchMap } from './planting.ts';

/**
 * Fixed categorical zone palette (CVD-checked). Position = zone creation
 * order; colors never reshuffle or repaint when zones are removed. A 5th+
 * zone reuses the list, cycled, and wears a ✻ marker on its swatch.
 */
export const ZONE_PALETTE = ['#3e68a8', '#b55f3b', '#00917d', '#a3841f'] as const;

export interface ZoneColor {
	hex: string;
	/** True once the palette has cycled — the swatch should carry a ✻. */
	recycled: boolean;
}

/** Category order of the parts list — the union order of `BomLine['category']`. */
const BOM_CATEGORIES: readonly BomLine['category'][] = [
	'head',
	'pipe',
	'fitting',
	'device',
	'control-zone'
] as const;

/**
 * The plumbing list and the electrical list are built apart and both land in
 * the same categories, so glue them back into one list in the parts list's own
 * fixed order — category, then item — the way `billOfMaterials` leaves it.
 */
function mergeBom(lines: BomLine[]): BomLine[] {
	return BOM_CATEGORIES.flatMap((category) =>
		lines
			.filter((line) => line.category === category)
			.sort((a, b) => (a.item < b.item ? -1 : a.item > b.item ? 1 : 0))
	);
}

/** What the plan's pointer is for: picking plots, or marking ground off limits. */
export type PlanTool = 'select' | 'keep-out';

/**
 * The plot's own name as it reads mid-sentence — "The fence bed can't be
 * reached", not "The Fence bed". Only an ordinary capitalized word is lowered;
 * a name that starts shouting ("BBQ corner") is left as its owner wrote it.
 */
const midSentence = (name: string): string =>
	/^[A-Z][a-z]/.test(name) ? name[0].toLowerCase() + name.slice(1) : name;

/** Why a watered plot has no pipe coming to it, in one plain sentence. */
export function blockedNote({ plot, why }: UnroutablePlot): string {
	const name = midSentence(plot.name);
	return why === 'blocked'
		? `The ${name} can't be reached — the keep-out blocks every path from the tap.`
		: `The ${name} is marked no digging here — no pipe can be laid in it.`;
}

/** Ground that wants water at all — the only plots a zone will accept. */
export function plantable(plot: Plot): boolean {
	return TARGET_MM_PER_WEEK[plot.kind] > 0;
}

export class Planner {
	/**
	 * The ground being planned. Swapped wholesale by `setYard` when a plan is
	 * imported, so it is `$state.raw` — nothing edits a yard in place.
	 */
	yard = $state.raw<Yard>(sampleYard);

	/** Where this yard came from, in plain words; null for the sample yard. */
	provenance = $state<string | null>(null);

	zones = $state<Hydrozone[]>(structuredClone(sampleZones));
	seed = $state(1);
	selectedPlotId = $state<string | null>(null);

	/**
	 * What a click on the plan does right now. `keep-out` turns the plan into a
	 * marking surface: click a plot to say never dig here, drag open ground to
	 * fence off a piece that belongs to no plot.
	 */
	tool = $state<PlanTool>('select');
	/**
	 * What the plan is showing. `pipes` is the supply side — the buried mainline
	 * out to the valve boxes and the 19 mm laterals from each valve to its
	 * sprinklers; `drip` is the tubing inside a drip zone. They come apart
	 * because they answer different questions: one is "where do I dig", the
	 * other is "where does the water land".
	 */
	layers = $state({ heads: true, pipes: true, drip: true, water: true, plants: false });
	heatmapMode = $state<HeatmapMode>('depth');
	busy = $state(false);

	/**
	 * Which moment of the fortnight the soil-moisture layer is showing. Moving
	 * this re-solves and re-simulates nothing — it swaps an already-drawn image
	 * and slides the sparkline cursor.
	 */
	frame = $state(0);

	/** Laid-out hardware; swapped wholesale after each rebuild. */
	sprinklers = $state.raw<SprinklerLayout[]>([]);
	dripNets = $state.raw<DripNetwork[]>([]);
	/** The pipe from each sprinkler valve out to its heads (laterals.ts). */
	laterals = $state.raw<LateralNetwork[]>([]);
	/** Where the valves sit and the mainline out to them (manifold.ts). */
	manifold = $state.raw<Manifold>(emptyManifold(sampleYard));

	/** Palette slot per zone id, by creation order; survives zone removal. */
	colorIndex = $state<Record<string, number>>({});
	#nextColor = 0;
	#nextZoneNum = 1;
	#rebuildQueued = false;
	#targetRaster: Float32Array | null = null;
	/**
	 * Frame images, drawn once each and kept until the series underneath
	 * changes. Deliberately a plain object, not reactive state — filling a slot
	 * while a $derived reads it must not invalidate anything.
	 */
	#frameUrls: Record<number, string> = {};
	#frameUrlsFor: MoistureSeries | null = null;

	/** Fast pass: where the water lands, live with every slider move. */
	report: WaterReport = $derived(analyze(this.yard, this.zones, this.sprinklers, this.dripNets));

	/**
	 * The soil clock: a fortnight of stored water, one raster every six hours.
	 * Slow enough to want its own cadence — it re-runs when the hardware or a
	 * regimen changes, never while the scrubber moves.
	 */
	series: MoistureSeries = $derived(
		simulate(this.yard, this.zones, this.sprinklers, this.dripNets)
	);

	/** Frames in the run — 56 over a fortnight at six hours a frame. */
	frameCount: number = $derived(this.series.frames.length);

	/** Where the scrubber is now, in words: "Thursday, before dawn". */
	moment: string = $derived(momentLabel(this.frame, this.series.stepHours));

	/** Each zone's mean stored water, % of a full bucket, frame by frame. */
	zoneCurves: Record<string, number[]> = $derived.by(() => {
		const curves: Record<string, number[]> = {};
		for (const zone of this.zones) curves[zone.id] = zoneMoisturePct(this.series, this.yard, zone);
		return curves;
	});

	/** The line a steady zone shouldn't sink under — "time to water". */
	readonly refillPct = MAD_PCT;

	heatmap: Heatmap = $derived.by(() => {
		if (this.heatmapMode === 'moisture') return { url: this.frameUrl(this.frame), maxMm: 0 };
		const grid = this.report.grid;
		this.#targetRaster ??= buildTargetRaster(this.yard, grid);
		return renderHeatmap(grid, this.heatmapMode, this.#targetRaster);
	});

	/**
	 * The valves the yard needs: every zone split into groups small enough for
	 * the tap to feed one at a time. Same seed, same stations.
	 */
	stations: Station[] = $derived(
		this.yard.supplyLpm > 0
			? buildStations(this.sprinklers, this.dripNets, this.yard.supplyLpm, this.seed)
			: []
	);

	/** The timer, the valves and the wire that go with those stations. */
	electrical: ElectricalPlan = $derived(
		planElectrical(this.stations, this.sprinklers, this.dripNets, this.yard, {
			manifold: this.manifold
		})
	);

	/** One morning's worth of turns — where each station's minutes come from. */
	program: Program = $derived(
		programForPlan(
			this.stations,
			this.zones,
			this.sprinklers,
			this.dripNets,
			this.yard.soil,
			DEFAULT_WINDOW
		)
	);

	/**
	 * The solved networks as parts you can buy and plumb — pipe by class,
	 * fittings, and devices at their real positions. The parts list counts off
	 * these, and the plan draws off them, so the picture and the invoice can
	 * never describe two different systems.
	 */
	dripSystems: DripSystem[] = $derived(
		this.dripNets
			.map((net) => {
				const zone = this.zones.find((z) => z.id === net.zoneId);
				return zone ? materialize(net, zone, this.yard) : null;
			})
			.filter((s) => s !== null)
	);

	/**
	 * The routed sprinkler laterals as parts. Same reason as `dripSystems`: the
	 * meters on the shopping list and the pipe on the plan come from one place.
	 */
	lateralSystems: DripSystem[] = $derived(
		this.laterals
			.filter((lateral) => lateral.net !== null)
			.map((lateral) => materializeLaterals(lateral, this.yard))
	);

	/** The parts list: everything the plan asks you to buy, electrics included. */
	bom: BomLine[] = $derived.by(() => {
		const systems = this.dripSystems;
		const plan = {
			yard: this.yard,
			zones: this.zones,
			sprinklers: this.sprinklers,
			dripNets: this.dripNets,
			laterals: this.laterals,
			manifold: this.manifold,
			report: this.report
		};
		return mergeBom([
			...billOfMaterials(plan, systems, {
				lateralSystems: this.lateralSystems,
				manifold: this.manifold
			}),
			...electricalBom(this.electrical)
		]);
	});

	/**
	 * The gear at the tap: timer, backflow preventer, valve manifold, and one
	 * control-zone kit per drip zone. It reads the parts list rather than
	 * restating it, so a glyph on the plan says exactly what the shopping list
	 * says — see headworks.ts.
	 */
	headworks: Headworks = $derived(
		planHeadworks({
			stations: this.stations,
			zones: this.zones,
			electrical: this.electrical,
			bom: this.bom
		})
	);

	/** Where that assembly lands on the plan, and how big one glyph box is there. */
	headworksPlacement: HeadworksPlacement = $derived(placeHeadworks(this.yard, this.headworks));

	selectedPlot: Plot | null = $derived(
		this.yard.plots.find((p) => p.id === this.selectedPlotId) ?? null
	);

	/** Plantable plots that no zone waters yet. */
	unassigned: Plot[] = $derived(
		this.yard.plots.filter((p) => plantable(p) && !this.zones.some((z) => z.plotIds.includes(p.id)))
	);

	constructor() {
		for (const zone of this.zones) this.colorIndex[zone.id] = this.#nextColor++;
		this.requestRebuild();
	}

	zoneColor(zoneId: string): ZoneColor {
		const i = this.colorIndex[zoneId] ?? 0;
		return { hex: ZONE_PALETTE[i % ZONE_PALETTE.length], recycled: i >= ZONE_PALETTE.length };
	}

	zoneOf(plotId: string): Hydrozone | undefined {
		return this.zones.find((z) => z.plotIds.includes(plotId));
	}

	/** Click a plot on the plan: select it, or let go if it was already picked. */
	selectPlot(plotId: string): void {
		this.selectedPlotId = this.selectedPlotId === plotId ? null : plotId;
	}

	/** Put a plot on a zone, taking it off whichever zone had it. */
	assignPlot(plotId: string, zoneId: string): void {
		for (const zone of this.zones) {
			const i = zone.plotIds.indexOf(plotId);
			if (i >= 0) {
				if (zone.id === zoneId) return;
				zone.plotIds.splice(i, 1);
			}
		}
		this.zones.find((z) => z.id === zoneId)?.plotIds.push(plotId);
		this.requestRebuild();
	}

	/** Take a plot off whatever zone waters it. */
	removePlot(plotId: string): void {
		let changed = false;
		for (const zone of this.zones) {
			const i = zone.plotIds.indexOf(plotId);
			if (i >= 0) {
				zone.plotIds.splice(i, 1);
				changed = true;
			}
		}
		if (changed) this.requestRebuild();
	}

	setMethod(zoneId: string, method: WateringMethod): void {
		const zone = this.zones.find((z) => z.id === zoneId);
		if (!zone || zone.method === method) return;
		zone.method = method;
		this.requestRebuild();
	}

	/** Regimen changes don't move any pipes — the report just re-derives. */
	setRegimen(zoneId: string, patch: Partial<Regimen>): void {
		const zone = this.zones.find((z) => z.id === zoneId);
		if (zone) Object.assign(zone.regimen, patch);
	}

	/** New seed, new drip layout. */
	reshuffle(): void {
		this.seed += 1;
		this.requestRebuild();
	}

	addZone(): void {
		const id = `z-new-${this.#nextZoneNum++}`;
		this.colorIndex[id] = this.#nextColor++;
		this.zones.push({
			id,
			name: 'New zone',
			method: 'spray',
			plotIds: [],
			regimen: { minutes: 15, runsPerWeek: 3 }
		});
		this.requestRebuild();
	}

	removeZone(zoneId: string): void {
		const i = this.zones.findIndex((z) => z.id === zoneId);
		if (i < 0) return;
		this.zones.splice(i, 1);
		this.requestRebuild();
	}

	/**
	 * Neighboring zones that want the same water and could share one valve —
	 * see unify.ts for what "the same" has to mean before this says so.
	 */
	merges: MergeSuggestion[] = $derived(suggestZoneMerges(this.zones, this.yard));

	/**
	 * Unite the zones a suggestion names. The first zone is the keeper: it holds
	 * on to its id, and so to its palette slot — a zone's color follows the zone
	 * and is never repainted. It takes on every plot of the zones folded in and
	 * the longest of their schedules (unify.ts), which then go.
	 *
	 * A stale suggestion (a zone already gone) shrinks to whatever it still
	 * names; fewer than two zones left is nothing to do.
	 */
	applyMerge(suggestion: MergeSuggestion): void {
		const united = mergeZones(this.zones, suggestion);
		if (united === this.zones) return;
		this.zones = united;
		this.requestRebuild();
	}

	/**
	 * Take a freshly read plan as the yard: the old zones described plots that
	 * no longer exist, so they go, and the board starts empty with every plot
	 * unassigned.
	 */
	setYard(yard: Yard, provenance: string): void {
		this.yard = yard;
		this.provenance = provenance;
		this.zones = [];
		this.colorIndex = {};
		this.#nextColor = 0;
		this.#nextZoneNum = 1;
		this.selectedPlotId = null;
		this.pickedPatchId = null;
		this.#targetRaster = null;
		this.sprinklers = [];
		this.dripNets = [];
		this.laterals = [];
		this.manifold = emptyManifold(this.yard);
		this.requestRebuild();
	}

	/**
	 * The picture of one moment, drawn on first ask and kept. A whole series is
	 * 56 tiny PNGs, so scrubbing through it a second time costs nothing.
	 */
	frameUrl(frame: number): string {
		const series = this.series;
		if (this.#frameUrlsFor !== series) {
			this.#frameUrlsFor = series;
			this.#frameUrls = {};
		}
		this.#frameUrls[frame] ??= renderMoistureFrame(series, frame);
		return this.#frameUrls[frame];
	}

	/** Move the scrubber, wrapping round the end of the fortnight. */
	setFrame(frame: number): void {
		const n = this.frameCount;
		if (n <= 0) {
			this.frame = 0;
			return;
		}
		this.frame = ((frame % n) + n) % n;
	}

	/** One step forward or back along the series. */
	stepFrame(delta: number): void {
		this.setFrame(this.frame + delta);
	}

	toggleLayer(key: 'heads' | 'pipes' | 'drip' | 'water' | 'plants'): void {
		this.layers[key] = !this.layers[key];
		if (key === 'plants' && !this.layers.plants) this.pickedPatchId = null;
	}

	// -----------------------------------------------------------------------
	// What could grow here
	// -----------------------------------------------------------------------

	/**
	 * The planting layer's own seed. Separate from `seed` on purpose: shuffling
	 * the planting must not move a single pipe, and re-laying the pipes should
	 * not throw away a planting you were reading.
	 */
	plantingSeed = $state(1);

	/** Which patch the card is talking about, by its stable cell id. */
	pickedPatchId = $state<number | null>(null);

	/**
	 * The planting itself, laid off the current soil clock and planting seed.
	 * Only built while the layer is on, and cached until the water underneath
	 * or the seed changes — panning, hovering and scrubbing never touch it.
	 *
	 * Null when the layer is off, or when no arrangement came out: a yard can
	 * be crossed enough that nothing settles, and the plan says so rather than
	 * throwing the page away.
	 */
	planting: BiomeMosaic | null = $derived.by(() => {
		if (!this.layers.plants) return null;
		try {
			return collapseBiomes(buildSuitability(this.series, this.yard), this.plantingSeed);
		} catch {
			return null;
		}
	});

	/** The patches of that planting, and which one owns each cell. */
	patchMap: PatchMap | null = $derived(this.planting ? mapPatches(this.planting) : null);

	/** The planting as one image the plan stretches over the yard. */
	plantingUrl: string = $derived(this.planting ? renderPlantingLayer(this.planting) : '');

	/** How many cells each class covers — 0 for the ones this planting left out. */
	plantingCounts: Record<PlantingClass, number> | null = $derived(
		this.planting ? classCounts(this.planting) : null
	);

	/** The patch the card is showing, if it is still in the current planting. */
	pickedPatch: Patch | null = $derived(
		this.patchMap?.patches.find((p) => p.id === this.pickedPatchId) ?? null
	);

	/** What that patch says, in one sentence. */
	pickedPatchNote: string = $derived.by(() => {
		const patch = this.pickedPatch;
		if (!patch || !this.patchMap) return '';
		return patchSentence(
			patch,
			patchMoisturePct(this.series, this.patchMap, patch),
			this.yard.soil
		);
	});

	/** Click the plan while the planting is showing: pick the patch under it. */
	pickPatchAt(point: Vec2): void {
		const map = this.patchMap;
		if (!map) return;
		const patch = patchAtPoint(map, point);
		this.pickedPatchId = patch && patch.id !== this.pickedPatchId ? patch.id : null;
	}

	/** Pick a patch outright — the plan's own glyph buttons use this. */
	pickPatch(patch: Patch): void {
		this.pickedPatchId = this.pickedPatchId === patch.id ? null : patch.id;
	}

	/** New planting seed, new arrangement. No pipe moves. */
	reshufflePlanting(): void {
		this.plantingSeed += 1;
		this.pickedPatchId = null;
	}

	// -----------------------------------------------------------------------
	// Ground that must not be dug up
	// -----------------------------------------------------------------------

	/** Pick up a tool, or put it down again if it was already in hand. */
	toggleTool(tool: PlanTool): void {
		this.tool = this.tool === tool ? 'select' : tool;
	}

	/** Put every tool down — what Escape does. */
	exitTool(): void {
		this.tool = 'select';
	}

	/**
	 * Mark this plot never-dig, or let it go again. The kind's own default is
	 * untouched: taking the flag off the house does not make the house
	 * diggable, because `plotIsKeepOut` still says no (keep-out.ts).
	 */
	togglePlotKeepOut(plotId: string): void {
		let found = false;
		const plots = this.yard.plots.map((plot) => {
			if (plot.id !== plotId) return plot;
			found = true;
			const next: Plot = { ...plot };
			if (next.keepOut) delete next.keepOut;
			else next.keepOut = true;
			return next;
		});
		if (found) this.#editYard({ ...this.yard, plots });
	}

	/** Fence off a piece of ground that belongs to no plot. */
	addKeepOut(ring: Ring): void {
		this.#editYard({ ...this.yard, keepOuts: [...(this.yard.keepOuts ?? []), ring] });
	}

	/** Take one of those areas back off the plan. */
	removeKeepOut(index: number): void {
		const rings = this.yard.keepOuts ?? [];
		if (index < 0 || index >= rings.length) return;
		const kept = rings.filter((_, i) => i !== index);
		const yard: Yard = { ...this.yard };
		if (kept.length > 0) yard.keepOuts = kept;
		else delete yard.keepOuts;
		this.#editYard(yard);
	}

	/**
	 * A yard is never edited in place ($state.raw) — every keep-out edit swaps
	 * it wholesale, drops the cached target raster with it, and re-lays the
	 * pipe, so the plan and the routing can never disagree about the ground.
	 */
	#editYard(yard: Yard): void {
		this.yard = yard;
		this.#targetRaster = null;
		this.requestRebuild();
	}

	/**
	 * Plots a zone waters that no trench can serve — walled off from the tap,
	 * or marked never-dig themselves. Cheap enough to re-derive on every edit
	 * (see reach.ts); it floods the yard once.
	 */
	blocked: UnroutablePlot[] = $derived.by(() => {
		const watered = this.yard.plots.filter((plot) =>
			this.zones.some((zone) => zone.plotIds.includes(plot.id))
		);
		return unroutablePlots(this.yard, watered);
	});

	/** Those same plots, said out loud, one sentence each. */
	blockedNotes: string[] = $derived(this.blocked.map(blockedNote));

	/**
	 * Re-lay the hardware off the current paint: show the busy chip now, do
	 * the slow solve after the next frame so the chip is actually visible.
	 * Multiple structural changes before the solve runs coalesce into one.
	 */
	requestRebuild(): void {
		this.busy = true;
		if (this.#rebuildQueued) return;
		this.#rebuildQueued = true;
		requestAnimationFrame(() => {
			setTimeout(() => {
				this.#rebuildQueued = false;
				try {
					const plan = buildPlan(this.yard, this.zones, { seed: this.seed });
					this.sprinklers = plan.sprinklers;
					this.dripNets = plan.dripNets;
					this.laterals = plan.laterals;
					this.manifold = plan.manifold;
				} finally {
					this.busy = false;
				}
			}, 0);
		});
	}
}
