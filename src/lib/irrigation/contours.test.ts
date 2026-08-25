/**
 * Level sets of depth (T-019-02): the curve a row of dripline follows.
 *
 * Three shapes say everything the module has to get right: a disc, where the
 * offset curve is a circle whose radius is known in closed form; a rectangle,
 * where it is a smaller rectangle; and a ring so thin that at some offset there
 * is nothing left to lay.
 */
import { describe, expect, it } from 'vitest';
import {
	CONTOUR_SAMPLE_M,
	ROW_SAMPLE_M,
	arcBetween,
	crossingsAlong,
	deepestLegalOffset,
	depthContours,
	resampleLoop,
	shortestChordThrough,
	tightestRadiusM
} from './contours';
import { minBendRadiusM } from './bends';
import { circleRing, dist, polylineLength, rectRing, signedDepth } from './geometry';
import type { Ring, Vec2 } from './types';

const disc = circleRing([5, 5], 2, 64);
const box = rectRing(1, 1, 6, 4);

describe('depthContours', () => {
	it('samples the field at no more than 0.2 m', () => {
		expect(CONTOUR_SAMPLE_M).toBeLessThanOrEqual(0.2);
		expect(ROW_SAMPLE_M).toBeLessThanOrEqual(0.4);
	});

	it('reads a disc 0.5 m in as a circle 1.5 m across the radius', () => {
		const loops = depthContours(disc, 0.5);
		expect(loops).toHaveLength(1);
		for (const p of loops[0].points) expect(dist(p, [5, 5])).toBeCloseTo(1.5, 1);
		expect(loops[0].lengthM).toBeCloseTo(2 * Math.PI * 1.5, 0);
	});

	it('puts every point of a level set at that exact depth', () => {
		for (const ring of [disc, box]) {
			for (const depth of [0.3, 0.9]) {
				for (const loop of depthContours(ring, depth))
					for (const p of loop.points) expect(signedDepth(p, ring)).toBeCloseTo(depth, 1);
			}
		}
	});

	it('says there is nothing to lay deeper than the shape goes', () => {
		expect(depthContours(disc, 2.5)).toEqual([]);
		expect(depthContours([], 0.5)).toEqual([]);
	});

	it('gives the same loops twice', () => {
		expect(depthContours(box, 0.6)).toEqual(depthContours(box, 0.6));
	});
});

describe('resampleLoop', () => {
	it('walks a loop at no more than the step it was given', () => {
		const walked = resampleLoop(depthContours(disc, 0.5)[0].points, 0.4);
		for (let i = 0; i < walked.length; i++)
			expect(dist(walked[i], walked[(i + 1) % walked.length])).toBeLessThanOrEqual(0.4 + 1e-9);
	});

	it('keeps the loop the same length it was', () => {
		const raw = depthContours(disc, 0.5)[0];
		const walked = resampleLoop(raw.points, 0.4);
		let length = 0;
		for (let i = 0; i < walked.length; i++)
			length += dist(walked[i], walked[(i + 1) % walked.length]);
		expect(length).toBeCloseTo(raw.lengthM, 1);
	});
});

describe('tightestRadiusM', () => {
	it('reads a circle as its own radius', () => {
		expect(tightestRadiusM(circleRing([0, 0], 3, 64))).toBeCloseTo(3, 0);
	});

	it('reads a straight line as no corner at all', () => {
		expect(
			tightestRadiusM(
				[
					[0, 0],
					[1, 0],
					[2, 0]
				],
				false
			)
		).toBe(Infinity);
	});
});

describe('deepestLegalOffset', () => {
	const minR = minBendRadiusM('lateral-13mm');

	it('gives the offset it was asked for where the curve is legal', () => {
		const legal = deepestLegalOffset(box, 0.5, minR);
		expect(legal.trimmed).toBe(false);
		expect(legal.depthM).toBe(0.5);
		expect(legal.contours).toHaveLength(1);
		expect(tightestRadiusM(legal.contours[0].points)).toBeGreaterThanOrEqual(minR);
	});

	it('trims back to the deepest legal offset where it is not', () => {
		// Deeper than the disc holds: there is no curve at 2.5 m in, so the search
		// walks back until there is one, and says it had to.
		const legal = deepestLegalOffset(disc, 2.5, minR);
		expect(legal.wantedM).toBe(2.5);
		expect(legal.depthM).toBeLessThan(2.5);
		expect(legal.trimmed).toBe(true);
		expect(legal.contours.length).toBeGreaterThan(0);
	});
});

describe('shortestChordThrough', () => {
	const mid: Vec2 = [4, 3];

	it('gets across a box the short way', () => {
		const chord = shortestChordThrough(box, mid)!;
		expect(chord.lengthM).toBeCloseTo(4, 1); // the box is 4 m the short way
	});

	it('takes a named direction where the caller gives one', () => {
		const across = shortestChordThrough(box, mid, undefined, [0])!;
		expect(across.lengthM).toBeCloseTo(6, 1); // straight along +x, the long way
		expect(across.from[1]).toBeCloseTo(across.to[1], 9);
	});

	it('says nothing for a point outside the shape', () => {
		expect(shortestChordThrough(box, [20, 20])).toBeNull();
	});
});

describe('crossingsAlong and arcBetween', () => {
	const square: Ring = [
		[0, 0],
		[2, 0],
		[2, 2],
		[0, 2]
	];

	it('finds both crossings, in the order the run reaches them', () => {
		const cuts = crossingsAlong(square, [-1, 1], [3, 1]);
		expect(cuts).toHaveLength(2);
		expect(cuts[0].at).toEqual([0, 1]);
		expect(cuts[1].at).toEqual([2, 1]);
		expect(cuts[0].alongRun).toBeLessThan(cuts[1].alongRun);
	});

	it('cuts the loop into two arcs that add back up to it', () => {
		const cuts = crossingsAlong(square, [-1, 1], [3, 1]);
		const a = arcBetween(square, cuts[0].t, cuts[1].t);
		const b = arcBetween(square, cuts[1].t, cuts[0].t);
		expect(polylineLength(a) + polylineLength(b)).toBeCloseTo(8, 9);
		expect(a[0]).toEqual(cuts[0].at);
		expect(a[a.length - 1]).toEqual(cuts[1].at);
	});

	it('reads a cut back to itself as the whole way round', () => {
		const whole = arcBetween(square, 0, 0);
		expect(polylineLength(whole)).toBeCloseTo(8, 9);
	});
});
