/**
 * The crescent yard, walked the way a person would walk it: are the curves
 * really curves, do the three trunks actually touch the wall, and does a yard
 * cut nearly in two by a no-dig walk still plan end to end — heads on the
 * bean-shaped lawn, drip round the crescent bed and out to every well.
 */
import { describe, expect, it } from 'vitest';
import { CRESCENT_MARKS, crescentYard, crescentZones } from './crescent-yard';
import { dist, distToRing, pointInRing, polylineLength, ringArea } from '../geometry';
import { isDiggable, plotIsKeepOut } from '../keep-out';
import { buildPlan } from '../plan';
import { buildDripInput, validateNetwork } from '../wfc';
import { buildLateralInput, lateralStations } from '../laterals';
import { buildStations } from '../stations';
import { unroutablePlots } from '../reach';
import { materialize } from '../materialize';
import { auditDrip, auditSprinklers } from '../hydraulic-audit';
import type { GridSpec, Ring, Vec2 } from '../types';
import { inputBehind } from '../wandering';

const SEED = 3;

const yard = crescentYard();
const zones = crescentZones();
const plot = (id: string) => yard.plots.find((p) => p.id === id)!;

/** Do two open segments cross, other than at a shared endpoint? */
function crosses(a1: Vec2, a2: Vec2, b1: Vec2, b2: Vec2): boolean {
	const cross = (p: Vec2, q: Vec2, r: Vec2) =>
		(q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
	const d1 = cross(a1, a2, b1);
	const d2 = cross(a1, a2, b2);
	const d3 = cross(b1, b2, a1);
	const d4 = cross(b1, b2, a2);
	return d1 * d2 < 0 && d3 * d4 < 0;
}

/** Every edge pair of a ring, skipping the ones that share a vertex. */
function selfIntersects(ring: Ring): boolean {
	const n = ring.length;
	for (let i = 0; i < n; i++) {
		for (let j = i + 1; j < n; j++) {
			if (j === i || (j + 1) % n === i || (i + 1) % n === j) continue;
			if (crosses(ring[i], ring[(i + 1) % n], ring[j], ring[(j + 1) % n])) return true;
		}
	}
	return false;
}

/** Longest edge of a ring, meters. */
const longestEdge = (ring: Ring): number =>
	ring.reduce((m, _, i) => Math.max(m, dist(ring[i], ring[(i + 1) % ring.length])), 0);

/** How many of the ring's corners turn each way — a convex ring turns one way only. */
function turnCounts(ring: Ring): { left: number; right: number } {
	let left = 0,
		right = 0;
	for (let i = 0; i < ring.length; i++) {
		const a = ring[i];
		const b = ring[(i + 1) % ring.length];
		const c = ring[(i + 2) % ring.length];
		const cross = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]);
		if (cross > 1e-9) right++;
		else if (cross < -1e-9) left++;
	}
	return { left, right };
}

const cellPoint = (grid: GridSpec, c: number, r: number): Vec2 => [
	grid.origin[0] + (c + 0.5) * grid.cellM,
	grid.origin[1] + (r + 0.5) * grid.cellM
];

