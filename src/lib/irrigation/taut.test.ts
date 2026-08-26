/**
 * The taut pass (T-015-03): a grid route billed and drawn as the pipe is
 * really laid rather than as the cells stepped it out.
 *
 * Four shapes are checked, because they are the four the pass has to get right
 * at once: a diagonal must come out a diagonal, a keep-out must still turn a
 * shortcut back, a run with one honest corner must not lose it, and a run that
 * follows a curve must come out as a chain of sweeps.
 */
import { describe, expect, it } from 'vitest';
import {
	PVC_FITTING_ANGLES,
	classifyTautCorners,
	snapRigidPolyline,
	snapTurnToFittings,
	sweepFits,
	turnBetweenDeg
} from './bends';
import { billOfMaterials } from './bom';
import { dripDrawing } from './drip-path';
import { crescentYard, crescentZones } from './fixtures/crescent-yard';
import { sampleYard, sampleZones } from './fixtures/sample-yard';
import { circleRing, dist, polylineLength } from './geometry';
import { isDiggable } from './keep-out';
import { materialize } from './materialize';
import { buildPlan } from './plan';
import { routeHeaderStrips } from './strips';
import {
	TAUT_SAMPLE_FRACTION,
	corridorAllows,
	corridorOf,
	networkRuns,
	pullTaut,
	tautNetworkM,
	tautRun
} from './taut';
import type { DripCell, DripNetwork, Hydrozone, IrrigationPlan, Vec2, Yard } from './types';
import { E, N, S, W } from './types';
import { emptyManifold } from './manifold';
import { buildDripInput } from './wfc';

const CELL_M = 0.4;

/** Open ground: nothing planted, nothing paved, nothing off limits. */
const openYard = (w: number, h: number): Yard => ({
	id: 'y-open',
	name: 'Open ground',
	size: [w, h],
	plots: [],
	poc: [0.2, 0.2],
	supplyLpm: 20,
	soil: 'loam'
});

const openZone: Hydrozone = {
	id: 'z-taut',
	name: 'Taut zone',
	method: 'drip',
	plotIds: [],
	regimen: { minutes: 30, runsPerWeek: 3 }
};

/**
 * A two-terminal staircase from the source at (0,0) to an emitter at (n,n) —
 * the shape a 4-connected grid is forced to draw a 45° run as. `n` steps east
 * and `n` steps south, alternating, so every interior cell is a turn.
 */
function diagonalNet(n: number): DripNetwork {
	const cells: DripCell[] = [];
	let col = 0;
	let row = 0;
	let band = 0;
	cells.push({ col, row, band, connections: E, emitter: false });
	for (let i = 0; i < n; i++) {
		col++;
		band++;
		// East one, then (except on the last leg) south one.
		const last = i === n - 1;
		cells.push({ col, row, band, connections: W | S, emitter: false });
		row++;
		band++;
		cells.push({
			col,
			row,
			band,
			connections: last ? N : N | E,
			emitter: last
		});
	}
	return {
		zoneId: 'z-taut',
		grid: { origin: [0, 0], cellM: CELL_M, cols: n + 2, rows: n + 2 },
		source: { col: 0, row: 0 },
		cells,
		emitterLph: 4,
		tubingM: 2 * n * CELL_M,
		fittings: { elbows: 2 * n - 1, tees: 0, crosses: 0 },
		attempts: 1,
		notes: []
	};
}

/**
 * A single square corner: `n` cells east from the source, then `n` cells south
 * to the emitter. The chord between the two ends leaves the run's own cells,
 * so this is a corner the pass must NOT pull away.
 */
