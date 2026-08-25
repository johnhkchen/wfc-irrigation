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
 *
 * Determinism: no Math.random anywhere — reshuffling just bumps the seed.
 */
import { analyze, buildPlan, sampleYard, sampleZones, TARGET_MM_PER_WEEK } from '#lib';
import type {
	DripNetwork,
	Hydrozone,
	Plot,
	Regimen,
	SprinklerLayout,
	WateringMethod,
	WaterReport,
	Yard
} from '#lib';
import { buildTargetRaster, renderHeatmap } from './heatmap.ts';
import type { Heatmap, HeatmapMode } from './heatmap.ts';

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
	layers = $state({ heads: true, drip: true, water: true });
	heatmapMode = $state<HeatmapMode>('depth');
	busy = $state(false);

	/** Laid-out hardware; swapped wholesale after each rebuild. */
	sprinklers = $state.raw<SprinklerLayout[]>([]);
	dripNets = $state.raw<DripNetwork[]>([]);

	/** Palette slot per zone id, by creation order; survives zone removal. */
	colorIndex = $state<Record<string, number>>({});
	#nextColor = 0;
	#nextZoneNum = 1;
	#rebuildQueued = false;
	#targetRaster: Float32Array | null = null;

	/** Fast pass: where the water lands, live with every slider move. */
	report: WaterReport = $derived(analyze(this.yard, this.zones, this.sprinklers, this.dripNets));

	heatmap: Heatmap = $derived.by(() => {
		const grid = this.report.grid;
		this.#targetRaster ??= buildTargetRaster(this.yard, grid);
		return renderHeatmap(grid, this.heatmapMode, this.#targetRaster);
	});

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
		this.#targetRaster = null;
		this.sprinklers = [];
		this.dripNets = [];
		this.requestRebuild();
	}

	toggleLayer(key: 'heads' | 'drip' | 'water'): void {
		this.layers[key] = !this.layers[key];
	}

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
				} finally {
					this.busy = false;
				}
			}, 0);
		});
	}
}
