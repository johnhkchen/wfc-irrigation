/**
 * Find the grain (T-021-01), on shapes whose grain is not in doubt.
 *
 * A rectangle's grain is its own edges. A rectangle turned 30 degrees has a
 * grain turned 30 degrees with it. A crescent's grain follows the crescent. An
 * L has two grains and they have to meet without a cliff between them. Those
 * four are what is pinned here — plus the arithmetic of `offGrainCost`, which
 * routing will be charged by in T-021-02, and the promise that finding the
 * grain has not moved a single plan.
 */
import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import {
	GRAIN_EDGE_CELLS,
	boundaryTangentDeg,
	fold90,
	grainAtPoint,
	grainField,
	offGrainCost,
	principalBearingDeg
} from './grain';
import { degToRad, pointInRing, rectRing, ringRotated } from './geometry';
import { buildPlan } from './plan';
import { makeProfiler } from './profile';
import { sampleYard, sampleZones } from './fixtures/sample-yard';
import { hillyYard, hillyZones } from './fixtures/hilly-yard';
import { madronaYard, madronaZones } from './fixtures/madrona-yard';
import { crescentYard, crescentZones } from './fixtures/crescent-yard';
import type { GridSpec, Hydrozone, Ring, Vec2, Yard } from './types';

/**
 * How far apart two grains are, degrees in [0, 45].
 *
 * Both live mod 90, so 1 and 89 are two degrees apart and 0 and 45 are as far
 * apart as two grains can be. Every tolerance below is measured this way.
 */
const apart = (a: number, b: number): number => {
	const d = Math.abs(a - b) % 90;
	return Math.min(d, 90 - d);
};

/** A grid of `cellM` cells covering [0,w] x [0,h]. */
const gridOver = (w: number, h: number, cellM: number): GridSpec => ({
	origin: [0, 0],
	cellM,
	cols: Math.round(w / cellM),
	rows: Math.round(h / cellM)
});

/** The worst any cell of a field is off `target`, degrees. */
function worstOff(field: Float32Array, target: number): number {
	let worst = 0;
	for (const bearing of field) worst = Math.max(worst, apart(bearing, target));
	return worst;
}

describe('fold90', () => {
	it('brings every angle into [0, 90), the two families as one', () => {
		for (const deg of [0, 90, 180, 270, 360, -90, -360]) expect(fold90(deg)).toBe(0);
		expect(fold90(30)).toBeCloseTo(30, 9);
		expect(fold90(120)).toBeCloseTo(30, 9);
		expect(fold90(-60)).toBeCloseTo(30, 9);
		expect(fold90(89.5)).toBeCloseTo(89.5, 9);
	});
});

describe('principalBearingDeg', () => {
	it('reads an axis-aligned rectangle as the axes', () => {
		expect(principalBearingDeg(rectRing(1, 1, 12, 6))).toBeCloseTo(0, 6);
	});

	it('turns with the shape', () => {
		for (const deg of [10, 30, 45, 60, 80]) {
			const rotated = ringRotated(rectRing(1, 1, 12, 6), [7, 4], deg);
			expect(apart(principalBearingDeg(rotated), deg)).toBeLessThan(1e-6);
		}
	});

	it('answers the same for a ring walked the other way round', () => {
		const ring = ringRotated(rectRing(0, 0, 9, 4), [4.5, 2], 25);
		const reversed = [...ring].reverse();
		// The doubled angle is what makes this true: an edge and the same edge
		// walked backwards land on one bearing instead of cancelling.
		expect(principalBearingDeg(reversed)).toBeCloseTo(principalBearingDeg(ring), 9);
	});

	it('is not fooled by how densely the ring is sampled', () => {
		const plain = rectRing(0, 0, 12, 4);
		const dense: Ring = [];
		for (let i = 0; i < plain.length; i++) {
			const a = plain[i];
			const b = plain[(i + 1) % plain.length];
			for (let k = 0; k < 20; k++)
				dense.push([a[0] + ((b[0] - a[0]) * k) / 20, a[1] + ((b[1] - a[1]) * k) / 20]);
		}
		// Edges weighted by their meters, so twenty short steps say what one long
		// edge said and no more.
		expect(principalBearingDeg(dense)).toBeCloseTo(principalBearingDeg(plain), 9);
	});

	it('answers 0 for a ring with no length to it', () => {
		expect(principalBearingDeg([])).toBe(0);
		expect(principalBearingDeg([[2, 2]])).toBe(0);
		expect(
			principalBearingDeg([
				[2, 2],
				[2, 2],
				[2, 2]
			])
		).toBe(0);
	});
});

