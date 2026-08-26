/**
 * The walk-through: grading a finished plan the way an auditor walks a yard,
 * station by station, and saying in plain words what to fix.
 *
 * Four things are worth writing down about a station, all of them measurable
 * from what the plan already carries:
 * - it waters unevenly, so the dry patches decide the run time
 *   (docs/knowledge/irrigation-numbers.md §"Scheduling & audit"),
 * - one of its heads throws water onto the driveway or the house wall,
 * - its heads rain at different speeds, so no run time is right for all of
 *   them (§"Hydraulics", the 20% variation rule), or
 * - it asks for more water at once than the tap can give.
 *
 * Everything here reads: `auditPlan` never touches the plan or the stations it
 * is handed. Findings are keyed to the stations from stations.ts, because a
 * station is what a person actually goes and turns on.
 *
 * Units follow types.ts: meters, y down, angles in degrees clockwise on
 * screen, head flow in liters/minute (Lpm), application rate in mm/hour. Pure
 * and framework-free — no DOM, no `Math.random`, same findings every run.
 */
import type { IrrigationPlan, Plot, PlotKind, SprinklerHead, Vec2 } from './types';
import type { Station } from './stations';
import { angleInArc, angleOfDeg, pointInRing } from './geometry';
import { blastRadiusLines, findabilityNote, planFindability } from './repair';
import { digDayNote, digPasses } from './passes';
import { MAINLINE_LABEL } from './manifold';

// ---------------------------------------------------------------------------
// Thresholds. Every one of these has a source; none of them is a taste call.
// ---------------------------------------------------------------------------

/**
 * The evenness floor for sprinklers: **DU_LQ 0.70**, the "good for sprinklers"
 * mark documented on `ZoneStats.duLq` (IA Audit Guidelines; ASABE S436.1).
 * Below it, the driest quarter is far enough behind the average that the run
 * time has to be stretched to reach it.
 */
export const MIN_DU_LQ = 0.7;

/**
 * How much of a head's throw may land on ground that grows nothing before it
 * is worth a mention: **10%** of the arc's area. Under that it is spray drift
 * at the edge of a bed; over it, the head is watering the paving.
 */
export const MAX_OVERSPRAY_FRACTION = 0.1;

/**
 * How far apart the heads on one valve may rain: **20%** spread, from the
 * ≤ 20% variation rule (docs/knowledge/irrigation-numbers.md §"Hydraulics";
 * NRCS CPS 442). Past that no single run time suits every head on the valve.
 */
export const MAX_PRECIP_SPREAD = 0.2;

/** How finely the watered arc is sampled when measuring overspray, meters. */
export const OVERSPRAY_SAMPLE_M = 0.25;

/** Ground that grows nothing — water landing here is water thrown away. */
const NON_PLANTABLE: ReadonlySet<PlotKind> = new Set<PlotKind>(['structure', 'paving']);

/** Minutes in an hour — flow in Lpm becomes an application rate in mm/hr. */
const MIN_PER_HR = 60;

/**
 * Run-time multiplier: **RTM = 1 / (0.4 + 0.6 × DU_LQ)**
 * (docs/knowledge/irrigation-numbers.md §"Scheduling & audit"; IA Audit
 * Guidelines Eq. 3-11). Evenness 0.70 asks for ×1.22 — a fifth longer, so the
 * driest quarter still gets what it needs.
 */
export function runTimeMultiplier(duLq: number): number {
	return 1 / (0.4 + 0.6 * duLq);
}

/**
 * What one head puts down over the ground it actually covers, mm/hour: its
 * flow spread over the thrown sector, `flowLpm / (π·r²·arcDeg/360)`. One
 * liter/minute over one square meter is one millimeter per minute.
 */
export function headPrecipMmPerHr(head: SprinklerHead): number {
	const area = Math.PI * head.radiusM * head.radiusM * (head.arcDeg / 360);
	return area > 0 ? (head.flowLpm / area) * MIN_PER_HR : 0;
}

// ---------------------------------------------------------------------------
// Findings
// ---------------------------------------------------------------------------

export type AuditFindingKind =
	'low-uniformity' | 'overspray' | 'unmatched-precip' | 'over-capacity';

/** One thing wrong with one station, with the numbers behind the sentence. */
export interface AuditFinding {
	stationId: string;
	kind: AuditFindingKind;
	/** Plain kitchen-table English — this is what a person reads. */
	message: string;
	/** The measurements the sentence is built from. */
	data: Record<string, number>;
}

/** Reading order within a station: coverage, then waste, then hydraulics. */
const KIND_ORDER: readonly AuditFindingKind[] = [
	'low-uniformity',
	'overspray',
	'unmatched-precip',
	'over-capacity'
];

const round = (v: number, places = 2): number => Number(v.toFixed(places));

const pct = (fraction: number): number => Math.round(fraction * 100);

/** Compass bearing of a direction, y DOWN (so north is −y, east is +x). */
const COMPASS: readonly string[] = [
	'east',
	'south-east',
	'south',
	'south-west',
	'west',
	'north-west',
	'north',
	'north-east'
];

