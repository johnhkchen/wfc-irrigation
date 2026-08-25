/**
 * Routing in the open, the piece at a time (T-019-01).
 *
 * `freespace.ts` answers three questions and this pins all three: may a trench
 * of real width sit here, what is the shortest way to lay pipe from here to
 * there over ground that may be dug, and where do three runs want to meet.
 */
import { describe, expect, it } from 'vitest';
import { crescentYard } from './fixtures/crescent-yard';
import { sampleYard } from './fixtures/sample-yard';
import {
	EDGE_FOLLOW_FACTOR,
	TRENCH_CLEARANCE_M,
	TRENCH_WIDTH_M,
	buildFreeSpace,
	freeAt,
	freeCost,
	freeLength,
	freePath,
	freeSpaceFor,
	keepOutRings,
	meetAnglesDeg,
	offsetCurve,
	relaxJunction
} from './freespace';
import { dist, distToRing, polylineLength } from './geometry';
import { isDiggable } from './keep-out';
import type { Vec2, Yard } from './types';

const CELL_M = 0.5;
const crescent = crescentYard();

/** Every point of a polyline, sampled at half a cell — how a route is checked. */
function samples(line: readonly Vec2[], stepM = CELL_M / 2): Vec2[] {
	const out: Vec2[] = [];
	for (let i = 1; i < line.length; i++) {
		const a = line[i - 1];
		const b = line[i];
		const steps = Math.max(1, Math.ceil(dist(a, b) / stepM));
		for (let k = 0; k <= steps; k++) {
			const t = k / steps;
			out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
		}
	}
	return out;
}

/** How far a point stands from the nearest ground nobody may dig. */
function clearanceAt(p: Vec2, yard: Yard): number {
	let best = Infinity;
	for (const ring of keepOutRings(yard)) best = Math.min(best, distToRing(p, ring));
	return best;
}

describe('what counts as ground a trench fits in', () => {
	const fs = buildFreeSpace(crescent, { cellM: CELL_M });

	it('never allows ground isDiggable refuses', () => {
		let allowed = 0;
		for (let x = 0.1; x < crescent.size[0]; x += 0.25)
			for (let y = 0.1; y < crescent.size[1]; y += 0.25) {
				const p: Vec2 = [x, y];
				if (!freeAt(fs, p)) continue;
				allowed++;
				expect(isDiggable(p, crescent), `(${x}, ${y})`).toBe(true);
			}
		expect(allowed, 'there is open ground on this yard').toBeGreaterThan(1000);
	});

	it('keeps half a trench clear of everything it refuses', () => {
		for (let x = 0.1; x < crescent.size[0]; x += 0.25)
			for (let y = 0.1; y < crescent.size[1]; y += 0.25) {
				const p: Vec2 = [x, y];
				if (!freeAt(fs, p)) continue;
				expect(clearanceAt(p, crescent), `(${x}, ${y})`).toBeGreaterThanOrEqual(
					TRENCH_CLEARANCE_M - 1e-9
				);
			}
		expect(TRENCH_CLEARANCE_M).toBeCloseTo(TRENCH_WIDTH_M / 2, 12);
	});

	it('refuses ground inside a keep-out that is not a plot at all', () => {
		// The firepit's build-around: a ring the yard carries on its own.
		const [firepitClear] = crescent.keepOuts!;
		expect(firepitClear.some((v) => !freeAt(fs, v))).toBe(true);
	});
});

