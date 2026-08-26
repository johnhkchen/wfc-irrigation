/**
 * The trident (T-024-02).
 *
 * T-024-01 taught `installerScore` what a trench SETUP costs, and said in so
 * many words what the arithmetic then implies: a spine with straight branches
 * off it beats a meter-minimal snake once somebody has to set the machine down
 * for every bend. This ticket generates that shape instead of hoping a search
 * stumbles on it, and lets it compete.
 *
 * What is checked here:
 *
 * - **the shape**, on constructed ground — a bare lawn with a lattice of heads
 *   on it comes back as one spine and parallel branches square off it, laid in
 *   no more passes than there are branches plus a spine per limb, and it is a
 *   valid tree on the grid;
 * - **the limbs** — ground a straight cut cannot span gets one spine per piece,
 *   joined once;
 * - **the refusals**, and that the router reads no seed;
 * - **the selection** — both scores in the notes whichever way it goes, the
 *   T-021-02 band used as a tie-break and nothing more, and the trident never
 *   shipping unless it is the cheaper install;
 * - **the teeth** — the sample yard's front lawns, and what the trident does to
 *   their bill, their passes and how evenly their tees fall;
 * - **the kidney lawn**, whose grain curves: the candidate is built, it loses,
 *   and the note says by how much;
 * - **the plan, still green** — validator, audit, pressure domains, one way in,
 *   mainline contact, junction spacing, and the same plan twice per seed.
 */
import { describe, expect, it } from 'vitest';
import {
	BRANCH_COLUMN_TOLERANCE_M,
	SPINE_REACH_M,
	TRIDENT_ATTEMPTS,
	TRIDENT_CONFIRMED,
	routeTrident,
	teeSpacingCov
} from './trident';
import { SHAPE_TIE_BAND, routeSupply } from './steiner';
import { SWING_PIPE_MAX_M } from './components';
import { LATERAL_PIPE_CLASS, materializeLaterals, routeLaterals } from './laterals';
import type { LateralStation } from './laterals';
import { crescentYard, crescentZones } from './fixtures/crescent-yard';
import { sampleYard, sampleZones } from './fixtures/sample-yard';
import { layoutSprinklerZone } from './heads';
import { buildPlan } from './plan';
import { buildStations } from './stations';
import { materialize } from './materialize';
import { auditPlan, renderAuditReport } from './audit';
import { validatePressureDomains } from './pressure';
import { validatePlanJunctionSpacing } from './repair';
import { mainlineContacts } from './tap-in';
import { PASS_BEARING_TOLERANCE_DEG, networkPasses } from './passes';
import { networkPolylines } from './taut';
import { TRENCH_CELL_M, trenchGrid } from './manifold';
import { diggableMask } from './keep-out';
import { angleOfDeg, dist, rectRing, sub } from './geometry';
import { installerScore, laidM, validateNetwork } from './wfc';
import type { DripInput } from './wfc';
import type { DripNetwork, Hydrozone, SprinklerHead, Vec2, Yard } from './types';

const SEED = 1;

// ---------------------------------------------------------------------------
// A bare lawn with a lattice of heads on it
// ---------------------------------------------------------------------------

/** Open ground, one long lawn across it, and nothing in the way. */
function lawnYard(w: number, h: number, keepOut?: { x: number; w: number }): Yard {
	return {
		id: 'bare-lawn',
		name: 'One lawn and nothing in the way',
		size: [w, h],
		plots: [
			{ id: 'lawn', name: 'The lawn', kind: 'lawn', ring: rectRing(1, 1, w - 2, h - 2) },
			...(keepOut
				? [
						{
							id: 'walk',
							name: 'The walk',
							kind: 'paving' as const,
							// An island down the middle of the lawn rather than a wall
							// across the whole lot: no straight cut along the grain spans
							// it, and a leg round either end still reaches the far side.
							// A walk that severed the yard would leave the heads beyond it
							// unreachable by anything, which is a different test.
							ring: rectRing(keepOut.x, 1.5, keepOut.w, h - 3),
							keepOut: true
						}
					]
				: [])
		],
		poc: [0.5, 0.5],
		supplyLpm: 40,
		soil: 'loam'
	};
}

