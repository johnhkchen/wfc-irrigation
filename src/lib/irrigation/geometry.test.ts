/**
 * The two curve helpers the crescent yard is drawn with: an arc you can join
 * to another arc, and a polyline given width.
 */
import { describe, expect, it } from 'vitest';
import { arcRing, circleRing, dist, polylineLength, ribbonRing, ringArea } from './geometry';
import type { Vec2 } from './types';

describe('arcRing', () => {
	it('gives segments + 1 points on a partial sweep — both ends included', () => {
		const pts = arcRing([0, 0], 2, 0, 90, 6);
		expect(pts).toHaveLength(7);
		expect(pts[0][0]).toBeCloseTo(2, 9);
		expect(pts[0][1]).toBeCloseTo(0, 9);
		// +90 deg is DOWN on screen (y-down convention).
		expect(pts[6][0]).toBeCloseTo(0, 9);
		expect(pts[6][1]).toBeCloseTo(2, 9);
		for (const p of pts) expect(dist(p, [0, 0])).toBeCloseTo(2, 9);
	});

	it('closes on itself at a full turn, the way circleRing does', () => {
		const arc = arcRing([1, 2], 3, 0, 360, 16);
		const circle = circleRing([1, 2], 3, 16);
		expect(arc).toHaveLength(circle.length);
		for (const [i, p] of arc.entries()) expect(dist(p, circle[i])).toBeLessThan(1e-9);
	});

	it('sweeps backwards on a negative arc', () => {
		const back = arcRing([0, 0], 1, 90, -90, 4);
		expect(back[0][1]).toBeCloseTo(1, 9);
		expect(back[4][0]).toBeCloseTo(1, 9);
		expect(back[4][1]).toBeCloseTo(0, 9);
	});

	it('is deterministic — same arguments, same points', () => {
		const a = arcRing([3, -1], 4.5, 37, 123, 9);
		const b = arcRing([3, -1], 4.5, 37, 123, 9);
		expect(JSON.stringify(a)).toEqual(JSON.stringify(b));
	});

	it('joins two arcs into a crescent with area', () => {
		const crescent = [...arcRing([0, 0], 3, 0, 60, 12), ...arcRing([0, 0], 2, 60, -60, 12)];
		expect(ringArea(crescent)).toBeCloseTo(((9 - 4) / 2) * (Math.PI / 3), 1);
	});
});

describe('ribbonRing', () => {
	const line: Vec2[] = [
		[0, 0],
		[4, 0],
		[8, 0]
	];

	it('walks a straight centerline out to a rectangle, ends squared', () => {
		const ring = ribbonRing(line, 2);
		expect(ring).toHaveLength(6);
		expect(ringArea(ring)).toBeCloseTo(16, 9);
		// Squared, not rounded: nothing reaches past either end of the line.
		expect(Math.min(...ring.map(([x]) => x))).toBeCloseTo(0, 9);
		expect(Math.max(...ring.map(([x]) => x))).toBeCloseTo(8, 9);
	});

	it('keeps roughly length x width around a gentle bend', () => {
		const bend: Vec2[] = arcRing([0, 0], 6, 0, 60, 24);
		const ring = ribbonRing(bend, 1.2);
		expect(ringArea(ring)).toBeCloseTo(polylineLength(bend) * 1.2, 0);
	});

	it('has nothing to say about a centerline of one point', () => {
		expect(ribbonRing([[1, 1]], 2)).toEqual([]);
	});

	it('is deterministic — same arguments, same ring', () => {
		expect(JSON.stringify(ribbonRing(line, 1.7))).toEqual(JSON.stringify(ribbonRing(line, 1.7)));
	});
});
