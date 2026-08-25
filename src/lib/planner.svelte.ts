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
	crescentYard,
	crescentZones,
	LATERAL_PIPE_CLASS,
	MAD_PCT,
	madronaYard,
	madronaZones,
	MAINLINE_PIPE_CLASS,
	makeProfiler,
	materializeLaterals,
	NOOP_PROFILER,
	PIPE_CLASS_ORDER,
	report,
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
	PipeClass,
	PlantingClass,
	Plot,
	ProfileReport,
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
import { buildDripInput, dripTrouble } from './irrigation/wfc.ts';
import type { DripTrouble } from './irrigation/wfc.ts';
import { describeTapMove, snapTap, tallyPlan } from './irrigation/tap.ts';
import type { PlanTally, TapDelta } from './irrigation/tap.ts';
import { dist } from './irrigation/geometry.ts';
import { electricalBom, planElectrical } from './irrigation/electrical.ts';
import type { ElectricalPlan } from './irrigation/electrical.ts';
import { emptyManifold } from './irrigation/manifold.ts';
import { planHeadworks } from './irrigation/headworks.ts';
import type { Headworks } from './irrigation/headworks.ts';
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

/**
 * What the plan's pointer is for: picking plots, marking ground off limits, or
 * putting the tap somewhere else.
 */
export type PlanTool = 'select' | 'keep-out' | 'move-tap';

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

/** Meters to the nearest whole meter, for prose that nobody will measure with. */
const roughM = (m: number): string => String(Math.round(m));

/**
 * Why a drip zone came back with no pipe in it, said to the person looking at
 * the plan. `null` is a zone that should have solved and did not — the solver
 * ran out of tries rather than hitting a wall — and that is worth saying too,
 * because the answer to it is Reshuffle rather than moving anything.
 */
export function dripTroubleNote(name: string, trouble: DripTrouble | null): string | null {
	const it = midSentence(name);
	if (trouble === null) {
		return `No drip layout came out for the ${it} from where the tap is now — try Reshuffle, or move the tap.`;
	}
	switch (trouble.kind) {
		case 'nothing-to-water':
			return null;
		case 'source-blocked':
			return `No drip line can leave the tap for the ${it} — the ground right by the tap is marked no digging here.`;
		case 'unreachable':
			return `No trench can get from the tap to the ${it}.`;
		case 'too-far':
			return (
				`The far end of the ${it} is about ${roughM(trouble.farthestM ?? 0)} m of pipe from the tap — ` +
				`further than the ${roughM(trouble.budgetM ?? 0)} m one drip run can hold. ` +
				`Move the tap back this way, or split the zone.`
			);
	}
}

/** One of the properties the header offers, and the zones it arrives with. */
export interface DemoYard {
	id: string;
	/** What the header calls it — a name you could say aloud. */
	label: string;
	yard: Yard;
	zones: Hydrozone[];
}

/**
 * The demo properties, in the order the header offers them. The sample lot is
 * deliberately tame; the Madrona house is the one with a deck you can't dig and
 * a courtyard the pipes have to sneak into; the crescent yard is all curves —
 * a walk you can't dig cutting it nearly in two, trees hard against the wall.
 */
export const DEMO_YARDS: DemoYard[] = [
	{ id: sampleYard.id, label: 'Sample', yard: sampleYard, zones: sampleZones },
	{ id: madronaYard.id, label: 'Madrona', yard: madronaYard, zones: madronaZones },
	{ id: crescentYard().id, label: 'Crescent', yard: crescentYard(), zones: crescentZones() }
];

/** Ground that wants water at all — the only plots a zone will accept. */
export function plantable(plot: Plot): boolean {
	return TARGET_MM_PER_WEEK[plot.kind] > 0;
}

/**
 * The one thing the plan may float over itself.
 *
 * A card is always about something you can see on the plan, so it carries
 * where that something sits (plan meters) and the slot hangs the card beside
 * it. `tap-delta` is the exception with nothing to point at — the move it is
 * pricing has already happened — so it docks in a corner instead.
 */
export type PlanCard =
	| { kind: 'part'; id: string; at: Vec2 }
	| { kind: 'patch'; id: number; at: Vec2 }
	| { kind: 'tap-delta' };