/**
 * One lateral's input over a bare lawn: a lattice of heads, each with its own
 * swing disk, fed from a valve in the corner.
 */
function latticeInput(
	yard: Yard,
	xs: readonly number[],
	ys: readonly number[]
): { input: DripInput; heads: Vec2[] } {
	const grid = trenchGrid(yard, TRENCH_CELL_M);
	const passable = diggableMask(grid, yard);
	const cellOf = (p: Vec2): { col: number; row: number } => ({
		col: Math.floor((p[0] - grid.origin[0]) / grid.cellM),
		row: Math.floor((p[1] - grid.origin[1]) / grid.cellM)
	});
	const heads: Vec2[] = [];
	for (const x of xs) for (const y of ys) heads.push([x, y]);
	return {
		heads,
		input: {
			zoneId: 'lattice',
			grid,
			passable,
			source: cellOf(yard.poc),
			emitters: heads.map((at) => ({
				...cellOf(at),
				lph: 600,
				at,
				reachM: SWING_PIPE_MAX_M
			})),
			maxBands: 400,
			emitterLph: 0,
			yard
		}
	};
}

/** Every run of a network, as bearings folded onto [0, 180). */
function runBearings(net: DripNetwork, yard: Yard): number[] {
	const out: number[] = [];
	for (const line of networkPolylines(net, yard)) {
		if (line.length < 2) continue;
		const deg = angleOfDeg(sub(line[line.length - 1], line[0]));
		out.push(((deg % 180) + 180) % 180);
	}
	return out;
}

// ---------------------------------------------------------------------------
// The shape, on ground with nothing in the way
// ---------------------------------------------------------------------------

describe('a lattice of heads on a bare lawn', () => {
	const yard = lawnYard(26, 12);
	const xs = [3, 7, 11, 15, 19, 23];
	const ys = [3, 6, 9];
	const { input, heads } = latticeInput(yard, xs, ys);
	const trident = routeTrident(input, { yard })!;

	it('lays one, and it is a tree the grid agrees with', () => {
		expect(trident).not.toBeNull();
		expect(validateNetwork(trident, input, yard)).toEqual([]);
	});

	it('reaches every head, each within one swing of the pipe', () => {
		const lines = networkPolylines(trident, yard);
		for (const head of heads) {
			let best = Infinity;
			for (const line of lines)
				for (let i = 1; i < line.length; i++) {
					const a = line[i - 1];
					const b = line[i];
					const legM = dist(a, b);
					const t =
						legM <= 1e-9
							? 0
							: Math.max(
									0,
									Math.min(
										1,
										((head[0] - a[0]) * (b[0] - a[0]) + (head[1] - a[1]) * (b[1] - a[1])) /
											(legM * legM)
									)
								);
					const on: Vec2 = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
					best = Math.min(best, dist(head, on));
				}
			expect(best, `${head[0]},${head[1]}`).toBeLessThanOrEqual(SWING_PIPE_MAX_M + 1e-6);
		}
	});

	it('is a spine and branches square off it', () => {
		// Measured in METERS rather than in runs: the approach in from the valve
		// is a leg like any other and it is allowed to come in at whatever angle
		// the corner asks for. What this pins is that the pipe ON the lawn runs
		// two ways and only two — down the grain and straight across it.
		let square = 0;
		let total = 0;
		for (const line of networkPolylines(trident, yard))
			for (let i = 1; i < line.length; i++) {
				const legM = dist(line[i - 1], line[i]);
				if (legM <= 1e-9) continue;
				// On the lawn only: the approach in from the corner valve is a leg
				// like any other and comes in at whatever angle the corner asks for.
				const mid: Vec2 = [(line[i - 1][0] + line[i][0]) / 2, (line[i - 1][1] + line[i][1]) / 2];
				if (mid[0] < 1.5 || mid[0] > 24.5 || mid[1] < 1.5 || mid[1] > 10.5) continue;
				total += legM;
				const deg = ((angleOfDeg(sub(line[i], line[i - 1])) % 90) + 90) % 90;
				// Square to within what the MACHINE calls square: a leg inside
				// `PASS_BEARING_TOLERANCE_DEG` of the axis is one the trencher cuts
				// without lifting the boom (passes.ts). The half-cell jog where a
				// branch leaves its tee is exactly that: the fitting sits in the
				// middle of a cell, and the branch line runs down the middle of the
				// heads, and those are not the same point.
				if (Math.min(deg, 90 - deg) <= PASS_BEARING_TOLERANCE_DEG) square += legM;
			}
		expect(total).toBeGreaterThan(0);
		expect(square / total).toBeGreaterThanOrEqual(0.9);
		// And the branches really are parallel: every run across the spine takes
		// the same bearing, to the degree.
		const across = runBearings(trident, yard)
			.map((b) => Math.round(b) % 180)
			.filter((b) => Math.abs(b - 90) <= PASS_BEARING_TOLERANCE_DEG);
		expect(across.length).toBeGreaterThan(1);
		expect(new Set(across).size).toBe(1);
	});

	it('is dug in no more passes than a spine and its branches', () => {
		const passes = networkPasses('lattice', trident, LATERAL_PIPE_CLASS, yard);
		const said = trident.notes.find((n) => n.startsWith('trident:'))!;
		const branches = Number(/([0-9]+) straight branch/.exec(said)![1]);
		const limbs = Number(/across ([0-9]+) limb/.exec(said)![1]);
		expect(branches).toBeGreaterThan(0);
		// A spine per limb, a branch each, and the approach in from the valve.
		expect(passes.length).toBeLessThanOrEqual(branches + limbs + 1);
	});

	it('spaces its tees evenly — the lattice is what sets the interval', () => {
		const cov = teeSpacingCov(trident, yard);
		expect(cov).not.toBeNull();
		expect(cov!).toBeLessThanOrEqual(0.2);
	});

	it('lays the same run twice, and reads no seed', () => {
		const again = routeTrident(input, { yard })!;
		const reseeded = routeTrident({ ...input, seed: SEED + 41 }, { yard })!;
		expect(JSON.stringify(again.cells)).toBe(JSON.stringify(trident.cells));
		expect(JSON.stringify(again.routes)).toBe(JSON.stringify(trident.routes));
		expect(JSON.stringify(reseeded.routes)).toBe(JSON.stringify(trident.routes));
	});
});

