/**
 * The Madrona house, checked the way a person would walk it: are the shapes
 * real shapes, is the ground what the listing says, and does the whole thing
 * actually solve — sprinklers around the deck and the path, drip out to both
 * beds and every tree.
 */
import { describe, expect, it } from 'vitest';
import { madronaYard, madronaZones } from './madrona-yard';
import { ringArea, pointInRing } from '../geometry';
import { isDiggable, isLayable, plotIsKeepOut } from '../keep-out';
import { buildPlan, dripInputFor } from '../plan';
import { validateNetwork } from '../wfc';
import { buildLateralInput, lateralStations } from '../laterals';
import { buildStations } from '../stations';
import { elevationAt, slopeAt } from '../terrain';
import { unroutablePlots } from '../reach';
import { trenchAccount } from '../bom';
import { trenchSharingNote } from '../trenches';
import { MAINLINE_LABEL, WIRE_LABEL } from '../manifold';
import type { Ring, Vec2 } from '../types';

const SEED = 3;

const plot = (id: string) => madronaYard.plots.find((p) => p.id === id)!;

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

describe('the Madrona property', () => {
	it('is 36 x 24 m with every plot inside it', () => {
		expect(madronaYard.size).toEqual([36, 24]);
		expect(madronaYard.name).toBe('Madrona house');
		for (const p of madronaYard.plots) {
			for (const [x, y] of p.ring) {
				expect(x, `${p.id} x`).toBeGreaterThanOrEqual(0);
				expect(x, `${p.id} x`).toBeLessThanOrEqual(36);
				expect(y, `${p.id} y`).toBeGreaterThanOrEqual(0);
				expect(y, `${p.id} y`).toBeLessThanOrEqual(24);
			}
		}
	});

	it('has real rings — area on the board, no edge crossing another', () => {
		for (const p of madronaYard.plots) {
			expect(p.ring.length, `${p.id} vertices`).toBeGreaterThanOrEqual(3);
			expect(ringArea(p.ring), `${p.id} area`).toBeGreaterThan(0);
			expect(selfIntersects(p.ring), `${p.id} self-intersects`).toBe(false);
		}
	});

	it('holds the pieces the listing promises', () => {
		const kinds = (kind: string) => madronaYard.plots.filter((p) => p.kind === kind);
		expect(kinds('lawn').map((p) => p.id)).toEqual(['front-lawn', 'courtyard-lawn', 'back-lawn']);
		expect(kinds('bed').map((p) => p.id)).toEqual(['west-bed', 'side-bed']);
		expect(kinds('tree-well')).toHaveLength(5);
		expect(plot('west-bed').raisedCm).toBe(40);
		expect(plot('side-bed').raisedCm).toBeUndefined();
		// The house is the L; the studio stands apart from it in the back corner.
		expect(plot('house').ring).toHaveLength(6);
		expect(plot('studio').ring.every(([x, y]) => x > 26 && y > 16.5)).toBe(true);
	});

	it('flags the deck itself, not just its kind', () => {
		const deck = plot('deck');
		expect(deck.keepOut).toBe(true);
		expect(plotIsKeepOut(deck)).toBe(true);
		// Two house walls, hugged: the west wall (x = 8) and the south wall of
		// the front block (y = 11).
		expect(isDiggable([6.8, 7], madronaYard)).toBe(false);
		expect(isDiggable([14, 12.2], madronaYard)).toBe(false);
	});

	it('lays the flagstone path across the back, and lets nothing dig it', () => {
		const path = plot('flagstone-path');
		expect(path.kind).toBe('paving');
		// A ribbon, not a blob: long for its area.
		expect(ringArea(path.ring)).toBeGreaterThan(20);
		expect(ringArea(path.ring)).toBeLessThan(40);
		expect(isDiggable([7.3, 16.1], madronaYard)).toBe(false); // beside the courtyard
		expect(isDiggable([15, 19.6], madronaYard)).toBe(false); // out across the back
		expect(isDiggable([15, 22], madronaYard)).toBe(true); // south of it, in the back lawn
	});

	it('shuts the courtyard in on three sides', () => {
		const lawn = plot('courtyard-lawn');
		const middle: Vec2 = [14, 15];
		expect(pointInRing(middle, lawn.ring)).toBe(true);
		// North: the deck. East: the house's back wing. West: the path.
		expect(isDiggable([14, 12.5], madronaYard)).toBe(false);
		expect(isDiggable([22, 15], madronaYard)).toBe(false);
		expect(isDiggable([7.6, 15.9], madronaYard)).toBe(false);
		// South, under the wing: the one way in.
		expect(isDiggable([18, 17.6], madronaYard)).toBe(true);
	});

	it('stands two of the five trees in grass', () => {
		const inLawn = madronaYard.plots
			.filter((p) => p.kind === 'tree-well')
			.filter((tree) =>
				madronaYard.plots.some(
					(p) => p.kind === 'lawn' && tree.ring.every((v) => pointInRing(v, p.ring))
				)
			);
		expect(inLawn.map((p) => p.id)).toEqual(['tree-madrona', 'tree-plum']);
	});

	it('falls 1.8 m to the back fence, gently the whole way', () => {
		const terrain = madronaYard.terrain!;
		const top = elevationAt(terrain, [18, 0.25]);
		const bottom = elevationAt(terrain, [18, 23.75]);
		expect(top - bottom).toBeGreaterThan(1.7);
		expect(top - bottom).toBeLessThan(1.85);
		// Downhill is south, and no stretch of it is steeper than a mowable 7 deg.
		for (let y = 0.5; y < 24; y += 0.5) {
			const s = slopeAt(terrain, [18, y]);
			expect(s.deg, `slope at y=${y}`).toBeLessThan(7);
		}
	});

	it('puts the tap on the house side wall, on diggable ground', () => {
		expect(madronaYard.poc).toEqual([26.5, 8]);
		expect(isDiggable(madronaYard.poc, madronaYard)).toBe(true);
		// Just inside the wall is the house.
		expect(isDiggable([25.5, 8], madronaYard)).toBe(false);
	});
});