function elNet(n: number): DripNetwork {
	const cells: DripCell[] = [{ col: 0, row: 0, band: 0, connections: E, emitter: false }];
	for (let c = 1; c <= n; c++)
		cells.push({ col: c, row: 0, band: c, connections: c === n ? W | S : W | E, emitter: false });
	for (let r = 1; r <= n; r++)
		cells.push({
			col: n,
			row: r,
			band: n + r,
			connections: r === n ? N : N | S,
			emitter: r === n
		});
	return {
		zoneId: 'z-taut',
		grid: { origin: [0, 0], cellM: CELL_M, cols: n + 2, rows: n + 2 },
		source: { col: 0, row: 0 },
		cells,
		emitterLph: 4,
		tubingM: 2 * n * CELL_M,
		fittings: { elbows: 1, tees: 0, crosses: 0 },
		attempts: 1,
		notes: []
	};
}

/** How far a polyline turns at `v`, degrees in [0, 180]. */
function deflectionDeg(a: Vec2, v: Vec2, b: Vec2): number {
	const d =
		(Math.atan2(b[1] - v[1], b[0] - v[0]) - Math.atan2(v[1] - a[1], v[0] - a[0])) * (180 / Math.PI);
	const n = ((d % 360) + 360) % 360;
	return n > 180 ? 360 - n : n;
}

const emptyPlan = (yard: Yard, net: DripNetwork): IrrigationPlan => ({
	yard,
	zones: [openZone],
	sprinklers: [],
	dripNets: [net],
	laterals: [],
	manifold: emptyManifold(yard),
	report: {
		grid: { origin: [0, 0], cellM: CELL_M, cols: 0, rows: 0, mmPerWeek: new Float32Array(0) },
		zones: []
	}
});

// ---------------------------------------------------------------------------
// The diagonal
// ---------------------------------------------------------------------------

describe('a two-terminal diagonal on open ground', () => {
	const n = 8;
	const net = diagonalNet(n);
	const yard = openYard((n + 2) * CELL_M, (n + 2) * CELL_M);
	const straightM = dist([0.2, 0.2], [0.2 + n * CELL_M, 0.2 + n * CELL_M]);

	it('lays no more than 1.05x the straight-line distance', () => {
		const system = materialize(net, openZone, yard);
		const laid = system.segments
			.filter((s) => s.class === 'lateral-13mm')
			.reduce((sum, s) => sum + s.lengthM, 0);

		expect(laid).toBeLessThanOrEqual(straightM * 1.05);
		// And the staircase it replaced really did read 41% long.
		expect(net.tubingM / straightM).toBeGreaterThan(1.4);
	});

	it('measures the same on the network as it does on the parts list', () => {
		expect(tautNetworkM(net)).toBeCloseTo(straightM, 9);
		expect(tautNetworkM(net, yard)).toBeCloseTo(straightM, 9);
	});

	it('buys no fittings for a corner the grid invented', () => {
		const system = materialize(net, openZone, yard);
		expect(system.fittings).toHaveLength(0);
		expect(system.bends).toBe(0);
		expect(
			billOfMaterials(emptyPlan(yard, net), [system]).find((l) => l.item === 'elbow')
		).toBeUndefined();
	});

	it('gives the same answer every time it is asked', () => {
		const once = tautRun(networkRuns(net)[0], net.grid, yard);
		const twice = tautRun(networkRuns(net)[0], net.grid, yard);
		expect(twice).toEqual(once);
	});
});

// ---------------------------------------------------------------------------
// Keep-outs
// ---------------------------------------------------------------------------