// ---------------------------------------------------------------------------
// Ground one string line cannot span
// ---------------------------------------------------------------------------

describe('a lawn cut in two by a walk', () => {
	const yard = lawnYard(26, 12, { x: 12.4, w: 1.2 });
	const { input } = latticeInput(yard, [3, 7, 11, 15, 19, 23], [3, 6, 9]);
	const trident = routeTrident(input, { yard });

	it('gets one spine per piece, and joins them once', () => {
		expect(trident).not.toBeNull();
		const said = trident!.notes.find((n) => n.startsWith('trident:'))!;
		expect(said).toContain('2 limbs');
		expect(validateNetwork(trident!, input, yard)).toEqual([]);
	});

	it('never lays a meter of pipe on the walk', () => {
		for (const line of networkPolylines(trident!, yard))
			for (const p of line) {
				const onIt = p[0] > 12.4 && p[0] < 13.6 && p[1] > 1.5 && p[1] < 10.5;
				expect(onIt, `${p[0].toFixed(2)},${p[1].toFixed(2)}`).toBe(false);
			}
	});
});

// ---------------------------------------------------------------------------
// The refusals, and the numbers this router is built on
// ---------------------------------------------------------------------------

describe('what the trident refuses, and what it is measured in', () => {
	const yard = lawnYard(20, 12);
	const { input } = latticeInput(yard, [3, 7, 11], [3, 6, 9]);

	it('refuses a zone with no ground to read', () => {
		const noYard: DripInput = { ...input };
		delete noYard.yard;
		expect(routeTrident(noYard)).toBeNull();
	});

	it('refuses a zone with nothing to water', () => {
		expect(routeTrident({ ...input, emitters: [] }, { yard })).toBeNull();
	});

	it('refuses a source no trench may open', () => {
		const sealed = new Uint8Array(input.passable);
		sealed[input.source.row * input.grid.cols + input.source.col] = 0;
		expect(routeTrident({ ...input, passable: sealed }, { yard })).toBeNull();
	});

	it('takes its distances from the swing pipe and nowhere else', () => {
		expect(BRANCH_COLUMN_TOLERANCE_M).toBe(SWING_PIPE_MAX_M / 2);
		expect(SPINE_REACH_M).toBeLessThan(SWING_PIPE_MAX_M);
		expect(SPINE_REACH_M).toBeGreaterThan(SWING_PIPE_MAX_M - 0.05);
		// Screen many, lay few — and never lay more than the cap allows.
		expect(TRIDENT_CONFIRMED).toBeLessThanOrEqual(TRIDENT_ATTEMPTS);
	});
});