describe('grainField', () => {
	it('gives an axis-aligned rectangle its own axes, everywhere', () => {
		const ring = rectRing(1, 1, 12, 6);
		const field = grainField(ring, gridOver(14, 8, 0.25));
		expect(worstOff(field, 0)).toBeLessThan(2);
	});

	it('turns the whole field with a rectangle turned 30 degrees', () => {
		const ring = ringRotated(rectRing(1, 1, 12, 6), [7, 4], 30);
		const field = grainField(ring, gridOver(16, 14, 0.25));
		expect(worstOff(field, 30)).toBeLessThan(2);
	});

	it('follows the crescent bed round its curve', () => {
		const bed = crescentYard().plots.find((plot) => plot.id === 'crescent-bed')!;
		const grid = gridOver(30, 22, 0.25);
		const field = grainField(bed.ring, grid);

		// Along the bed's spine — every cell center inside it, which for a border
		// 1.7 m wide is the spine and its shoulders both.
		let sampled = 0;
		let worst = 0;
		for (let r = 0; r < grid.rows; r++) {
			for (let c = 0; c < grid.cols; c++) {
				const p: Vec2 = [(c + 0.5) * grid.cellM, (r + 0.5) * grid.cellM];
				if (!pointInRing(p, bed.ring)) continue;
				sampled++;
				worst = Math.max(
					worst,
					apart(grainAtPoint(field, grid, p), boundaryTangentDeg(p, bed.ring))
				);
			}
		}
		expect(sampled).toBeGreaterThan(100);
		expect(worst).toBeLessThan(10);
	});

	describe('an L of two arms at different angles', () => {
		// One arm along the x axis, one leaving it at 40 degrees, both 3 m wide:
		// two grains that genuinely disagree, unlike a rectilinear L where both
		// arms fold to the same answer.
		const ARM_DEG = 40;
		const WIDTH_M = 3;
		const u: Vec2 = [Math.cos(degToRad(ARM_DEG)), Math.sin(degToRad(ARM_DEG))];
		const n: Vec2 = [-Math.sin(degToRad(ARM_DEG)), Math.cos(degToRad(ARM_DEG))];
		const joint: Vec2 = [12, 0];
		const outerEnd: Vec2 = [joint[0] + 10 * u[0], joint[1] + 10 * u[1]];
		const innerEnd: Vec2 = [outerEnd[0] + WIDTH_M * n[0], outerEnd[1] + WIDTH_M * n[1]];
		const innerStart: Vec2 = [joint[0] + WIDTH_M * n[0], joint[1] + WIDTH_M * n[1]];
		// Where the bent arm's inner edge meets the straight arm's inner edge.
		const seamT = (WIDTH_M - innerStart[1]) / u[1];
		const ring: Ring = [
			[0, 0],
			joint,
			outerEnd,
			innerEnd,
			[innerStart[0] + seamT * u[0], WIDTH_M],
			[0, WIDTH_M]
		];
		const grid = gridOver(21, 10, 0.25);
		const field = grainField(ring, grid);

		it('gives the straight arm the axes', () => {
			let worst = 0;
			for (let x = 2; x <= 8; x += 0.5) {
				for (let y = 0.5; y <= 2.5; y += 0.5) {
					worst = Math.max(worst, apart(grainAtPoint(field, grid, [x, y]), 0));
				}
			}
			expect(worst).toBeLessThan(10);
		});

		it('gives the bent arm its own', () => {
			let worst = 0;
			for (let along = 3; along <= 8; along += 0.5) {
				for (let across = 1; across <= 2; across += 0.5) {
					const p: Vec2 = [
						joint[0] + along * u[0] + across * n[0],
						joint[1] + along * u[1] + across * n[1]
					];
					worst = Math.max(worst, apart(grainAtPoint(field, grid, p), ARM_DEG));
				}
			}
			expect(worst).toBeLessThan(10);
		});

		it('joins the two with a seam, not a cliff', () => {
			let worst = 0;
			for (let r = 0; r < grid.rows; r++) {
				for (let c = 0; c < grid.cols; c++) {
					const here = field[r * grid.cols + c];
					if (c + 1 < grid.cols) worst = Math.max(worst, apart(here, field[r * grid.cols + c + 1]));
					if (r + 1 < grid.rows)
						worst = Math.max(worst, apart(here, field[(r + 1) * grid.cols + c]));
				}
			}
			// The ticket asks for no cell more than 45 degrees from all its
			// neighbors — the worst two grains can ever be. The field is far
			// steadier than that, so the assertion is written where it is real.
			expect(worst).toBeLessThan(45);
			expect(worst).toBeLessThan(25);
		});
	});

	it('takes the boundary tangent within two cells of the edge', () => {
		const ring = ringRotated(rectRing(2, 2, 10, 5), [7, 4.5], 20);
		const grid = gridOver(16, 12, 0.25);
		const field = grainField(ring, grid);
		// A point one cell in from the long edge reads that edge, not a blend.
		const edgeMid: Vec2 = [
			(ring[0][0] + ring[1][0]) / 2 + GRAIN_EDGE_CELLS * grid.cellM * Math.sin(degToRad(20)),
			(ring[0][1] + ring[1][1]) / 2 + grid.cellM
		];
		expect(
			apart(grainAtPoint(field, grid, edgeMid), boundaryTangentDeg(edgeMid, ring))
		).toBeLessThan(2);
	});

	it('is deterministic: two runs are byte-for-byte the same field', () => {
		const ring = crescentYard().plots.find((plot) => plot.id === 'crescent-bed')!.ring;
		const grid = gridOver(30, 22, 0.5);
		const once = grainField(ring, grid);
		const twice = grainField(ring, grid);
		expect(Array.from(twice)).toEqual(Array.from(once));
	});

	it('answers a bearing in [0, 90) for every cell', () => {
		const field = grainField(crescentYard().plots[0].ring, gridOver(30, 22, 0.5));
		for (const bearing of field) {
			expect(bearing).toBeGreaterThanOrEqual(0);
			expect(bearing).toBeLessThan(90);
		}
	});

	it('gives an empty ring a field of zeros rather than a hole', () => {
		const field = grainField([], gridOver(4, 4, 0.5));
		expect(field).toHaveLength(64);
		expect(worstOff(field, 0)).toBe(0);
	});
});