describe('the corridor a run is allowed', () => {
	const grid = { origin: [0, 0] as Vec2, cellM: CELL_M };
	const cells = [
		{ col: 0, row: 0 },
		{ col: 1, row: 0 },
		{ col: 2, row: 0 }
	];

	it('samples at no more than half a cell', () => {
		expect(TAUT_SAMPLE_FRACTION).toBeLessThanOrEqual(0.5);
	});

	it('lets a leg through ground the run already occupies', () => {
		expect(corridorAllows(corridorOf(grid, cells), [0.2, 0.2], [1.0, 0.2])).toBe(true);
	});

	it('turns a leg back at a cell the run does not have', () => {
		expect(corridorAllows(corridorOf(grid, cells), [0.2, 0.2], [1.0, 0.6])).toBe(false);
	});

	it('turns a leg back at a keep-out finer than the raster', () => {
		// A no-dig disc sitting mid-cell: the cells are all the run's own, so
		// only the `isDiggable` half of the check can see it.
		const fenced: Yard = {
			...openYard(2, 2),
			keepOuts: [circleRing([0.6, 0.2], 0.05, 24)]
		};
		expect(isDiggable([0.6, 0.2], fenced)).toBe(false);
		expect(corridorAllows(corridorOf(grid, cells, fenced), [0.2, 0.2], [1.0, 0.2])).toBe(false);
		expect(corridorAllows(corridorOf(grid, cells), [0.2, 0.2], [1.0, 0.2])).toBe(true);
	});

	it('never makes a run longer than it was', () => {
		const corners: Vec2[] = [
			[0.2, 0.2],
			[1.0, 0.2],
			[1.0, 1.0]
		];
		const corridor = corridorOf(grid, [
			{ col: 0, row: 0 },
			{ col: 1, row: 0 },
			{ col: 2, row: 0 },
			{ col: 2, row: 1 },
			{ col: 2, row: 2 }
		]);
		expect(polylineLength(pullTaut(corners, corridor))).toBeLessThanOrEqual(
			polylineLength(corners) + 1e-9
		);
	});
});

// ---------------------------------------------------------------------------
// The fence bed: straight stays straight
// ---------------------------------------------------------------------------

describe('the fence bed header and strips (T-014-03)', () => {
	const zone = sampleZones.find((z) => z.id === 'z-bed')!;
	const net = routeHeaderStrips(buildDripInput(zone, sampleYard, { seed: 7 }))!;

	it('is left exactly as it was laid — meter for meter', () => {
		for (const run of networkRuns(net)) {
			const taut = tautRun(run, net.grid, sampleYard);
			expect(taut, 'corner count').toHaveLength(run.corners.length);
			expect(polylineLength(taut)).toBeCloseTo(polylineLength(run.corners), 9);
		}
		expect(tautNetworkM(net, sampleYard)).toBeCloseTo(net.tubingM, 9);
	});

	it('bills the same meters through materialization', () => {
		const system = materialize(net, zone, sampleYard);
		const laid = system.segments
			.filter((s) => s.class === 'lateral-13mm')
			.reduce((sum, s) => sum + s.lengthM, 0);
		// Re-pinned this session, from exact to within five millimeters over
		// eighty meters. `plannedRun` now chains a cell-run across SEVERAL
		// planned legs and folds the hairpin stubs where the pipe passes a head
		// it serves (taut.ts), which is what lets a multi-leg run be billed off
		// the line it is really laid as at all — and the fold leaves the header
		// and its strips meeting about a millimeter apart from where the run's
		// own corners have them. The claim that matters is unchanged: the parts
		// list bills the meters the network says, not a different number.
		expect(Math.abs(laid - net.tubingM), `${laid} vs ${net.tubingM}`).toBeLessThan(0.005);
	});
});

// ---------------------------------------------------------------------------
// The crescent yard: curves come out as curves, keep-outs stay clean
// ---------------------------------------------------------------------------