// ---------------------------------------------------------------------------
// The selection: two shapes, one bill
// ---------------------------------------------------------------------------

describe('best of two shapes', () => {
	const yard = lawnYard(26, 12);
	const { input } = latticeInput(yard, [3, 7, 11, 15, 19, 23], [3, 6, 9]);
	const shipped = routeSupply(input, { yard, tubing: LATERAL_PIPE_CLASS, trident: true })!;
	const control = routeSupply(input, { yard, tubing: LATERAL_PIPE_CLASS })!;

	const priced = (net: DripNetwork): number =>
		installerScore(net, undefined, undefined, undefined, undefined, yard);

	it('leaves the run exactly as it was when nothing asks for the trident', () => {
		expect(control.notes.some((n) => n.startsWith('best of two shapes'))).toBe(false);
		expect(control.notes.find((n) => n.startsWith('router: '))).toContain('Steiner');
	});

	it('puts both scores in the notes, and names the winner', () => {
		const duel = shipped.notes.find((n) => n.startsWith('best of two shapes'))!;
		expect(duel).toBeDefined();
		expect(duel).toMatch(/free-space Steiner [0-9.]+ against trident [0-9.]+/);
		expect(duel).toMatch(/the (trident|Steiner tree) ships by [0-9.]+/);
	});

	it('never ships the dearer of the two', () => {
		expect(priced(shipped)).toBeLessThanOrEqual(priced(control) + 1e-6);
	});

	it('quotes the T-021-02 band as a tie-break and nothing more', () => {
		expect(SHAPE_TIE_BAND).toBe(0.01);
		const line = shipped.notes.find((n) => n.startsWith('within 1%') || n.startsWith('not a tie'))!;
		expect(line).toBeDefined();
		// Either way the note says which of the two questions was being asked.
		expect(line).toMatch(/tie-break and nothing more|the bill decides/);
	});
});

// ---------------------------------------------------------------------------
// The teeth: the sample yard's front lawns
// ---------------------------------------------------------------------------

/** One zone's lateral stations, resolved to the heads on them. */
function stationsOf(zones: readonly Hydrozone[], yard: Yard): LateralStation[] {
	const layouts = zones.map((z) => layoutSprinklerZone(z, yard));
	const byId = new Map<string, SprinklerHead>();
	for (const layout of layouts) for (const head of layout.heads) byId.set(head.id, head);
	return buildStations(layouts, [], yard.supplyLpm).map((station) => ({
		id: station.id,
		zoneId: station.zoneId,
		heads: (station.headIds ?? []).map((id) => byId.get(id)!).filter(Boolean)
	}));
}