describe('the Madrona property solves out of the box', () => {
	it('waters every plot that wants water', () => {
		const zoned = new Set(madronaZones.flatMap((z) => z.plotIds));
		const wants = madronaYard.plots.filter((p) => ['lawn', 'bed', 'tree-well'].includes(p.kind));
		expect(wants.map((p) => p.id).filter((id) => !zoned.has(id))).toEqual([]);
		// Every zoned plot is a real plot, named once.
		expect(zoned.size).toBe(wants.length);
		expect(unroutablePlots(madronaYard, wants)).toEqual([]);
	});

	it('plans end to end, every network green', { timeout: 120_000 }, () => {
		const plan = buildPlan(madronaYard, madronaZones, { seed: SEED });

		expect(plan.sprinklers.map((s) => s.zoneId).sort()).toEqual([
			'z-back-lawn',
			'z-courtyard',
			'z-front-lawn'
		]);
		expect(plan.dripNets.map((d) => d.zoneId).sort()).toEqual([
			'z-side-bed',
			'z-trees',
			'z-west-bed'
		]);
		expect(plan.sprinklers.every((s) => s.heads.length > 0)).toBe(true);

		// Drip re-validates from first principles against a freshly built input,
		// with the yard passed so keep-out is re-asked of every pipe cell.
		for (const net of plan.dripNets) {
			const input = dripInputFor(plan, net, { seed: SEED })!;
			expect(validateNetwork(net, input, madronaYard), net.zoneId).toEqual([]);
		}

		// Every sprinkler valve is routed, and its run validates the same way.
		const stations = lateralStations(
			buildStations(plan.sprinklers, plan.dripNets, madronaYard.supplyLpm, SEED),
			plan.sprinklers
		);
		expect(plan.laterals.length).toBe(stations.length);
		for (const lateral of plan.laterals) {
			const station = stations.find((s) => s.id === lateral.stationId)!;
			const input = buildLateralInput(station, madronaYard, {
				seed: SEED,
				manifold: plan.manifold
			});
			expect(lateral.net, lateral.stationId).not.toBeNull();
			expect(validateNetwork(lateral.net!, input, madronaYard), lateral.stationId).toEqual([]);
		}

		// Not one meter of pipe on the deck or the flagstones.
		const cellPoint = (grid: { origin: Vec2; cellM: number }, c: number, r: number): Vec2 => [
			grid.origin[0] + (c + 0.5) * grid.cellM,
			grid.origin[1] + (r + 0.5) * grid.cellM
		];
		// A pressurized lateral is still dug, every meter of it.
		for (const lateral of plan.laterals) {
			for (const cell of lateral.net!.cells) {
				expect(isDiggable(cellPoint(lateral.net!.grid, cell.col, cell.row), madronaYard)).toBe(
					true
				);
			}
		}
		// Drip went low-pressure this session: its line may lie ACROSS unflagged
		// paving on grade, so it answers to `isLayable`. The deck is a structure
		// and the flagged flagstones are flagged, so neither gets a meter either
		// way (keep-out.ts).
		for (const net of plan.dripNets) {
			for (const cell of net.cells) {
				expect(isLayable(cellPoint(net.grid, cell.col, cell.row), madronaYard, true)).toBe(true);
			}
		}

		// The drip reaches both beds and all five wells.
		const netFor = (zoneId: string) => plan.dripNets.find((n) => n.zoneId === zoneId)!;
		const trees = netFor('z-trees');
		const emittersIn = (net: typeof trees, id: string) =>
			net.cells.filter(
				(c) => c.emitter && pointInRing(cellPoint(net.grid, c.col, c.row), plot(id).ring)
			).length;
		// The west bed names no plants, so it is uniform ground and keeps its
		// lattice of outlets. The side bed names every shrub in it, so it ships
		// as a wandering line and "the drip reaches the bed" reads as "every
		// plant has a dripper of its own".
		expect(emittersIn(netFor('z-west-bed'), 'west-bed')).toBeGreaterThan(50);
		expect(emittersIn(netFor('z-side-bed'), 'side-bed')).toBe(plot('side-bed').plants!.length);
		for (const id of ['tree-madrona', 'tree-plum', 'tree-fig', 'tree-olive', 'tree-pear']) {
			expect(emittersIn(trees, id), id).toBeGreaterThan(0);
		}

		// The courtyard is watered from pipe that got in under the wing.
		const courtyard = plot('courtyard-lawn');
		const inCourtyard = plan.laterals
			.flatMap((l) => l.net!.cells)
			.filter((c) =>
				pointInRing(cellPoint(plan.laterals[0].net!.grid, c.col, c.row), courtyard.ring)
			);
		expect(inCourtyard.length).toBeGreaterThan(0);

		// And the report has finite, positive numbers for every zone.
		expect(plan.report.zones.map((z) => z.zoneId).sort()).toEqual(
			madronaZones.map((z) => z.id).sort()
		);
		for (const zs of plan.report.zones) {
			expect(Number.isFinite(zs.avgMm), `${zs.zoneId} avgMm`).toBe(true);
			expect(zs.litersPerWeek, zs.zoneId).toBeGreaterThan(0);
		}
	});

	it('digs one set of trenches, and says who shares them', { timeout: 120_000 }, () => {
		const plan = buildPlan(madronaYard, madronaZones, { seed: SEED });
		// The whole yard is routed in sequence (T-011-03): the mainline, then the
		// valves thirstiest first, then the drip. Every run after the first is
		// offered the ground the earlier ones opened, and says so in its notes.
		const notes = [
			...plan.manifold.runs.flatMap((run) => run.net?.notes ?? []),
			...plan.laterals.flatMap((lateral) => lateral.net?.notes ?? []),
			...plan.dripNets.flatMap((net) => net.notes)
		];
		expect(notes.some((note) => note.includes('trench sharing on'))).toBe(true);

		// And the parts list quotes that ground once, naming the runs that share it.
		const ledger = trenchAccount(plan, plan.manifold);
		expect(ledger.totalM).toBeGreaterThan(0);
		expect(ledger.sharedM).toBeGreaterThan(0);
		// Less ground opened than there is pipe to lie in it, because the runs
		// share what they can.
		const laidM = [
			...plan.manifold.runs.map((run) => run.net),
			...plan.laterals.map((lateral) => lateral.net),
			...plan.dripNets
		].reduce(
			(m, net) => m + (net && net.grid.cellM === plan.manifold.grid.cellM ? net.tubingM : 0),
			0
		);
		expect(ledger.totalM).toBeLessThan(laidM);
		expect(trenchSharingNote(ledger)).toContain('shared by');
		// The wire is in the mainline's trench, not one of its own.
		expect(
			ledger.shares.some(
				(share) => share.owners.includes(MAINLINE_LABEL) && share.owners.includes(WIRE_LABEL)
			)
		).toBe(true);
	});

	it('gives the same yard the same plan, seed for seed', { timeout: 120_000 }, () => {
		const a = buildPlan(madronaYard, madronaZones, { seed: 11 });
		const b = buildPlan(madronaYard, madronaZones, { seed: 11 });
		expect(JSON.stringify(a.dripNets)).toEqual(JSON.stringify(b.dripNets));
		expect(JSON.stringify(a.sprinklers)).toEqual(JSON.stringify(b.sprinklers));
	});
});