describe('offGrainCost', () => {
	it("is free along either of the grain's two directions", () => {
		expect(offGrainCost(30, 30)).toBeCloseTo(0, 12);
		expect(offGrainCost(120, 30)).toBeCloseTo(0, 12);
		expect(offGrainCost(210, 30)).toBeCloseTo(0, 12);
		expect(offGrainCost(-60, 30)).toBeCloseTo(0, 12);
	});

	it('costs the most dead between them, at 45 degrees', () => {
		expect(offGrainCost(75, 30)).toBeCloseTo(1, 12);
		expect(offGrainCost(345, 30)).toBeCloseTo(1, 12);
	});

	it('is sin squared of twice the acute angle, and nothing else', () => {
		for (const delta of [0, 5, 12.5, 22.5, 37, 45, 60, 75, 90]) {
			const expected = Math.sin(2 * degToRad(delta)) ** 2;
			expect(offGrainCost(17 + delta, 17)).toBeCloseTo(expected, 12);
			expect(offGrainCost(17 - delta, 17)).toBeCloseTo(expected, 12);
		}
	});

	it('rises smoothly rather than stepping', () => {
		let previous = 0;
		for (let delta = 0; delta <= 45; delta += 1) {
			const cost = offGrainCost(delta, 0);
			expect(cost - previous).toBeLessThan(0.05);
			expect(cost).toBeGreaterThanOrEqual(previous);
			previous = cost;
		}
	});
});