const compassOf = (deg: number): string => COMPASS[Math.round(deg / 45) % 8];

/** The way to swivel a head so its water comes back off the hardscape. */
const awayFrom = (deg: number): string => compassOf((deg + 180) % 360);

// ---------------------------------------------------------------------------
// Overspray: sampling one head's watered arc
// ---------------------------------------------------------------------------

interface Overspray {
	/** Share of the thrown arc that lands on hardscape, 0..1. */
	fraction: number;
	/** The non-plantable plot taking the most of it. */
	plot: Plot | null;
	/** Bearing from the head to the middle of the wasted water, degrees. */
	towardDeg: number;
}

/**
 * Walk a square lattice of sample points across the head's throw circle at
 * `OVERSPRAY_SAMPLE_M` steps, keep the ones inside the watered arc, and count
 * how many sit on ground that grows nothing. Equal-area samples, so the count
 * is the area share.
 */
function measureOverspray(head: SprinklerHead, hardscape: readonly Plot[]): Overspray {
	const step = OVERSPRAY_SAMPLE_M;
	const R = head.radiusM;
	const n = Math.max(1, Math.ceil((2 * R) / step));
	let total = 0;
	let wasted = 0;
	let sumX = 0;
	let sumY = 0;
	const byPlot = new Map<string, { plot: Plot; count: number }>();

	for (let i = 0; i < n; i++) {
		for (let j = 0; j < n; j++) {
			const dx = -R + (i + 0.5) * ((2 * R) / n);
			const dy = -R + (j + 0.5) * ((2 * R) / n);
			if (dx * dx + dy * dy > R * R) continue;
			if (!angleInArc(angleOfDeg([dx, dy]), head.arcStartDeg, head.arcDeg)) continue;
			total++;
			const p: Vec2 = [head.at[0] + dx, head.at[1] + dy];
			for (const plot of hardscape) {
				if (!pointInRing(p, plot.ring)) continue;
				wasted++;
				sumX += dx;
				sumY += dy;
				const seen = byPlot.get(plot.id);
				if (seen) seen.count++;
				else byPlot.set(plot.id, { plot, count: 1 });
				break;
			}
		}
	}

	let worst: Plot | null = null;
	let worstCount = 0;
	for (const { plot, count } of byPlot.values()) {
		// Ties by id, so the sentence never depends on plot order.
		if (count > worstCount || (count === worstCount && worst !== null && plot.id < worst.id)) {
			worst = plot;
			worstCount = count;
		}
	}

	return {
		fraction: total > 0 ? wasted / total : 0,
		plot: worst,
		towardDeg: wasted > 0 ? angleOfDeg([sumX / wasted, sumY / wasted]) : 0
	};
}

// ---------------------------------------------------------------------------
// auditPlan
// ---------------------------------------------------------------------------

/**
 * Walk every station of a finished plan and write down what is wrong with it.
 *
 * The three sprinkler findings only apply where there are heads: a drip
 * station has no arc to throw and no nozzles to mismatch, and the evenness
 * floor is the sprinkler one. Capacity applies to everything that opens a
 * valve.
 *
 * Findings come back ordered by station (in the order the stations were given)
 * and then by kind, so two runs of the same plan read the same.
 */