/** What a card is about, when it is about something with a name. */
const cardId = (card: PlanCard): string | number | null => ('id' in card ? card.id : null);

/** The same card again — the second click on a glyph, not a different one. */
const sameCard = (a: PlanCard | null, b: PlanCard): boolean =>
	a !== null && a.kind === b.kind && cardId(a) === cardId(b);

/** Anything that can hand focus back — an SVG glyph as readily as a button. */
type Opener = Element & { focus?: () => void };

/**
 * Whether this page was asked to time itself — `?profile` in the URL.
 *
 * A dev flag, and deliberately a URL one: nothing to build, nothing to ship,
 * and a profiled page is a link you can send someone. Absent the flag the
 * planner hands `NOOP_PROFILER` to every recompute, which measures nothing and
 * allocates nothing, and no strip is rendered at all.
 */
export function profileRequested(): boolean {
	if (typeof location === 'undefined') return false;
	// Read by hand rather than through URLSearchParams: this is asked once, at
	// construction, and a mutable URLSearchParams has no business on a rune page.
	return /[?&]profile(?:[=&]|$)/.test(location.search);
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
	 * The one floating card the plan is showing, or null for a calm surface.
	 * Every card on the plan goes through this slot, so opening one always puts
	 * the last one away — see `openCard`.
	 */
	card = $state.raw<PlanCard | null>(null);

	/** Whether anything is floating over the plan right now. */
	cardOpen: boolean = $derived(this.card !== null);

	/**
	 * What was clicked to open the card. Kept off the reactive graph on purpose
	 * — it is a handle to hand focus back to when the card closes, not state
	 * anything paints from.
	 */
	#opener: Opener | null = null;

	/** The glyph or button the open card came from, for the slot's own use. */
	get cardOpener(): Opener | null {
		return this.#opener;
	}

	/**
	 * Show a card. Whatever was open goes away first — one card at a time is the
	 * whole point of the slot — and the thing that opened this one is remembered
	 * so closing can hand focus back to it.
	 */
	openCard(card: PlanCard, opener?: Opener | null): void {
		this.#clearCard();
		this.card = card;
		this.#opener = opener ?? null;
	}

	/** Click a glyph whose card is already open: put it away instead. */
	toggleCard(card: PlanCard, opener?: Opener | null): void {
		if (sameCard(this.card, card)) this.closeCard();
		else this.openCard(card, opener);
	}

	/** Put the card away and give focus back to whatever opened it. */
	closeCard(): void {
		if (!this.card) return;
		const opener = this.#opener;
		this.#clearCard();
		if (opener?.isConnected) opener.focus?.();
	}

	/** Put a card away only if it is that kind — the layer going out, say. */
	closeCardOf(kind: PlanCard['kind']): void {
		if (this.card?.kind === kind) this.closeCard();
	}

	/**
	 * Empty the slot, and undo what the card standing in it was holding open.
	 * The tap comparison is the only card with anything behind it: putting it
	 * away is what "I have read this" means, so the before-snapshot goes too.
	 */
	#clearCard(): void {
		if (this.card?.kind === 'tap-delta') {
			this.tapBefore = null;
			this.tapNote = null;
		}
		this.card = null;
		this.#opener = null;
	}

	/**
	 * Where the tap was before the last move, and what the plan cost there.
	 * Kept in memory only — nothing about a move is written anywhere, so
	 * reloading the page is the same as never having moved it. Null means there
	 * is nothing to compare against and no card to show.
	 */
	tapBefore = $state.raw<{ at: Vec2; tally: PlanTally } | null>(null);

	/**
	 * What the spot the tap was last put on still needs, when it needs anything
	 * — open ground wants a supply stub run out to it.
	 */
	tapNote = $state<string | null>(null);
	/**
	 * What the plan is showing. `pipes` is every trench and run at once — the
	 * buried mainline out to the valve boxes, the 19 mm laterals from each
	 * valve to its sprinklers, and the tubing inside a drip zone. They used to
	 * come apart, and a yard with both on read as noise; one chip that says
	 * "the pipes" is the question people actually ask.
	 */
	layers = $state({ heads: true, pipes: true, water: true, plants: false });
	heatmapMode = $state<HeatmapMode>('depth');

	/**
	 * How close the plan is standing. Plan is the calm default — ground, pipes
	 * at their material widths, heads, the gear you would kneel at. Detail adds
	 * the hardware minutiae: every fitting, every emitter, the wire back to the
	 * timer, and the band shading the drip solver worked in.
	 */
	detail = $state(false);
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
	 * The valve cuts `buildPlan` made, where the remediation ladder moved one
	 * (T-016-03). Empty until the first rebuild, and the banding below stands in.
	 */
	planStations = $state.raw<Station[]>([]);

	/**
	 * The valves the yard needs: every zone split into groups small enough for
	 * the tap to feed one at a time. Same seed, same stations.
	 *
	 * The plan's own cut wins where there is one: a zone the ladder split has
	 * more valves than banding alone would give it, and the program, the
	 * electrical and the boxes all have to agree with the pipe that was laid.
	 */
	stations: Station[] = $derived(
		this.planStations.length > 0
			? this.planStations
			: this.yard.supplyLpm > 0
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

	/**
	 * Whether the dock below the plan is showing the whole assembly. Closed by
	 * default: the schematic is hardware detail, and the plan is about ground.
	 */
	headworksOpen = $state(false);

	/**
	 * Parts of the assembly ringed in the dock, by id — what a glyph on the plan
	 * pointed at. Empty when nobody pointed.
	 */
	headworksRinged = $state.raw<string[]>([]);

	/** Why they are ringed, in plain voice. Null when nobody pointed. */
	headworksNote = $state.raw<string | null>(null);

	/**
	 * Whether this page is timing itself (`?profile`). Fixed for the life of the
	 * page: it decides which profiler every recompute gets, and a flag that
	 * flipped mid-session would leave half a tree behind.
	 */
	readonly profiling: boolean;

	/**
	 * Where the LAST recompute's time went, or null before the first one lands
	 * (and always, when this page is not profiling). Swapped wholesale — the
	 * strip below the dock reads this and nothing else.
	 */
	profile = $state.raw<ProfileReport | null>(null);

	/**
	 * Whether the "Where the time went" strip is showing its tree. Shut by
	 * default: the longest path is on its header either way, and that is the
	 * line that decides what to look at next.
	 */
	profileOpen = $state(false);

	/** Open the strip, or put it away again — what its own header does. */
	toggleProfile(): void {
		this.profileOpen = !this.profileOpen;
	}

	/**
	 * Open the dock, or put it away again — what its own header does. Closing it
	 * takes the part card with it: the glyph that card is about has just left
	 * the screen, and a card pointing at nothing is the thing the slot exists to
	 * stop.
	 */
	toggleHeadworks(): void {
		if (this.headworksOpen) this.closeHeadworks();
		else this.headworksOpen = true;
	}

	/** Put the dock away, and everything that was only true while it was open. */
	closeHeadworks(): void {
		this.headworksOpen = false;
		this.closeCardOf('part');
		this.#clearRinged();
	}

	/**
	 * A glyph on the plan, followed: open the dock and ring the parts it stands
	 * for. The dock is now the thing talking, so whatever card was up goes away.
	 */
	showHeadworks(ids: string[], note: string): void {
		this.closeCard();
		this.headworksOpen = true;
		this.headworksRinged = ids;
		this.headworksNote = note;
	}

	/** Nothing is being pointed at any more. */
	#clearRinged(): void {
		this.headworksRinged = [];
		this.headworksNote = null;
	}

	/**
	 * What this plan comes to in the five figures a tap move changes — pipe,
	 * wire, tubing, fittings, and the head with the least pressure to spare.
	 * Counted off the same materialized parts the shopping list is (tap.ts).
	 */
	tally: PlanTally = $derived(
		tallyPlan({
			yard: this.yard,
			zones: this.zones,
			sprinklers: this.sprinklers,
			dripSystems: this.dripSystems,
			lateralSystems: this.lateralSystems,
			manifold: this.manifold,
			electrical: this.electrical
		})
	);

	/**
	 * The last tap move, priced. It is derived rather than stamped at the moment
	 * of the move because the new plan does not exist yet when the tap lands —
	 * the solve is a frame behind — so this simply re-reads once the pipe is
	 * laid. While `busy` is true it is comparing the old plan with itself and
	 * the card holds off; see PlanView.
	 */
	tapDelta: TapDelta | null = $derived(
		this.tapBefore
			? describeTapMove(this.tapBefore.tally, this.tally, dist(this.tapBefore.at, this.yard.poc))
			: null
	);

	selectedPlot: Plot | null = $derived(
		this.yard.plots.find((p) => p.id === this.selectedPlotId) ?? null
	);

	/** Plantable plots that no zone waters yet. */
	unassigned: Plot[] = $derived(
		this.yard.plots.filter((p) => plantable(p) && !this.zones.some((z) => z.plotIds.includes(p.id)))
	);

	/**
	 * `profiling` is only ever passed by a test; the app reads the URL. See
	 * {@link profileRequested}.
	 */
	constructor({ profiling }: { profiling?: boolean } = {}) {
		this.profiling = profiling ?? profileRequested();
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
	 *
	 * A demo property comes with its own starting zones, which is the one case
	 * where the board does not start empty — pass them and they are copied in,
	 * each taking the next palette slot the way a new zone would.
	 */
	setYard(yard: Yard, provenance: string | null, zones: Hydrozone[] = []): void {
		this.yard = yard;
		this.provenance = provenance;
		this.zones = structuredClone(zones);
		this.colorIndex = {};
		this.#nextColor = 0;
		for (const zone of this.zones) this.colorIndex[zone.id] = this.#nextColor++;
		this.#nextZoneNum = 1;
		this.selectedPlotId = null;
		this.closeCard();
		this.closeHeadworks();
		this.tapBefore = null;
		this.tapNote = null;
		this.#targetRaster = null;
		this.sprinklers = [];
		this.dripNets = [];
		this.laterals = [];
		this.manifold = emptyManifold(this.yard);
		this.requestRebuild();
	}

	/**
	 * Swap in one of the demo properties, zones and all, so it plans straight
	 * away. Same door an imported plan comes through — a demo yard just brings
	 * its own starting zones with it, and no provenance line, because it did
	 * not come from anywhere.
	 */
	useDemoYard(id: string): void {
		const demo = DEMO_YARDS.find((d) => d.id === id);
		if (!demo || this.yard.id === demo.id) return;
		this.setYard(demo.yard, null, demo.zones);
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

	toggleLayer(key: 'heads' | 'pipes' | 'water' | 'plants'): void {
		this.layers[key] = !this.layers[key];
		if (key === 'plants' && !this.layers.plants) this.closeCardOf('patch');
	}

	/** Step in for the hardware, or back out to the calm plan. */
	toggleDetail(): void {
		this.detail = !this.detail;
	}

	/**
	 * Which pipe classes are on the plan right now — the list the legend
	 * describes. It reads off the same solved parts PlanView draws from, so a
	 * legend row can never promise a line the yard has not got: no drip zone,
	 * no 13 mm; no point emitters, no 6 mm; and the 6 mm stubs are Detail's.
	 */
	pipeClassesOnPlan: PipeClass[] = $derived.by(() => {
		if (!this.layers.pipes) return [];
		const on: PipeClass[] = [];
		const hasMain = this.manifold.runs.some((run) => run.net !== null) || this.dripNets.length > 0;
		if (hasMain) on.push(MAINLINE_PIPE_CLASS);
		if (this.laterals.some((lateral) => lateral.net !== null)) on.push(LATERAL_PIPE_CLASS);
		if (this.dripNets.length > 0) on.push('lateral-13mm');
		if (
			this.detail &&
			this.dripSystems.some((system) =>
				system.segments.some((segment) => segment.class === 'feeder-6mm')
			)
		)
			on.push('feeder-6mm');
		return PIPE_CLASS_ORDER.filter((cls) => on.includes(cls));
	});

	// -----------------------------------------------------------------------
	// What could grow here
	// -----------------------------------------------------------------------

	/**
	 * The planting layer's own seed. Separate from `seed` on purpose: shuffling
	 * the planting must not move a single pipe, and re-laying the pipes should
	 * not throw away a planting you were reading.
	 */
	plantingSeed = $state(1);

	/**
	 * Which patch the card is talking about, by its stable cell id. It reads
	 * off the shared card slot rather than keeping a second copy: the patch is
	 * picked exactly while its card is the one showing.
	 */
	pickedPatchId: number | null = $derived(this.card?.kind === 'patch' ? this.card.id : null);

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
	pickPatchAt(point: Vec2, opener?: Opener | null): void {
		const map = this.patchMap;
		if (!map) return;
		const patch = patchAtPoint(map, point);
		if (patch) this.pickPatch(patch, opener);
		else this.closeCardOf('patch');
	}

	/** Pick a patch outright — the plan's own glyph buttons use this. */
	pickPatch(patch: Patch, opener?: Opener | null): void {
		this.toggleCard({ kind: 'patch', id: patch.id, at: patch.center }, opener);
	}

	/** New planting seed, new arrangement. No pipe moves. */
	reshufflePlanting(): void {
		this.plantingSeed += 1;
		this.closeCardOf('patch');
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

	// -----------------------------------------------------------------------
	// Moving the tap
	// -----------------------------------------------------------------------

	/**
	 * Put the tap somewhere else.
	 *
	 * The spot is read the way a person means it (tap.ts): near a wall, or
	 * inside a building, means that wall — a hose bib is bolted through one.
	 * Anywhere else stands where it was put and keeps its note. Either way the
	 * move is kept: a plan that cannot be routed from here is a thing worth
	 * seeing, and the zone cards say so rather than the click being refused.
	 *
	 * What the plan cost before the move is snapshotted here, while the old
	 * hardware is still standing; everything else recomputes down the ordinary
	 * busy path, and the delta card reads out once the pipe is laid.
	 */
	moveTap(at: Vec2): void {
		const spot = snapTap(this.yard, at);
		this.tool = 'select';
		if (dist(spot.at, this.yard.poc) < 1e-6) return;
		// The last card goes away without handing focus anywhere: the pointer is
		// on the yard, and the comparison card takes focus for itself.
		this.#clearCard();
		this.tapBefore = { at: this.yard.poc, tally: this.tally };
		this.tapNote = spot.note ?? null;
		this.#editYard({ ...this.yard, poc: spot.at });
		this.card = { kind: 'tap-delta' };
	}

	/** Put the comparison card away. The tap stays where it was put. */
	dismissTapDelta(): void {
		if (this.card?.kind === 'tap-delta') {
			this.closeCard();
			return;
		}
		this.tapBefore = null;
		this.tapNote = null;
	}

	/**
	 * What this zone cannot do from where the tap is now, one plain sentence
	 * each, and nothing when it can do everything.
	 *
	 * Two different failures land here. Ground the trench cannot reach at all
	 * is already worked out for the whole yard (reach.ts) and is only filtered
	 * to this zone's plots. A drip zone that came back with no network is asked
	 * why (wfc.ts) — usually because the run out to its far end is longer than
	 * one drip line may be, which is exactly what moving the tap changes.
	 */
	zoneTroubles(zoneId: string): string[] {
		const zone = this.zones.find((z) => z.id === zoneId);
		if (!zone || zone.plotIds.length === 0) return [];

		const notes = this.blocked
			.filter((entry) => zone.plotIds.includes(entry.plot.id))
			.map(blockedNote);
		if (notes.length > 0) return notes;

		if (zone.method !== 'drip') return notes;
		if (this.dripNets.some((net) => net.zoneId === zone.id)) return notes;
		const trouble = dripTrouble(buildDripInput(zone, this.yard, { seed: this.seed }));
		const note = dripTroubleNote(zone.name, trouble);
		if (note) notes.push(note);
		return notes;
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
					// Timing is a measurement, not an ingredient: the clock arrives from
					// here, outside the engine, and the plan is the same plan either way.
					const profiler = this.profiling ? makeProfiler(() => performance.now()) : null;
					const plan = buildPlan(this.yard, this.zones, {
						seed: this.seed,
						profiler: profiler ?? NOOP_PROFILER
					});
					if (profiler) this.profile = report(profiler.tree());
					this.sprinklers = plan.sprinklers;
					this.dripNets = plan.dripNets;
					this.laterals = plan.laterals;
					this.manifold = plan.manifold;
					this.planStations = plan.stations ?? [];
				} finally {
					this.busy = false;
				}
			}, 0);
		});
	}
}
