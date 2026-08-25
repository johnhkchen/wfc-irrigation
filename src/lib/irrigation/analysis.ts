/**
 * Water analysis: turns a layout + regimen into "how much water actually lands
 * where", weekly, on a raster over the yard.
 *
 * Physics model (simple, honest, self-calibrating):
 * - A sprinkler head rains a triangular radial profile, K * (1 - d/R) inside
 *   its arc. Overlapping triangles from a head-to-head lattice sum to a nearly
 *   flat field — which is why head-to-head spacing exists. K is calibrated
 *   once per head model so that a full-overlap lattice yields the spec-sheet
 *   precipitation rate.
 * - A drip emitter wets a cone over the soil's wetted circle, scaled so the
 *   cone's volume equals the emitter's weekly output (mm * m^2 == liters).
 *
 * Plants, where a plot names them (T-020-01). A bed that says where its shrubs
 * stand is point demand, not area demand: an emitter inside it waters the plant
 * it reaches, so its cone is laid AT that plant rather than at the cell the
 * router happened to put it in, and the zone's stats then say how many plants
 * actually got a full drink. Every liter is still the hardware's — nothing is
 * created or lost by the move — and an emitter with no plant within a wetted
 * radius stays exactly where it is, because water in open mulch is water in
 * open mulch and the map should say so. A plot that names no plants is
 * untouched, which is why every unplanted yard reads bit for bit as before.
 *
 * One path for every dripper. An in-bed cell discharges as inline dripline
 * (2.2 Lph) and a tree well as a point emitter (4 Lph), but that difference is
 * decided once, in `buildDripInput`, and carried on the cell — so this module
 * reads `emitterFlowLph(net, cell)` and knows nothing about beds or tape. There
 * is deliberately no second analysis path for bed hardware: a layout the solver
 * did not lay is a layout the heatmap cannot see.
 */
import type {
	AnalysisGrid,
	DripNetwork,
	Hydrozone,
	PlantTally,
	PlantWater,
	SprinklerHead,
	SprinklerLayout,
	Vec2,
	WaterReport,
	Yard,
	ZoneStats,
	ZoneVerdict
} from './types';
import { emitterFlowLph } from './types';
import { plantWantL, plantsOf } from './plants';
import { headModel, TARGET_MM_PER_WEEK, TARGET_TOLERANCE, WETTED_RADIUS_M } from './catalog';
import { angleInArc, angleOfDeg, bbox, len, pointInRing, ringArea, sub } from './geometry';

export interface AnalyzeOptions {
	/** Analysis raster cell size, meters. Default 0.25. */
	cellM?: number;
}

// ---------------------------------------------------------------------------
// Single-head profile + per-model calibration
// ---------------------------------------------------------------------------

/**
 * Peak-rate constant per head model, chosen so a synthetic 5x5 square lattice
 * of full-circle heads at spacing R produces a mean field rate equal to the
 * model's spec-sheet precipMmPerHr over the central R x R lattice cell
 * (sampled every 0.1 m). Lazy, cached, deterministic.
 */
const K_CACHE = new Map<string, number>();

function calibrationK(modelId: string): number {
	const cached = K_CACHE.get(modelId);
	if (cached !== undefined) return cached;

	const model = headModel(modelId);
	const R = model.radiusM;

	// 5x5 lattice of full-circle heads at spacing R.
	const heads: Vec2[] = [];
	for (let i = 0; i < 5; i++) for (let j = 0; j < 5; j++) heads.push([i * R, j * R]);

	// Mean unit-K rate over the central R x R cell, [2R,3R] x [2R,3R].
	const step = 0.1;
	const n = Math.max(1, Math.round(R / step));
	let sum = 0;
	for (let a = 0; a < n; a++) {
		for (let b = 0; b < n; b++) {
			const px = 2 * R + (a + 0.5) * step;
			const py = 2 * R + (b + 0.5) * step;
			for (const [hx, hy] of heads) {
				const d = Math.hypot(px - hx, py - hy);
				if (d <= R) sum += 1 - d / R;
			}
		}
	}
	const meanUnit = sum / (n * n);
	const k = meanUnit > 0 ? model.precipMmPerHr / meanUnit : 0;
	K_CACHE.set(modelId, k);
	return k;
}