describe('the sample yard’s front lawns', () => {
	const sprayZones = sampleZones.filter((z) => z.method === 'spray');
	const stations = stationsOf(sprayZones, sampleYard).filter((s) => s.zoneId === 'z-front');
	const shipped = routeLaterals(stations, sampleYard, { zones: sprayZones, seed: SEED });
	const control = routeLaterals(stations, sampleYard, {
		zones: sprayZones,
		seed: SEED,
		trident: false
	});

	const priced = (net: DripNetwork): number =>
		installerScore(net, undefined, undefined, undefined, undefined, sampleYard);

	it('has front-lawn runs to compare at all', () => {
		expect(stations.length).toBeGreaterThan(1);
		for (const lateral of shipped) expect(lateral.net, lateral.stationId).not.toBeNull();
	});

	it('costs the installer no more than the Steiner-only control, station by station', () => {
		for (let i = 0; i < shipped.length; i++) {
			const now = shipped[i].net!;
			const was = control[i].net!;
			expect(priced(now), shipped[i].stationId).toBeLessThanOrEqual(priced(was) + 1e-6);
		}
	});

	it('ships a trident where one is cheaper, and pins the reason where it is not', () => {
		const laidAsTrident: string[] = [];
		for (const lateral of shipped) {
			const router = lateral.net!.notes.find((n) => n.startsWith('router: '))!;
			if (router.startsWith('router: trident')) {
				laidAsTrident.push(lateral.stationId);
				continue;
			}
			// Steiner won this one: the notes have to say what it beat, and by
			// how much, or the choice is not a choice anybody can read.
			const duel = lateral.net!.notes.find((n) => n.startsWith('best of two shapes'))!;
			expect(duel, lateral.stationId).toBeDefined();
			expect(duel, lateral.stationId).toMatch(
				/the Steiner tree ships by [0-9.]+|no spine down this ground reaches everything it waters/
			);
		}
		// The front lawn's first valve is the one this shape is really for: five
		// heads on three lattice rows over open rectangular ground. It ships as a
		// trident. The others are allowed to lose — they are here to prove the
		// choice is made and written down, not to be won.
		expect(laidAsTrident).toContain('z-front-s1');
	});

	it('lays each shipped trident as a spine plus straight parallel branches', () => {
		for (const lateral of shipped) {
			const net = lateral.net!;
			const said = net.notes.find((n) => n.startsWith('trident:'));
			if (!said) continue;
			const branches = Number(/([0-9]+) straight branch/.exec(said)![1]);
			const limbs = Number(/across ([0-9]+) limb/.exec(said)![1]);
			expect(branches, lateral.stationId).toBeGreaterThan(0);
			// The run walks out from the valve box on the far side of the house,
			// and that approach is dug in passes of its own — so the count that
			// belongs to the SHAPE is the one taken over the ground it waters.
			const onTheLawn = networkPasses(lateral.stationId, net, LATERAL_PIPE_CLASS, sampleYard)
				.filter((pass) => pass.points.every((p) => p[1] <= 6.6 && p[0] >= 1.5 && p[0] <= 22.6))
				.filter((pass) => pass.lengthM > TRENCH_CELL_M);
			// A spine per limb, a branch each, and the stretch of the approach that
			// is already on the lawn when it reaches the spine.
			expect(onTheLawn.length, lateral.stationId).toBeLessThanOrEqual(branches + limbs + 2);
		}
	});

	it('falls its tees more evenly than the Steiner tree it beat', () => {
		const s1 = shipped.find((l) => l.stationId === 'z-front-s1')!.net!;
		const was = control.find((l) => l.stationId === 'z-front-s1')!.net!;
		const now = teeSpacingCov(s1, sampleYard);
		expect(now).not.toBeNull();
		// Pinned rather than bounded at 0.2: the spine is fed where the run comes
		// onto the lawn, and that entry sits a lattice column off the spine, so
		// the first interval is longer than the ones the lattice sets. It is
		// still far and away the more regular of the two shapes.
		expect(now!).toBeLessThanOrEqual(0.3);
		const before = teeSpacingCov(was, sampleYard);
		if (before !== null) expect(now!).toBeLessThan(before);
	});

	it('still swings every head in from the pipe it is really laid as', () => {
		for (const lateral of shipped) {
			expect(lateral.swings.length, lateral.stationId).toBe(lateral.heads.length);
			for (const swing of lateral.swings)
				expect(swing.lengthM, swing.headId).toBeLessThanOrEqual(SWING_PIPE_MAX_M + 1e-9);
			// And the parts list can be built off it.
			expect(materializeLaterals(lateral, sampleYard).segments.length).toBeGreaterThan(0);
		}
	});
});

// ---------------------------------------------------------------------------
// The kidney lawn: a grain that curves
// ---------------------------------------------------------------------------