describe('the crescent yard', () => {
	it('is 30 x 22 m with every plot inside it', () => {
		expect(yard.size).toEqual([30, 22]);
		expect(yard.id).toBe('crescent-yard');
		expect(yard.name).toBe('The crescent yard');
		for (const p of yard.plots) {
			for (const [x, y] of p.ring) {
				expect(x, `${p.id} x`).toBeGreaterThanOrEqual(0);
				expect(x, `${p.id} x`).toBeLessThanOrEqual(30);
				expect(y, `${p.id} y`).toBeGreaterThanOrEqual(0);
				expect(y, `${p.id} y`).toBeLessThanOrEqual(22);
			}
		}
	});

	it('has real rings — area on the board, no edge crossing another', () => {
		for (const p of yard.plots) {
			expect(p.ring.length, `${p.id} vertices`).toBeGreaterThanOrEqual(3);
			expect(ringArea(p.ring), `${p.id} area`).toBeGreaterThan(0);
			expect(selfIntersects(p.ring), `${p.id} self-intersects`).toBe(false);
		}
	});

	it('samples every curve fine enough to read as a curve', () => {
		for (const p of yard.plots) {
			expect(longestEdge(p.ring), `${p.id} longest edge`).toBeLessThanOrEqual(0.4);
		}
		for (const [i, ring] of (yard.keepOuts ?? []).entries()) {
			expect(longestEdge(ring), `keep-out ${i} longest edge`).toBeLessThanOrEqual(0.4);
		}
	});

	it('puts the tap on the house east wall, on diggable ground', () => {
		expect(yard.poc).toEqual([22.4, 3]);
		expect(isDiggable(yard.poc, yard)).toBe(true);
		// Just inside the wall is the house.
		expect(isDiggable([21.5, 3], yard)).toBe(false);
	});

	it('lays an S-shaped walk from the front door to the street, and lets nothing dig it', () => {
		const walk = plot('front-walk');
		const line = CRESCENT_MARKS.walkCenterline;
		expect(walk.kind).toBe('paving');
		expect(walk.keepOut).toBe(true);
		expect(plotIsKeepOut(walk)).toBe(true);

		// It starts at the door and ends at the verge, and it is a long walk.
		expect(line[0]).toEqual(CRESCENT_MARKS.door);
		expect(line[line.length - 1][1]).toBeCloseTo(CRESCENT_MARKS.vergeY, 6);
		expect(polylineLength(line)).toBeGreaterThanOrEqual(14);

		// A ribbon of the width it was walked out at: area ~= length x width.
		expect(ringArea(walk.ring)).toBeGreaterThan(
			polylineLength(line) * CRESCENT_MARKS.walkWidthM * 0.9
		);
		expect(ringArea(walk.ring)).toBeLessThan(polylineLength(line) * CRESCENT_MARKS.walkWidthM);

		// An S, not a C: the centerline turns both ways.
		const turns = turnCounts([...line]);
		expect(Math.min(turns.left, turns.right)).toBeGreaterThan(5);

		// Standing on it, you are standing on flagstone.
		for (const at of [line[3], line[Math.floor(line.length / 2)], line[line.length - 4]]) {
			expect(isDiggable(at, yard), `${at}`).toBe(false);
		}
		// And the verge below it is open ground — the way round.
		expect(isDiggable([8.2, 21.3], yard)).toBe(true);
	});

	it('stands three trunks tangent to the house wall', () => {
		const wells = yard.plots.filter((p) => p.kind === 'tree-well');
		expect(wells).toHaveLength(3);
		for (const [i, well] of wells.entries()) {
			const center: Vec2 = [CRESCENT_MARKS.wellXs[i], CRESCENT_MARKS.wallY + CRESCENT_MARKS.wellR];
			// Tangent: the wall is exactly one radius from the trunk, so the gap
			// between bark and stucco is nothing at all.
			expect(center[1] - CRESCENT_MARKS.wellR).toBeCloseTo(CRESCENT_MARKS.wallY, 9);
			// The well touches the wall without crossing it.
			expect(well.ring.some(([, y]) => Math.abs(y - CRESCENT_MARKS.wallY) < 1e-9)).toBe(true);
			expect(well.ring.every(([, y]) => y >= CRESCENT_MARKS.wallY - 1e-9)).toBe(true);
			expect(isDiggable([center[0], CRESCENT_MARKS.wallY - 0.2], yard)).toBe(false);
		}
		// Room to walk between neighbouring trunks, but only that.
		for (let i = 1; i < wells.length; i++) {
			const gap =
				CRESCENT_MARKS.wellXs[i] - CRESCENT_MARKS.wellXs[i - 1] - 2 * CRESCENT_MARKS.wellR;
			expect(gap).toBeGreaterThan(0.5);
			expect(gap).toBeLessThan(2);
		}
	});

	it('keeps a metre and a half clear around the firepit, inside the lawn', () => {
		const pit = plot('firepit');
		expect(pit.kind).toBe('paving');
		expect(yard.keepOuts).toHaveLength(1);
		const lawn = plot('kidney-lawn').ring;
		expect(pointInRing(CRESCENT_MARKS.firepit, lawn)).toBe(true);
		// The whole build-around sits in the grass, not off the edge of it.
		for (const v of yard.keepOuts![0]) expect(pointInRing(v, lawn)).toBe(true);
		// Nothing is dug in the pit or in the ring round it; a step further out
		// is ordinary lawn again.
		for (const deg of [0, 60, 120, 180, 240, 300]) {
			const rad = (deg * Math.PI) / 180;
			const at = (r: number): Vec2 => [
				CRESCENT_MARKS.firepit[0] + r * Math.cos(rad),
				CRESCENT_MARKS.firepit[1] + r * Math.sin(rad)
			];
			expect(isDiggable(at(0.2), yard), `pit ${deg}`).toBe(false);
			expect(isDiggable(at(1.2), yard), `ring ${deg}`).toBe(false);
			expect(isDiggable(at(1.75), yard), `beyond ${deg}`).toBe(true);
		}
	});

	it('mows a bean, not an oval', () => {
		const lawn = plot('kidney-lawn');
		expect(lawn.kind).toBe('lawn');
		expect(ringArea(lawn.ring)).toBeGreaterThanOrEqual(60);
		// A convex ring turns one way at every corner. This one has a waist.
		const turns = turnCounts(lawn.ring);
		expect(Math.min(turns.left, turns.right)).toBeGreaterThan(10);
	});

	it('hugs the walk with the crescent bed, on its outer curve', () => {
		const bed = plot('crescent-bed');
		const walk = plot('front-walk');
		expect(bed.kind).toBe('bed');
		expect(ringArea(bed.ring)).toBeGreaterThan(10);
		const turns = turnCounts(bed.ring);
		expect(Math.min(turns.left, turns.right)).toBeGreaterThan(5);
		for (const v of bed.ring) {
			expect(pointInRing(v, walk.ring), `${v} on the walk`).toBe(false);
			expect(distToRing(v, walk.ring), `${v} from the walk`).toBeLessThan(2.3);
		}
		// The bed is on the far side of the bend from the walk's own centre of
		// curvature — the outside of the sweep, where a border really goes.
		expect(bed.ring.every(([x]) => x < 12.5)).toBe(true);
	});
});