/**
 * Instantaneous application rate (mm/hr) of one head at a point.
 * Zero outside the throw radius or outside the watered arc.
 */
export function sprinklerRateAt(p: Vec2, head: SprinklerHead): number {
	const R = head.radiusM;
	const v = sub(p, head.at);
	const d = len(v);
	if (d > R) return 0;
	if (!angleInArc(angleOfDeg(v), head.arcStartDeg, head.arcDeg)) return 0;
	return calibrationK(head.modelId) * (1 - d / R);
}

// ---------------------------------------------------------------------------
// analyze
// ---------------------------------------------------------------------------

const WATERED_KINDS = new Set(['lawn', 'bed', 'tree-well']);

const clampi = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

const fmtLpm = (v: number): number => Number(v.toFixed(1));

export function analyze(
	yard: Yard,
	zones: Hydrozone[],
	sprinklers: SprinklerLayout[],
	dripNets: DripNetwork[],
	opts?: AnalyzeOptions
): WaterReport {
	const cellM = opts?.cellM ?? 0.25;
	const cols = Math.max(1, Math.ceil(yard.size[0] / cellM - 1e-9));
	const rows = Math.max(1, Math.ceil(yard.size[1] / cellM - 1e-9));
	const cx = (c: number): number => (c + 0.5) * cellM;
	const cy = (r: number): number => (r + 0.5) * cellM;

	// Which planted plot (lawn/bed/tree-well) owns each cell center; -1 = none.
	const planted = yard.plots.filter((pl) => WATERED_KINDS.has(pl.kind));
	const cellPlot = new Int32Array(cols * rows).fill(-1);
	for (let pi = 0; pi < planted.length; pi++) {
		const ring = planted[pi].ring;
		const bb = bbox(ring);
		const c0 = clampi(Math.floor(bb.min[0] / cellM), 0, cols - 1);
		const c1 = clampi(Math.floor(bb.max[0] / cellM), 0, cols - 1);
		const r0 = clampi(Math.floor(bb.min[1] / cellM), 0, rows - 1);
		const r1 = clampi(Math.floor(bb.max[1] / cellM), 0, rows - 1);
		for (let r = r0; r <= r1; r++) {
			for (let c = c0; c <= c1; c++) {
				const idx = r * cols + c;
				if (cellPlot[idx] === -1 && pointInRing([cx(c), cy(r)], ring)) cellPlot[idx] = pi;
			}
		}
	}

	const zoneById = new Map(zones.map((z) => [z.id, z]));
	const depth = new Float64Array(cols * rows); // mm/week, planted cells only

	/** Add `fn(idx, d)` over planted cells whose centers lie within `reach` of `at`. */
	const splat = (at: Vec2, reach: number, fn: (idx: number, d: number) => void): void => {
		const c0 = clampi(Math.floor((at[0] - reach) / cellM), 0, cols - 1);
		const c1 = clampi(Math.floor((at[0] + reach) / cellM), 0, cols - 1);
		const r0 = clampi(Math.floor((at[1] - reach) / cellM), 0, rows - 1);
		const r1 = clampi(Math.floor((at[1] + reach) / cellM), 0, rows - 1);
		for (let r = r0; r <= r1; r++) {
			for (let c = c0; c <= c1; c++) {
				const idx = r * cols + c;
				if (cellPlot[idx] < 0) continue;
				const d = Math.hypot(cx(c) - at[0], cy(r) - at[1]);
				if (d <= reach) fn(idx, d);
			}
		}
	};

	// Sprinkler zones: rate(p) * hours/week.
	for (const layout of sprinklers) {
		const zone = zoneById.get(layout.zoneId);
		if (!zone) continue;
		const hoursPerWeek = (zone.regimen.minutes / 60) * zone.regimen.runsPerWeek;
		for (const head of layout.heads) {
			splat(head.at, head.radiusM, (idx) => {
				const rate = sprinklerRateAt([cx(idx % cols), cy(Math.floor(idx / cols))], head);
				if (rate > 0) depth[idx] += rate * hoursPerWeek;
			});
		}
	}

	// Drip zones: volume-conserving cone per emitter, already weekly.
	const wetR = WETTED_RADIUS_M[yard.soil];

	// The plants of every planted plot, flattened once, with an index per plot
	// so an emitter that lands in a bed only ever looks at that bed's plants.
	const plantsFrom: number[][] = planted.map(() => []);
	const plantOf: Array<{ plotIndex: number; index: number }> = [];
	planted.forEach((pl, pi) => {
		plantsOf(pl).forEach((_, k) => {
			plantsFrom[pi].push(plantOf.length);
			plantOf.push({ plotIndex: pi, index: k });
		});
	});
	/** Liters a week reaching each plant — filled as the emitters are splatted. */
	const gotL = new Float64Array(plantOf.length);

	/**
	 * The plant an emitter at `at` is for: the nearest one in the same plot,
	 * within a wetted radius. `-1` where the emitter stands in open mulch, which
	 * is the answer for every plot nobody has planted.
	 */
	const plantForEmitter = (at: Vec2): number => {
		const c = clampi(Math.floor(at[0] / cellM), 0, cols - 1);
		const r = clampi(Math.floor(at[1] / cellM), 0, rows - 1);
		const pi = cellPlot[r * cols + c];
		if (pi < 0) return -1;
		let best = -1;
		let bestD = wetR;
		for (const g of plantsFrom[pi]) {
			const d = Math.hypot(at[0] - plantAt(g)[0], at[1] - plantAt(g)[1]);
			if (d < bestD) {
				bestD = d;
				best = g;
			}
		}
		return best;
	};
	function plantAt(g: number): Vec2 {
		const { plotIndex, index } = plantOf[g];
		return plantsOf(planted[plotIndex])[index].at;
	}

	for (const net of dripNets) {
		const zone = zoneById.get(net.zoneId);
		if (!zone) continue;
		const hoursPerWeek = (zone.regimen.minutes / 60) * zone.regimen.runsPerWeek;
		for (const cell of net.cells) {
			if (!cell.emitter) continue;
			const volL = emitterFlowLph(net, cell) * hoursPerWeek;
			const d0 = (3 * volL) / (Math.PI * wetR * wetR); // peak depth, mm
			const cellAt: Vec2 = [
				net.grid.origin[0] + (cell.col + 0.5) * net.grid.cellM,
				net.grid.origin[1] + (cell.row + 0.5) * net.grid.cellM
			];
			// A dripper in a planted bed waters the plant it reaches, so its cone
			// is drawn there. Same liters, moved the half meter the router could
			// not know about.
			const g = plantOf.length > 0 ? plantForEmitter(cellAt) : -1;
			if (g >= 0) gotL[g] += volL;
			const at = g >= 0 ? plantAt(g) : cellAt;
			splat(at, wetR, (idx, d) => {
				depth[idx] += d0 * (1 - d / wetR);
			});
		}
	}

	// Final raster: NaN off planted ground.
	const mmPerWeek = new Float32Array(cols * rows);
	for (let i = 0; i < mmPerWeek.length; i++) mmPerWeek[i] = cellPlot[i] < 0 ? NaN : depth[i];

	const grid: AnalysisGrid = { origin: [0, 0], cellM, cols, rows, mmPerWeek };

	// Per-zone stats.
	const plantedIndexById = new Map(planted.map((pl, i) => [pl.id, i]));
	const plotById = new Map(yard.plots.map((pl) => [pl.id, pl]));

	const zoneStats: ZoneStats[] = zones.map((zone) => {
		const own = new Set<number>();
		for (const pid of zone.plotIds) {
			const i = plantedIndexById.get(pid);
			if (i !== undefined) own.add(i);
		}
		const values: number[] = [];
		for (let i = 0; i < cellPlot.length; i++) {
			if (cellPlot[i] >= 0 && own.has(cellPlot[i])) values.push(depth[i]);
		}

		let minMm = 0,
			avgMm = 0,
			maxMm = 0,
			duLq = 0;
		if (values.length > 0) {
			values.sort((a, b) => a - b);
			minMm = values[0];
			maxMm = values[values.length - 1];
			const mean = values.reduce((s, v) => s + v, 0) / values.length;
			avgMm = mean;
			if (mean > 0) {
				const q = Math.max(1, Math.floor(values.length / 4));
				const lqMean = values.slice(0, q).reduce((s, v) => s + v, 0) / q;
				duLq = lqMean / mean;
			}
		}

		// Water totals: what the hardware actually pushes out.
		let headFlowLpm = 0;
		let emitterCount = 0;
		let litersPerWeek = 0;
		for (const layout of sprinklers) {
			if (layout.zoneId !== zone.id) continue;
			for (const head of layout.heads) headFlowLpm += head.flowLpm;
		}
		litersPerWeek += headFlowLpm * zone.regimen.minutes * zone.regimen.runsPerWeek;
		let dripFlowLpm = 0;
		for (const net of dripNets) {
			if (net.zoneId !== zone.id) continue;
			for (const cell of net.cells) {
				if (!cell.emitter) continue;
				emitterCount++;
				dripFlowLpm += emitterFlowLph(net, cell) / 60;
				litersPerWeek +=
					emitterFlowLph(net, cell) * (zone.regimen.minutes / 60) * zone.regimen.runsPerWeek;
			}
		}
		const flowLpm = headFlowLpm + dripFlowLpm;
		const hasSources = headFlowLpm > 0 || emitterCount > 0;

		// Area-weighted target over the zone's plots.
		let areaSum = 0,
			targetSum = 0;
		for (const pid of zone.plotIds) {
			const pl = plotById.get(pid);
			if (!pl) continue;
			const a = ringArea(pl.ring);
			areaSum += a;
			targetSum += a * TARGET_MM_PER_WEEK[pl.kind];
		}
		const targetMmPerWeek = areaSum > 0 ? targetSum / areaSum : 0;

		let verdict: ZoneVerdict;
		if (targetMmPerWeek > 0) {
			if (avgMm < targetMmPerWeek * (1 - TARGET_TOLERANCE)) verdict = 'under';
			else if (avgMm > targetMmPerWeek * (1 + TARGET_TOLERANCE)) verdict = 'over';
			else verdict = 'ok';
		} else {
			verdict = avgMm > 1e-9 ? 'over' : 'ok';
		}

		// The plants of this zone's plots, one by one: what each asked for, what
		// reached it, and whether that is a full drink.
		let plantWater: PlantTally | undefined;
		const zonePlants: PlantWater[] = [];
		for (const pi of zone.plotIds
			.map((pid) => plantedIndexById.get(pid))
			.filter((i): i is number => i !== undefined)) {
			const pl = planted[pi];
			plantsFrom[pi].forEach((g, k) => {
				const plant = plantsOf(pl)[k];
				const wantedL = plantWantL(plant, zone.regimen);
				const share = wantedL > 0 ? gotL[g] / wantedL : 0;
				zonePlants.push({
					plotId: pl.id,
					index: k,
					at: plant.at,
					kind: plant.kind,
					wantedL,
					gotL: gotL[g],
					share,
					watered: share >= 1 - TARGET_TOLERANCE
				});
			});
		}
		if (zonePlants.length > 0) {
			plantWater = {
				total: zonePlants.length,
				watered: zonePlants.filter((p) => p.watered).length,
				wantedLPerWeek: zonePlants.reduce((sum, p) => sum + p.wantedL, 0),
				gotLPerWeek: zonePlants.reduce((sum, p) => sum + p.gotL, 0),
				plants: zonePlants
			};
		}

		const notes: string[] = [];
		if (plantWater) {
			notes.push(`${plantWater.watered} of ${plantWater.total} plants fully watered`);
		}
		if (!hasSources) {
			notes.push(`"${zone.name}" has no heads or drip network — it waters nothing`);
		}
		if (flowLpm > yard.supplyLpm) {
			notes.push(`needs ${fmtLpm(flowLpm)} Lpm but the tap gives ${fmtLpm(yard.supplyLpm)}`);
		}
		if (zone.method !== 'drip' && hasSources && duLq < 0.6) {
			notes.push(
				`patchy coverage: DU_LQ ${duLq.toFixed(2)} — the driest quarter gets well under the average`
			);
		}

		return {
			zoneId: zone.id,
			minMm,
			avgMm,
			maxMm,
			duLq,
			litersPerWeek,
			flowLpm,
			targetMmPerWeek,
			verdict,
			...(plantWater ? { plantWater } : {}),
			notes
		};
	});

	return { grid, zones: zoneStats };
}