describe('the shortest way to lay pipe', () => {
	const fs = freeSpaceFor(sampleYard, { cellM: CELL_M });

	it('runs straight where nothing is in the way', () => {
		const a: Vec2 = [1, 1];
		const b: Vec2 = [8, 4];
		const path = freePath(fs, a, b)!;
		expect(path).not.toBeNull();
		expect(path.points).toEqual([a, b]);
		expect(path.lengthM).toBeCloseTo(dist(a, b), 9);
	});

	it('bends round what it may not dig, and stays clear the whole way', () => {
		// The sample yard's house sits across the middle; these two points are on
		// opposite sides of it, so no straight run joins them.
		const a: Vec2 = [11, 5];
		const b: Vec2 = [11, 16];
		const path = freePath(fs, a, b)!;
		expect(path).not.toBeNull();
		expect(path.points.length, 'the run has to bend').toBeGreaterThan(2);
		expect(path.lengthM).toBeGreaterThan(dist(a, b));
		expect(polylineLength(path.points)).toBeCloseTo(path.lengthM, 6);
		for (const p of samples(path.points)) expect(freeAt(fs, p)).toBe(true);
	});

	it('is the same path twice, and the same path from a second free space', () => {
		const a: Vec2 = [11, 5];
		const b: Vec2 = [11, 16];
		const once = freePath(fs, a, b)!;
		const twice = freePath(fs, a, b)!;
		const fresh = freePath(buildFreeSpace(sampleYard, { cellM: CELL_M }), a, b)!;
		expect(JSON.stringify(twice.points)).toBe(JSON.stringify(once.points));
		expect(JSON.stringify(fresh.points)).toBe(JSON.stringify(once.points));
	});

	it('says no when a point is ground nobody may dig', () => {
		const insideTheHouse: Vec2 = [16, 10];
		expect(isDiggable(insideTheHouse, sampleYard)).toBe(false);
		expect(freePath(fs, [1, 1], insideTheHouse)).toBeNull();
		expect(freeCost(fs, [1, 1], insideTheHouse)).toBe(Infinity);
		expect(freeLength(fs, [1, 1], insideTheHouse)).toBe(Infinity);
	});

	it('prices a meter beside a feature line under a meter through open dirt', () => {
		// A run down the west side of the crescent yard's walk: the offset curve
		// of a plot boundary is a corridor, and following one is discounted.
		const walkFs = freeSpaceFor(crescent, { cellM: CELL_M });
		const curve = offsetCurve(
			crescent.plots.find((p) => p.id === 'front-walk')!.ring,
			TRENCH_WIDTH_M
		);
		const west = curve.filter((p) => freeAt(walkFs, p) && p[0] < 14);
		const from = west.reduce((lo, p) => (p[1] < lo[1] ? p : lo), west[0]);
		const to = west.reduce((hi, p) => (p[1] > hi[1] ? p : hi), west[0]);
		const path = freePath(walkFs, from, to)!;
		expect(path).not.toBeNull();
		expect(path.costM, 'discounted for following the path edge').toBeLessThan(path.lengthM);
		expect(path.costM).toBeGreaterThanOrEqual(path.lengthM * EDGE_FOLLOW_FACTOR - 1e-9);
	});
});

describe('where three runs want to meet', () => {
	const open: Yard = {
		id: 'open-ground',
		name: 'Nothing in the way',
		size: [30, 30],
		plots: [],
		poc: [1, 1],
		supplyLpm: 30,
		soil: 'loam'
	};
	const fs = buildFreeSpace(open, { cellM: CELL_M });

	it('slides a junction onto the angle-balanced meet', () => {
		const arms: Vec2[] = [
			[5, 5],
			[25, 5],
			[15, 22]
		];
		const settled = relaxJunction(fs, arms, [15, 5]);
		for (const deg of meetAnglesDeg(settled, arms)) expect(Math.abs(deg - 120)).toBeLessThan(5);
		const before = arms.reduce((m, arm) => m + dist([15, 5], arm), 0);
		const after = arms.reduce((m, arm) => m + dist(settled, arm), 0);
		expect(after).toBeLessThan(before);
	});

	it('leaves a junction alone when its arms cannot see the balanced point', () => {
		const fenced = freeSpaceFor(sampleYard, { cellM: CELL_M });
		// Two arms in the front yard and one behind the house: the balanced point
		// lands under the house, and a junction nobody can dig is not a junction.
		const arms: Vec2[] = [
			[11, 2],
			[21, 2],
			[16, 20]
		];
		const start: Vec2 = [16, 5];
		expect(relaxJunction(fenced, arms, start)).toEqual(start);
	});

	it('does not move a two-armed corner, which is not a junction', () => {
		const arms: Vec2[] = [
			[5, 5],
			[25, 5]
		];
		expect(relaxJunction(fs, arms, [15, 12])).toEqual([15, 12]);
	});
});