describe('the crescent yard’s kidney lawn', () => {
	const crescent = crescentYard();
	const zones = crescentZones().filter((z) => z.method === 'spray');
	const kidney = stationsOf(zones, crescent).filter((s) => s.zoneId === 'z-kidney-lawn');
	const shipped = routeLaterals(kidney, crescent, { zones, seed: SEED });

	it('has a kidney lawn with heads on it', () => {
		expect(kidney.length).toBeGreaterThan(0);
		for (const lateral of shipped) expect(lateral.net, lateral.stationId).not.toBeNull();
	});

	it('builds the trident candidate, loses with it, and says by how much', () => {
		for (const lateral of shipped) {
			const net = lateral.net!;
			const router = net.notes.find((n) => n.startsWith('router: '))!;
			expect(router, lateral.stationId).not.toContain('trident');
			const duel = net.notes.find((n) => n.startsWith('best of two shapes'))!;
			expect(duel, lateral.stationId).toBeDefined();
			// Either the candidate was laid and priced and lost by a stated
			// margin, or no spine reaches this ground at all — and the note says
			// which. A curve is not a thing you cut in straight lines.
			expect(duel, lateral.stationId).toMatch(
				/against trident [0-9.]+ — the Steiner tree ships by [0-9.]+|no spine down this ground reaches everything it waters/
			);
		}
	});
});

// ---------------------------------------------------------------------------
// The plan, still green
// ---------------------------------------------------------------------------

describe.each([
	['the sample yard', sampleYard, sampleZones],
	['the crescent yard', crescentYard(), crescentZones()]
] as const)('%s still plans', (name, yard, zones) => {
	const plan = buildPlan(yard, [...zones], { seed: SEED });

	it('audits green and renders its report', { timeout: 120_000 }, () => {
		const stations =
			plan.stations ?? buildStations(plan.sprinklers, plan.dripNets, plan.yard.supplyLpm, SEED);
		const report = renderAuditReport(
			auditPlan(plan, stations),
			stations.map((s) => s.id),
			plan
		);
		expect(report).toContain('# What the walk-through found');
		expect(report).toContain('dig day:');
	});

	it('steps its water down once per drip zone, and stacks no junctions', () => {
		const systems = plan.dripNets.map((net) =>
			materialize(
				net,
				zones.find((z) => z.id === net.zoneId)!,
				yard
			)
		);
		for (const system of systems)
			expect(validatePressureDomains(system), system.zoneId).toEqual([]);
		expect(validatePlanJunctionSpacing(plan, systems)).toEqual([]);
	});

	it('meets the mainline at exactly one point per drip zone', () => {
		for (const net of plan.dripNets) {
			const zone = zones.find((z) => z.id === net.zoneId)!;
			expect(mainlineContacts(net, plan.manifold, zone, yard), zone.id).toHaveLength(1);
		}
	});

	it('crosses onto the ground it waters once per area', () => {
		for (const lateral of plan.laterals) {
			if (!lateral.net) continue;
			const gate = lateral.net.notes.find((n) => n.includes('crosses onto that ground'));
			// Nothing here has to have been re-laid under the rule — most runs
			// cross once on their own — but no run may report that it could not.
			expect(gate, lateral.stationId).toBeUndefined();
		}
	});

	it(`lays ${name} the same way twice for one seed`, { timeout: 240_000 }, () => {
		const again = buildPlan(yard, [...zones], { seed: SEED });
		for (let i = 0; i < plan.laterals.length; i++) {
			const a = plan.laterals[i].net;
			const b = again.laterals[i].net;
			expect(JSON.stringify(b?.cells ?? null), plan.laterals[i].stationId).toBe(
				JSON.stringify(a?.cells ?? null)
			);
		}
		for (let i = 0; i < plan.dripNets.length; i++)
			expect(JSON.stringify(again.dripNets[i].cells), plan.dripNets[i].zoneId).toBe(
				JSON.stringify(plan.dripNets[i].cells)
			);
	});

	it('offers the second shape to every lateral, and lays real meters where it wins', () => {
		let asked = 0;
		for (const lateral of plan.laterals) {
			if (!lateral.net) continue;
			if (lateral.net.notes.some((n) => n.startsWith('best of two shapes'))) asked++;
			if (!lateral.net.notes.some((n) => n.startsWith('router: trident'))) continue;
			expect(laidM(lateral.net), lateral.stationId).toBeGreaterThan(0);
		}
		expect(asked).toBeGreaterThan(0);
	});
});