describe('wired into the plan', () => {
	const fixtures: Array<{ name: string; yard: Yard; zones: Hydrozone[]; plan: string }> = [
		// Every plan's JSON, hashed on the parent commit of T-021-01 — BEFORE the
		// grain was computed anywhere — and repointed on T-021-02.
		//
		// T-021-02 settled that the grain buys NO meters (GRAIN_WEIGHT ships at
		// 0), so routing itself lays what it always laid: crescent is back on its
		// pre-grain hash to the byte. What did move the other three is the twist
		// term — installerScore now charges the turning a run does that the
		// ground did not ask for, which is a real fitting an installer glues, and
		// it changes which candidate wins the open-versus-looped duel in
		// strips.ts. Measured: with TWIST_COST forced to 0 all four hash exactly
		// as they did before the grain existed, so the twist is the only mover.
		//
		// Repointed again on T-022-01, and for a reason worth writing down: not
		// one network's SHAPE moved. What moved is the number the open-versus-
		// looped duel quotes in its note — `installerScore` now prices each taut
		// meter by how it is really laid (laying.ts: 0.3 on grade in a bed, 3
		// trenched, 6 sleeved under a lawn or a path), so a ladder lying in a
		// bed costs a third of what it used to say. Measured: with the yard
		// withheld from the duel all four hash exactly as they did on T-021-02,
		// and with it passed the diff is eight note lines and nothing else — the
		// open ladder still wins every bed on every fixture. Crescent never
		// prints one of those notes, which is why it does not move.
		//
		// Repointed again on T-022-02, and all four moved, because this one really
		// does move plans: every drip zone now CHOOSES where its supply opens —
		// the valve box by the tap, or a tee cut into the mainline out where its
		// planting is (tap-in.ts) — and a run that opens somewhere else is a
		// different run. Three of the four yards buy a tee: the sample fence bed,
		// madrona's west bed, and crescent's wall trees, each with the arithmetic
		// in its network's notes. Hilly buys none and moves anyway, because even
		// a zone that stays at the headworks now opens at its own valve box
		// rather than at the diggable cell nearest the spigot.
		//
		// Repointed once more on T-023-02, and all four moved again — this time
		// two of the reasons are notes and one is geometry. Every pressurized run
		// (the mainline, every sprinkler lateral) now carries a `tree risk:` line
		// saying how much of it lies inside a tree's risk disk and what going
		// round one bought, which moves every yard whether or not its pipe moved.
		// The pipe itself moves where a tree was worth avoiding: on the sample
		// yard station z-back-s3 goes round the fig, and on Madrona the front
		// lawn, the courtyard and the back lawn between them take 3.5 m of pipe
		// out from under trees for 2.5% LESS install cost. And every drip and
		// lateral system's fittings are nudged apart where the raster left two
		// junctions inside a spade's width (repair.ts), which moves a handful of
		// segment ends by centimeters.
		//
		// Repointed on T-024-01, and only two of the four moved — the two whose
		// beds print an open-versus-looped duel note. Not one network's SHAPE
		// moved: `installerScore` now also counts the trench PASSES a layout is
		// dug in (passes.ts, `PASS_SETUP_COST` a setup), and the duel in
		// strips.ts is the one selector in this planner that scores with a yard
		// in hand, so both of its arms pick up the same setups and it keeps the
		// same open ladder it always kept. What changed is the two numbers that
		// note quotes out loud. Madrona and crescent print no such note, which
		// is why they do not move.
		//
		// Repointed on T-024-02, and all four moved. `installerScore` could see
		// the setups from T-024-01, and this ticket generates the shape those
		// setups are cheap in: every trenched lateral and drip spine is now laid
		// twice, once as the free-space Steiner tree and once as a TRIDENT — one
		// spine down the grain of the ground with straight branches square off it
		// (trident.ts) — and the cheaper install ships. On the sample yard two of
		// the front lawn's three valves change shape; on Madrona and crescent the
		// shapes mostly hold and what moves is the `best of two shapes:` line
		// every lateral now carries, plus the trench ledger under whatever did
		// move.
		//
		// Repointed on T-026-01, and all four moved — this is the widest of these
		// repoints so far, because the session behind it changed four things at
		// once and every one of them reaches every yard:
		//
		// - **Drip went LOW-PRESSURE end to end.** A drip zone's passability is
		//   `layableMask` rather than `diggableMask` (keep-out.ts `isLayable`),
		//   so a drip line may lie ACROSS unflagged paving on grade, out to
		//   `SURFACE_CROSS_REACH_M` from the slab's own edge — and a meter beside
		//   hard standing is billed `surface` instead of `sleeve` (laying.ts).
		//   Every drip network on every board has more ground to use and a
		//   cheaper bill for using it.
		// - **Junctions settle on the installer's bill.** `relaxJunctions` no
		//   longer solves for the Fermat point alone: each junction also tries
		//   the three TEE points and keeps whichever candidate costs least
		//   meters plus twist plus trench setup (open-tree.ts `junctionCost`).
		//   Trunks came back straight enough that the trident stopped winning on
		//   every board but the hilly yard's upper lawn, and every risk-priced
		//   run found its way round its tree.
		// - **The open-vs-grid duel is priced, not measured.** It is judged by
		//   the same pass-aware `installerScore` every other selector uses,
		//   with the opened ground handed in (steiner.ts `duelPrice`), instead
		//   of on fresh trench meters alone.
		// - **Wandering tours pay for their turns.** `wanderingTour` prices
		//   `TWIST_COST` per degree at each stop, so two staggered rows come out
		//   serpentine rather than zigzag (wandering.ts).
		//
		// Downstream of all four: the sample yard's drip zones stopped buying a
		// box over a tee — their supply beside the slab is no longer sleeved, so
		// the headworks won the arithmetic — which takes a spur, a remote box and
		// its wire off the sample plan entirely.
		//
		// Re-measured again this session (T-026-02), and all four moved. Three
		// things did it, in order of how much:
		// - **The rows are the pipe.** A sprinkler lateral is now offered as ROW
		//   LINES as well — one straight pull down each row of heads the layout
		//   laid, with a header joining their ends (row-lines.ts) — and on the
		//   long thin lawns of Madrona it wins by a wide margin.
		// - **A tree is a guard, not a surcharge, in the shape duel.** A
		//   constructed shape may not buy more ground under a tree than the run
		//   it is trying to beat (steiner.ts `bestOfShapes`), because a straight
		//   cut cannot sweep round a trunk.
		// - **A cell of raster doubling is forgiven.** The doubles-back guard's
		//   bar is the standing run's own doubling or one cell, whichever is the
		//   more forgiving; under a cell it is the raster talking, not a second
		//   trench.
		//
		// Downstream of those: the laterals open different ground, so the drip
		// zones that share it route differently, and `spaceJunctions` (repair.ts)
		// learned to split a nudge between two crowded fittings where neither can
		// take the whole of it.
		//
		// Re-measured again this session (T-026-03), and all four moved again.
		// Three things did it:
		// - **The open planner sees opened trenches.** Earlier runs' polylines
		//   reach the free space as corridors, a node a meter along each, priced
		//   at `TRENCH_FOLLOW_FACTOR` — the ratio of a shared meter to a fresh
		//   one (freespace.ts).
		// - **The sharing credit is capped.** A network may claim back at most
		//   what digging its own trenched meters would have cost (wfc.ts
		//   `SHARED_CREDIT_CAP_PER_DUG_M`). It used to be counted per CELL
		//   against pipe counted along the POLYLINE, so a run riding a corridor
		//   at 45 degrees could come out with a negative pipe bill.
		// - **Ground standing open rides in nobody's pass.** The score stops
		//   charging a trencher setup for stretches an earlier run already dug,
		//   exactly as `digPasses` already stopped charging them meters
		//   (passes.ts, wfc.ts `machinePrice`).
		//
		// Downstream of those: every yard's laterals are laid on a different
		// bill, so the ground they open moves, and the drip zones sharing it
		// move with them.
		//
		// Re-measured again this session (T-026-04), and all four moved again.
		// One thing did it: **a bearing is a re-sight somebody pays for.** Every
		// family of parallel cuts past the orthogonal pair costs
		// `BEARING_FAMILY_COST` (passes.ts `bearingFamilies`, wfc.ts
		// `machinePrice`), so a layout that saves meters by cutting a lawn on
		// five directions now has to save enough of them to buy the string lines.
		// On the sample yard that flips one valve — z-back-s3 — off its
		// five-bearing open plan and back onto a two-bearing grid comb, and the
		// ground that valve opens moves under everything sharing it.
		//
		// They are still a byte-for-byte pin. A change that moves one of these
		// without meaning to has moved a plan, and that is what this says.
		{
			name: 'sample',
			yard: sampleYard,
			zones: sampleZones,
			plan: '8709bbb11b2e28ec9dfb5a066ad7836f'
		},
		{ name: 'hilly', yard: hillyYard, zones: hillyZones, plan: 'af3bb2a3b2a5ba1914b91f543a60dfca' },
		{
			name: 'madrona',
			yard: madronaYard,
			zones: madronaZones,
			plan: '27a0e6bfd2578080be107f63c67caa5d'
		},
		{
			name: 'crescent',
			yard: crescentYard(),
			zones: crescentZones(),
			plan: '22604fb3f9f9c749ab9b85d637d8b4d9'
		}
	];

	for (const { name, yard, zones, plan } of fixtures) {
		it(`plans the ${name} yard byte-for-byte the same way twice`, () => {
			const built = buildPlan(yard, zones, { seed: 7 });
			const digest = createHash('sha256').update(JSON.stringify(built)).digest('hex').slice(0, 32);
			expect(digest).toBe(plan);
		});
	}

	it('names its own span in the profiler tree', () => {
		let t = 0;
		const profiler = makeProfiler(() => (t += 1));
		buildPlan(sampleYard, sampleZones, { seed: 7, profiler });
		const root = profiler.tree();
		const grain = root.children.find((child) => child.name === 'find the grain');
		expect(grain, 'buildPlan has no "find the grain" span').toBeDefined();
		expect(grain!.children).toEqual([]);
		// It is found once, before anything is laid.
		expect(root.children[0].name).toBe('find the grain');
	});
});