export function auditPlan(plan: IrrigationPlan, stations: readonly Station[]): AuditFinding[] {
	const headById = new Map<string, SprinklerHead>();
	for (const layout of plan.sprinklers) {
		for (const head of layout.heads) headById.set(head.id, head);
	}
	const statsByZone = new Map(plan.report.zones.map((z) => [z.zoneId, z]));
	const hardscape = plan.yard.plots.filter((pl) => NON_PLANTABLE.has(pl.kind));
	const supplyLpm = plan.yard.supplyLpm;

	const out: AuditFinding[] = [];

	stations.forEach((station) => {
		const found: AuditFinding[] = [];
		const heads = (station.headIds ?? [])
			.map((id) => headById.get(id))
			.filter((h): h is SprinklerHead => h !== undefined);

		// 1. Uneven coverage — the driest quarter decides the run time.
		const stats = statsByZone.get(station.zoneId);
		if (heads.length > 0 && stats && stats.avgMm > 0 && stats.duLq < MIN_DU_LQ) {
			const rtm = runTimeMultiplier(stats.duLq);
			found.push({
				stationId: station.id,
				kind: 'low-uniformity',
				message:
					`Station ${station.id} waters unevenly — the driest patches get well under ` +
					`the rest of the ground (evenness ${round(stats.duLq)}). Run it about ` +
					`${pct(rtm - 1)}% longer (×${round(rtm)}) so those patches still get a soaking, ` +
					`or add a head where it is thin.`,
				data: {
					duLq: round(stats.duLq, 4),
					rtm: round(rtm, 4),
					minMm: round(stats.minMm),
					avgMm: round(stats.avgMm)
				}
			});
		}

		// 2. Water landing on the driveway, the path, the house wall.
		for (const head of heads) {
			if (hardscape.length === 0) break;
			const spray = measureOverspray(head, hardscape);
			if (spray.fraction <= MAX_OVERSPRAY_FRACTION || !spray.plot) continue;
			found.push({
				stationId: station.id,
				kind: 'overspray',
				message:
					`Station ${station.id} waters the ${spray.plot.name.toLowerCase()} — about ` +
					`${pct(spray.fraction)}% of what head ${head.id} throws lands there. Swivel it ` +
					`roughly 10° ${awayFrom(spray.towardDeg)}, or fit a smaller nozzle.`,
				data: {
					fraction: round(spray.fraction, 4),
					arcDeg: round(head.arcDeg, 1),
					radiusM: round(head.radiusM),
					flowLpm: round(head.flowLpm)
				}
			});
		}

		// 3. Heads on one valve raining at different speeds.
		if (heads.length > 1) {
			const rates = heads.map(headPrecipMmPerHr).filter((r) => r > 0);
			if (rates.length > 1) {
				const min = Math.min(...rates);
				const max = Math.max(...rates);
				const mean = rates.reduce((s, r) => s + r, 0) / rates.length;
				const spread = mean > 0 ? (max - min) / mean : 0;
				if (spread > MAX_PRECIP_SPREAD) {
					found.push({
						stationId: station.id,
						kind: 'unmatched-precip',
						message:
							`Station ${station.id} mixes heads that rain at different speeds — the ` +
							`fastest lays down ${round(max, 1)} mm an hour and the slowest ` +
							`${round(min, 1)}, so no run time suits both. Match the nozzles, or give ` +
							`them their own valves.`,
						data: {
							minMmPerHr: round(min, 2),
							maxMmPerHr: round(max, 2),
							meanMmPerHr: round(mean, 2),
							spread: round(spread, 4)
						}
					});
				}
			}
		}

		// 4. Asking for more water at once than the tap gives.
		if (station.flowLpm > supplyLpm) {
			found.push({
				stationId: station.id,
				kind: 'over-capacity',
				message:
					`Station ${station.id} asks for ${round(station.flowLpm, 1)} liters a minute but ` +
					`the tap only gives ${round(supplyLpm, 1)}. Split it across two valves so they ` +
					`take turns, or drop a head.`,
				data: { flowLpm: round(station.flowLpm, 2), supplyLpm: round(supplyLpm, 2) }
			});
		}

		found.sort((a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind));
		for (const f of found) out.push(f);
	});

	return out;
}

// ---------------------------------------------------------------------------
// The report
// ---------------------------------------------------------------------------

/** What a station with nothing wrong with it gets. */
export const CLEAN_BILL_LINE = 'Nothing to fix — this one waters what it should.';

/** What the whole report says when no station has anything wrong with it. */
export const CLEAN_PLAN_LINE = 'Nothing to fix — every station waters what it should.';

/**
 * The findings as something a person reads: one section per station, one line
 * per finding, plain words with the numbers kept in parentheses.
 *
 * Pass `stationIds` — every station in the plan, in plan order — to give the
 * quiet stations their clean bill too; without it the report only covers the
 * stations that turned something up.
 *
 * Pass `plan` as well and the report opens with the three things that are true
 * of the WHOLE yard rather than of any one station: how much of it one break
 * takes down and how much of its pipe somebody could find again (T-023-02,
 * repair.ts), and what the digging day looks like — how many times somebody
 * sets a trencher down (T-024-01, passes.ts). Leave it out and the report is
 * exactly what it was.
 */
export function renderAuditReport(
	findings: readonly AuditFinding[],
	stationIds?: readonly string[],
	plan?: IrrigationPlan
): string {
	const byStation = new Map<string, AuditFinding[]>();
	for (const f of findings) {
		const list = byStation.get(f.stationId);
		if (list) list.push(f);
		else byStation.set(f.stationId, [f]);
	}

	const ids = stationIds ?? [...byStation.keys()];
	const lines: string[] = ['# What the walk-through found', ''];

	if (plan) {
		lines.push('## The whole yard', '');
		// One line on an ordinary yard; one line PER ISLAND where a slab cut the
		// ground into patches that cannot take each other down (T-025-01).
		for (const line of blastRadiusLines(plan)) lines.push(`- ${line}`);
		const main = planFindability(plan).find((f) => f.id === MAINLINE_LABEL);
		if (main) lines.push(`- ${findabilityNote(main)}.`);
		lines.push(`- ${digDayNote(digPasses(plan))}.`);
		lines.push('');
	}

	if (ids.length === 0) {
		lines.push(CLEAN_PLAN_LINE, '');
		return lines.join('\n');
	}

	if (findings.length === 0) {
		lines.push(CLEAN_PLAN_LINE, '');
	}

	for (const id of ids) {
		lines.push(`## Station ${id}`, '');
		const own = byStation.get(id) ?? [];
		if (own.length === 0) lines.push(`- ${CLEAN_BILL_LINE}`);
		else for (const f of own) lines.push(`- ${f.message}`);
		lines.push('');
	}

	return lines.join('\n');
}
