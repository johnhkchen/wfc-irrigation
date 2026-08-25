import { describe, expect, it } from 'vitest';
import { buildStations, stationCount } from './stations';
import type { Station } from './stations';
import { buildPlan } from './plan';
import { dirOfDeg, dist, longestEdgeAngleDeg } from './geometry';
import { sampleYard, sampleZones } from './fixtures/sample-yard';
import type { IrrigationPlan, SprinklerHead, Vec2 } from './types';
import { emitterFlowLph } from './types';

/** The sample yard's tap: what T-003-01 says this house can safely give. */
const CAPACITY_LPM = 30;

const LPH_PER_LPM = 60;

const plan: IrrigationPlan = buildPlan(sampleYard, sampleZones, { seed: 1 });
const stations = buildStations(plan.sprinklers, plan.dripNets, CAPACITY_LPM);

const forZone = (zoneId: string): Station[] => stations.filter((s) => s.zoneId === zoneId);

/** What each zone asks for, computed from the plan rather than typed in. */
const zoneFlows = new Map<string, number>();
for (const layout of plan.sprinklers) {
	zoneFlows.set(
		layout.zoneId,
		layout.heads.reduce((sum, h) => sum + h.flowLpm, 0)
	);
}
for (const net of plan.dripNets) {
	// Per cell: a bed cell is a dripline outlet (2.2 Lph), a tree well a point
	// emitter (4 Lph), so the zone's flow is a sum and not a multiplication.
	const lph = net.cells.reduce((sum, c) => sum + (c.emitter ? emitterFlowLph(net, c) : 0), 0);
	zoneFlows.set(net.zoneId, lph / LPH_PER_LPM);
}

const cellKey = (c: { col: number; row: number }) => `${c.col},${c.row}`;

const headById = new Map<string, SprinklerHead>();
for (const layout of plan.sprinklers) for (const h of layout.heads) headById.set(h.id, h);

const headsOf = (station: Station): SprinklerHead[] =>
	(station.headIds ?? []).map((id) => headById.get(id)!);

/**
 * Where a point falls along a plot's long axis — the longest-edge frame heads.ts
 * lays the lattice out in. Bands are cut straight across this axis, so a
 * station's heads occupy one interval of it.
 */
const projector = (plotId: string): ((at: Vec2) => number) => {
	const ring = sampleYard.plots.find((p) => p.id === plotId)!.ring;
	const [ax, ay] = dirOfDeg(longestEdgeAngleDeg(ring));
	return (at) => at[0] * ax + at[1] * ay;
};

/** The span of one station's heads on one plot, along that plot's long axis. */
const spanOn = (station: Station, plotId: string): { min: number; max: number } | null => {
	const along = projector(plotId);
	const vals = headsOf(station)
		.filter((h) => h.plotId === plotId)
		.map((h) => along(h.at));
	return vals.length ? { min: Math.min(...vals), max: Math.max(...vals) } : null;
};

/** Every head reachable from every other when linked at `limitM`. */
const isConnected = (heads: SprinklerHead[], limitM: number): boolean => {
	if (heads.length <= 1) return true;
	const seen = new Set([0]);
	const queue = [0];
	while (queue.length > 0) {
		const i = queue.pop()!;
		for (let j = 0; j < heads.length; j++) {
			if (seen.has(j) || dist(heads[i].at, heads[j].at) > limitM) continue;
			seen.add(j);
			queue.push(j);
		}
	}
	return seen.size === heads.length;
};