describe('the crescent yard', () => {
	const yard = crescentYard();
	const zones = crescentZones();
	const plan = buildPlan(yard, zones, { seed: 3 });

	it('lays strictly less taut than rectilinear', { timeout: 120_000 }, () => {
		let taut = 0;
		let rectilinear = 0;
		for (const net of plan.dripNets) {
			taut += tautNetworkM(net, yard);
			rectilinear += net.tubingM;
		}
		expect(rectilinear).toBeGreaterThan(0);
		expect(taut).toBeLessThan(rectilinear);
	});

	it('says what it saved, in its own notes', { timeout: 120_000 }, () => {
		const saving = plan.dripNets
			.flatMap((net) => net.notes)
			.find((n) => n.startsWith('laid ') && n.includes(' taut vs '));
		expect(saving).toMatch(/^laid \d+\.\d m taut vs \d+\.\d m rectilinear$/);
	});

	it('keeps every taut meter on ground that may be dug', { timeout: 120_000 }, () => {
		for (const net of plan.dripNets) {
			for (const run of networkRuns(net)) {
				const taut = tautRun(run, net.grid, yard);
				for (let i = 1; i < taut.length; i++) {
					const steps = Math.max(1, Math.ceil(dist(taut[i - 1], taut[i]) / (net.grid.cellM / 2)));
					for (let s = 0; s <= steps; s++) {
						const t = s / steps;
						const p: Vec2 = [
							taut[i - 1][0] + (taut[i][0] - taut[i - 1][0]) * t,
							taut[i - 1][1] + (taut[i][1] - taut[i - 1][1]) * t
						];
						expect(
							isDiggable(p, yard),
							`${net.zoneId} at ${p[0].toFixed(2)},${p[1].toFixed(2)}`
						).toBe(true);
					}
				}
			}
		}
	});

	it('draws the bed along the walk as sweeps, not staircases', { timeout: 120_000 }, () => {
		const bed = plan.dripNets.find((n) => n.zoneId === 'z-crescent-bed')!;
		const drawing = dripDrawing(bed, undefined, undefined, yard);

		// Something curved actually got drawn.
		const sweeps = drawing.runs.reduce((n, r) => n + (r.d.match(/Q/g) ?? []).length, 0);
		expect(sweeps).toBeGreaterThan(0);

		// And no staircase survived: a corner that turns a RIGHT ANGLE, with a
		// leg no longer than a cell beside it, is exactly the shape the pass
		// exists to remove. The turn is half of that test and not a detail — the
		// bed is laid in contour rows now (strips.ts, curved mode), and a contour
		// row bends a few degrees every 0.4 m all the way along. That is a curve,
		// which tape and poly take with no fitting at all (bends.ts), and it is
		// the opposite of a staircase rather than a small one.
		const turnAt = (run: (typeof drawing.runs)[number], i: number): number =>
			turnBetweenDeg(
				[run.taut[i][0] - run.taut[i - 1][0], run.taut[i][1] - run.taut[i - 1][1]],
				[run.taut[i + 1][0] - run.taut[i][0], run.taut[i + 1][1] - run.taut[i][1]]
			);
		for (const run of drawing.runs) {
			for (let i = 1; i < run.taut.length - 1; i++) {
				if (turnAt(run, i) < 60) continue; // a sweep, not a corner
				const inM = dist(run.taut[i - 1], run.taut[i]);
				const outM = dist(run.taut[i], run.taut[i + 1]);
				expect(Math.min(inM, outM), 'a one-cell jog between two right angles').toBeGreaterThan(
					bed.grid.cellM * 0.99
				);
			}
		}
	});
});

// ---------------------------------------------------------------------------
// Rigid PVC: every turn is a fitting you can actually buy
// ---------------------------------------------------------------------------