describe('the crescent yard solves out of the box', () => {
	it('waters every plot that wants water', () => {
		const zoned = new Set(zones.flatMap((z) => z.plotIds));
		const wants = yard.plots.filter((p) => ['lawn', 'bed', 'tree-well'].includes(p.kind));
		expect(wants.map((p) => p.id).filter((id) => !zoned.has(id))).toEqual([]);
		expect(zoned.size).toBe(wants.length);
		expect(unroutablePlots(yard, wants)).toEqual([]);
	});

	it('plans end to end, every network green', { timeout: 120_000 }, () => {
		const plan = buildPlan(yard, zones, { seed: SEED });

		expect(plan.sprinklers.map((s) => s.zoneId)).toEqual(['z-kidney-lawn']);
		expect(plan.dripNets.map((d) => d.zoneId).sort()).toEqual(['z-crescent-bed', 'z-wall-trees']);
		expect(plan.sprinklers.every((s) => s.heads.length > 0)).toBe(true);

		// Drip re-validates from first principles against a freshly built input,
		// with the yard passed so keep-out is re-asked of every pipe cell.
		for (const net of plan.dripNets) {
			const zone = zones.find((z) => z.id === net.zoneId)!;
			const input = inputBehind(net, buildDripInput(zone, yard, { seed: SEED }), zone, yard);
			expect(validateNetwork(net, input, yard), net.zoneId).toEqual([]);
		}

		// Every sprinkler valve is routed, and its run validates the same way.
		const stations = lateralStations(
			buildStations(plan.sprinklers, plan.dripNets, yard.supplyLpm, SEED),
			plan.sprinklers
		);
		expect(plan.laterals.length).toBe(stations.length);
		for (const lateral of plan.laterals) {
			const station = stations.find((s) => s.id === lateral.stationId)!;
			const input = buildLateralInput(station, yard, { seed: SEED, manifold: plan.manifold });
			expect(lateral.net, lateral.stationId).not.toBeNull();
			expect(validateNetwork(lateral.net!, input, yard), lateral.stationId).toEqual([]);
		}

		// Not one meter of pipe on the walk, in the firepit, or in the ground
		// kept clear round it — and none squeezed between a trunk and the wall.
		const walkRing = plot('front-walk').ring;
		let cells = 0;
		for (const net of [
			...plan.dripNets,
			...plan.laterals.map((l) => l.net!),
			...plan.manifold.runs.flatMap((run) => (run.net ? [run.net] : []))
		]) {
			for (const cell of net.cells) {
				const at = cellPoint(net.grid, cell.col, cell.row);
				cells++;
				expect(isDiggable(at, yard), `${at}`).toBe(true);
				expect(pointInRing(at, walkRing), `${at} on the walk`).toBe(false);
				expect(dist(at, CRESCENT_MARKS.firepit), `${at} by the firepit`).toBeGreaterThan(
					CRESCENT_MARKS.firepitClearR
				);
				for (const x of CRESCENT_MARKS.wellXs) {
					const tangency: Vec2 = [x, CRESCENT_MARKS.wallY];
					expect(dist(at, tangency), `${at} in the tangency gap at x=${x}`).toBeGreaterThan(0.3);
				}
			}
		}
		expect(cells).toBeGreaterThan(0);

		// The drip reaches the bed and all three wells.
		const netFor = (zoneId: string) => plan.dripNets.find((n) => n.zoneId === zoneId)!;
		const emittersIn = (net: ReturnType<typeof netFor>, id: string) =>
			net.cells.filter(
				(c) => c.emitter && pointInRing(cellPoint(net.grid, c.col, c.row), plot(id).ring)
			).length;
		// The crescent is a PLANTED bed, so it ships as a wandering line: one
		// button dripper at each plant, not a lattice of outlets over the mulch.
		// "The drip reaches the bed" therefore reads as "every plant has one".
		expect(emittersIn(netFor('z-crescent-bed'), 'crescent-bed')).toBe(CRESCENT_MARKS.bedPlantCount);
		const trees = netFor('z-wall-trees');
		for (const id of ['well-olive', 'well-bay', 'well-fig']) {
			expect(emittersIn(trees, id), id).toBeGreaterThan(0);
		}

		// And the report has finite, positive numbers for every zone.
		expect(plan.report.zones.map((z) => z.zoneId).sort()).toEqual(zones.map((z) => z.id).sort());
		for (const zs of plan.report.zones) {
			expect(Number.isFinite(zs.avgMm), `${zs.zoneId} avgMm`).toBe(true);
			expect(zs.litersPerWeek, zs.zoneId).toBeGreaterThan(0);
		}
	});

	it('prices the pressure it runs on', { timeout: 120_000 }, () => {
		const plan = buildPlan(yard, zones, { seed: SEED });

		for (const net of plan.dripNets) {
			const zone = zones.find((z) => z.id === net.zoneId)!;
			const system = materialize(net, zone, yard);
			const audit = auditDrip(system, yard, system.kit.regulatorKPa);
			expect(audit.nodePressures.size, net.zoneId).toBeGreaterThan(0);
			expect(Number.isFinite(audit.worstPath.kPa), net.zoneId).toBe(true);
			expect(audit.worstPath.lengthM, net.zoneId).toBeGreaterThan(0);
			for (const v of audit.violations) expect(v.zoneId).toBe(net.zoneId);
		}

		for (const layout of plan.sprinklers) {
			const audit = auditSprinklers(layout, yard, 320);
			expect(audit.nodePressures.size, layout.zoneId).toBe(layout.heads.length);
			expect(Number.isFinite(audit.worstPath.kPa), layout.zoneId).toBe(true);
		}
	});

	it('gives the same yard the same plan, seed for seed', { timeout: 120_000 }, () => {
		const a = buildPlan(yard, zones, { seed: 11 });
		const b = buildPlan(yard, zones, { seed: 11 });
		expect(JSON.stringify(a.dripNets)).toEqual(JSON.stringify(b.dripNets));
		expect(JSON.stringify(a.sprinklers)).toEqual(JSON.stringify(b.sprinklers));
	});
});