describe('buildStations', () => {
	it('splits the front lawn into as many stations as the tap forces', () => {
		const flow = zoneFlows.get('z-front')!;
		// One head lighter than it used to be: the head that stood on the front
		// walk's edge has nowhere diggable on its own edge to slide to (T-010-04).
		expect(flow).toBeGreaterThan(67);
		expect(flow).toBeLessThan(69);
		// The rule, not the number: sum the flow, divide by capacity, round up.
		expect(forZone('z-front')).toHaveLength(Math.ceil(flow / CAPACITY_LPM));
		expect(forZone('z-front')).toHaveLength(3);
	});

	it('gives every zone ceil(zone flow / capacity) stations', () => {
		for (const [zoneId, flow] of zoneFlows) {
			expect(forZone(zoneId).length, zoneId).toBe(stationCount(flow, CAPACITY_LPM));
		}
	});

	it('puts each drip zone on a single station', () => {
		expect(forZone('z-bed')).toHaveLength(1);
		expect(forZone('z-trees')).toHaveLength(1);
	});

	it('keeps every station within capacity', () => {
		expect(stations.length).toBeGreaterThan(0);
		for (const s of stations) {
			expect(s.flowLpm, s.id).toBeLessThanOrEqual(CAPACITY_LPM + 1e-6);
		}
	});

	it('never merges zones onto one station', () => {
		const zoneIds = new Set(stations.map((s) => s.zoneId));
		expect(zoneIds).toEqual(new Set([...zoneFlows.keys()]));
		for (const s of stations) expect(s.id.startsWith(`${s.zoneId}-s`)).toBe(true);
	});

	it('numbers stations west-to-east within a zone', () => {
		for (const zoneId of zoneFlows.keys()) {
			const ids = forZone(zoneId).map((s) => s.id);
			expect(ids).toEqual(ids.map((_, i) => `${zoneId}-s${i + 1}`));
		}
	});

	it('partitions a sprinkler zone: every head once, on exactly one station', () => {
		for (const layout of plan.sprinklers) {
			const assigned = forZone(layout.zoneId).flatMap((s) => s.headIds ?? []);
			expect(new Set(assigned).size, layout.zoneId).toBe(assigned.length);
			expect(new Set(assigned)).toEqual(new Set(layout.heads.map((h) => h.id)));
		}
	});

	it('partitions a drip zone: every pipe cell once, on exactly one station', () => {
		for (const net of plan.dripNets) {
			const assigned = forZone(net.zoneId).flatMap((s) => (s.emitterCells ?? []).map(cellKey));
			expect(new Set(assigned).size, net.zoneId).toBe(assigned.length);
			expect(new Set(assigned)).toEqual(new Set(net.cells.map(cellKey)));
		}
	});

	it("adds up to the zone's flow", () => {
		for (const [zoneId, flow] of zoneFlows) {
			const sum = forZone(zoneId).reduce((acc, s) => acc + s.flowLpm, 0);
			expect(sum, zoneId).toBeCloseTo(flow, 6);
		}
	});

	it('is deterministic for a given seed', () => {
		const a = buildStations(plan.sprinklers, plan.dripNets, CAPACITY_LPM, 7);
		const b = buildStations(plan.sprinklers, plan.dripNets, CAPACITY_LPM, 7);
		expect(a).toEqual(b);
	});

	it('refuses a capacity that cannot run anything', () => {
		expect(() => buildStations(plan.sprinklers, plan.dripNets, 0)).toThrow(/positive/);
	});
});

describe('bands', () => {
	it('cuts each plot into strips that never interleave', () => {
		for (const layout of plan.sprinklers) {
			for (const plotId of new Set(layout.heads.map((h) => h.plotId))) {
				const spans = forZone(layout.zoneId)
					.map((s) => spanOn(s, plotId))
					.filter((s): s is { min: number; max: number } => s !== null)
					.sort((a, b) => a.min - b.min);
				for (let i = 1; i < spans.length; i++) {
					// Overlap of two stations' projections, at most one lattice step.
					const overlap = Math.min(spans[i - 1].max, spans[i].max) - spans[i].min;
					expect(overlap, `${layout.zoneId} on ${plotId}`).toBeLessThanOrEqual(layout.spacingM);
				}
			}
		}
	});

	it('keeps every band inside the tap and near its even share', () => {
		// "Balanced" reading: each band within 25% of the zone's even share. Pairwise
		// 25% is not always reachable — the back lawn's only contiguous split into
		// three bands under 30 Lpm is 26.7 / 23.3 / 29.7, because a band cannot take
		// half a lattice line. See review notes.
		for (const [zoneId, flow] of zoneFlows) {
			const bands = forZone(zoneId);
			const share = flow / bands.length;
			for (const s of bands) {
				expect(s.flowLpm, s.id).toBeLessThanOrEqual(CAPACITY_LPM + 1e-6);
				if (share > 0) expect(Math.abs(s.flowLpm - share) / share, s.id).toBeLessThanOrEqual(0.25);
			}
		}
	});

	it('leaves every station in one piece: heads linked at 1.5x the spacing', () => {
		for (const layout of plan.sprinklers) {
			for (const s of forZone(layout.zoneId)) {
				expect(isConnected(headsOf(s), 1.5 * layout.spacingM), s.id).toBe(true);
			}
		}
	});

	it('splits the front lawn into three clean bands, west to east', () => {
		const bands = forZone('z-front');
		expect(bands).toHaveLength(3);
		const spacingM = plan.sprinklers.find((l) => l.zoneId === 'z-front')!.spacingM;

		// The big west plot carries the first two cuts; each is a straight line
		// across the lawn, the two stations meeting within one lattice spacing.
		const west = bands
			.map((s) => spanOn(s, 'front-lawn-w'))
			.filter((s): s is { min: number; max: number } => s !== null)
			.sort((a, b) => a.min - b.min);
		expect(west).toHaveLength(3);
		for (let i = 1; i < west.length; i++) {
			expect(Math.abs(west[i].min - west[i - 1].max)).toBeLessThanOrEqual(spacingM);
			expect(west[i].min).toBeGreaterThanOrEqual(west[i - 1].max - 1e-9);
		}
		// The east plot is small enough to sit whole on the last band.
		expect(spanOn(bands[0], 'front-lawn-e')).toBeNull();
		expect(spanOn(bands[1], 'front-lawn-e')).toBeNull();
		expect(headsOf(bands[2]).filter((h) => h.plotId === 'front-lawn-e')).toHaveLength(9);
	});

	it('gives the same bands whatever the seed', () => {
		const a = buildStations(plan.sprinklers, plan.dripNets, CAPACITY_LPM, 1);
		const b = buildStations(plan.sprinklers, plan.dripNets, CAPACITY_LPM, 99);
		expect(a).toEqual(b);
	});
});