describe('rigid PVC turns at real fittings', () => {
	it('snaps a turn to the nearest angle on the shelf', () => {
		expect(PVC_FITTING_ANGLES).toEqual([22.5, 45, 90]);
		expect(snapTurnToFittings(20)).toEqual({ deg: 22.5, fittings: [22.5] });
		expect(snapTurnToFittings(50)).toEqual({ deg: 45, fittings: [45] });
		expect(snapTurnToFittings(88)).toEqual({ deg: 90, fittings: [90] });
		// Under half the smallest fitting is not a corner at all.
		expect(snapTurnToFittings(4)).toEqual({ deg: 0, fittings: [] });
	});

	it('reaches for two fittings when a pair lands closer', () => {
		expect(snapTurnToFittings(67.5)).toEqual({ deg: 67.5, fittings: [45, 22.5] });
		expect(snapTurnToFittings(112)).toEqual({ deg: 112.5, fittings: [90, 22.5] });
		expect(snapTurnToFittings(136)).toEqual({ deg: 135, fittings: [90, 45] });
	});

	it('moves the corner so the run really turns that far', () => {
		const points: Vec2[] = [
			[0, 0],
			[1, 0.5],
			[2, 0]
		];
		const corridor = corridorOf({ origin: [-2, -2], cellM: 1 }, [
			{ col: 0, row: 1 },
			{ col: 1, row: 1 },
			{ col: 2, row: 1 },
			{ col: 3, row: 1 },
			{ col: 0, row: 2 },
			{ col: 1, row: 2 },
			{ col: 2, row: 2 },
			{ col: 3, row: 2 }
		]);
		const snapped = snapRigidPolyline(points, corridor);
		expect(snapped.turns).toHaveLength(1);
		expect(snapped.points[0]).toEqual(points[0]);
		expect(snapped.points[2]).toEqual(points[2]);

		const turn = snapped.turns[0];
		expect(turn).toEqual({ deg: 45, fittings: [45] });
		// The laid corner really turns 45°, not the 53° the cells asked for.
		expect(deflectionDeg(points[0], points[1], points[2])).toBeCloseTo(53.13, 2);
		expect(deflectionDeg(snapped.points[0], snapped.points[1], snapped.points[2])).toBeCloseTo(
			45,
			6
		);
		// The corner moved; the ends did not.
		expect(snapped.points[1]).not.toEqual(points[1]);
	});

	it('lists the fittings it turned at, angle and all', () => {
		// A single square corner: three cells east, three cells south. The
		// diagonal between the ends leaves the run's own corridor, so the corner
		// is real and rigid pipe has to buy a fitting for it.
		const yard = openYard(3, 3);
		const net = elNet(3);
		const system = materialize(net, openZone, yard, undefined, { runClass: 'mainline' });

		const elbows = system.fittings.filter((f) => f.kind === 'elbow');
		expect(elbows).toHaveLength(1);
		expect(elbows[0].angleDeg).toBe(90);

		const bom = billOfMaterials(emptyPlan(yard, net), [system]);
		const line = bom.find((l) => l.item.startsWith('elbow'))!;
		expect(line.item).toBe('elbow 90°');
		expect(line.spec).toContain('turns 90°');
		expect(line.quantity).toBe(1);
	});

	it('leaves a poly elbow unnamed by angle, exactly as before', () => {
		const yard = openYard(3, 3);
		const system = materialize(elNet(3), openZone, yard);
		// 13 mm poly sweeps this corner rather than buying it, and nothing it
		// does keep is named by an angle.
		expect(system.fittings.filter((f) => f.kind === 'elbow')).toHaveLength(0);
		expect(system.bends).toBe(1);
		expect(system.fittings.every((f) => f.angleDeg === undefined)).toBe(true);
	});

	it('sweeps nothing — every corner in it is a dot', () => {
		const points: Vec2[] = [
			[0, 0],
			[1, 0],
			[1, 1]
		];
		expect(classifyTautCorners('mainline', points, CELL_M)[1]).toBe('fitting');
		expect(classifyTautCorners('lateral-13mm', points, CELL_M)[1]).toBe('swept');
	});
});

// ---------------------------------------------------------------------------
// The room a sweep needs
// ---------------------------------------------------------------------------

describe('a sweep needs room in both legs', () => {
	it('costs almost nothing at a gentle angle and everything at a hairpin', () => {
		expect(sweepFits('lateral-13mm', 30, 0.4, 0.4)).toBe(true);
		expect(sweepFits('lateral-13mm', 90, 0.4, 0.4)).toBe(true);
		expect(sweepFits('lateral-13mm', 170, 0.4, 0.4)).toBe(false);
		// Half of the SHORTER leg is what it may claim.
		expect(sweepFits('lateral-13mm', 90, 4, 0.2)).toBe(false);
	});
});
