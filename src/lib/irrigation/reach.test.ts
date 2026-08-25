import { describe, expect, it } from 'vitest';
import { rectRing } from './geometry';
import { plotReach, reachField, reachGrid, reachableMask, unroutablePlots } from './reach';
import type { Plot, Ring, Yard } from './types';

/** A 10 x 10 m yard with the tap in the north-west corner. */
const yardOf = (plots: Plot[], keepOuts?: Ring[]): Yard => {
	const yard: Yard = {
		id: 'y',
		name: 'Y',
		size: [10, 10],
		plots,
		poc: [0.25, 0.25],
		supplyLpm: 30,
		soil: 'loam'
	};
	if (keepOuts) yard.keepOuts = keepOuts;
	return yard;
};

const bed = (id: string, ring: Ring, keepOut?: boolean): Plot => {
	const p: Plot = { id, name: id, kind: 'bed', ring };
	if (keepOut !== undefined) p.keepOut = keepOut;
	return p;
};

/**
 * A wall right across the yard, from the west edge to the east edge, at y = 5.
 * Everything south of it is cut off from a tap in the north.
 */
const WALL: Ring = rectRing(0, 5, 10, 1);

describe('reachableMask', () => {
	it('floods the whole of an empty yard', () => {
		const yard = yardOf([]);
		const grid = reachGrid(yard);
		const reached = reachableMask(yard, grid);
		expect(reached.every((v) => v === 1)).toBe(true);
	});

	it('stops at a keep-out and does not reach past it', () => {
		const yard = yardOf([], [WALL]);
		const grid = reachGrid(yard);
		const reached = reachableMask(yard, grid);
		const at = (x: number, y: number): number =>
			reached[Math.floor(y / grid.cellM) * grid.cols + Math.floor(x / grid.cellM)];
		expect(at(9.5, 4.5)).toBe(1); // north of the wall
		expect(at(5, 5.5)).toBe(0); // the wall itself
		expect(at(5, 9.5)).toBe(0); // south of it, walled off
	});

	it('leaves a way round when the wall does not reach the east edge', () => {
		const yard = yardOf([], [rectRing(0, 5, 9, 1)]);
		const grid = reachGrid(yard);
		const reached = reachableMask(yard, grid);
		expect(reached[Math.floor(9.5 / grid.cellM) * grid.cols + Math.floor(5 / grid.cellM)]).toBe(1);
	});

	it('starts from the tap even when the tap sits on ground nobody may dig', () => {
		// The spigot is on the house wall — normal, and not a reason to give up.
		const yard = yardOf([bed('house', rectRing(0, 0, 2, 2), true)]);
		yard.poc = [1.9, 1.9]; // on the house wall, inside its ring
		const reached = reachableMask(yard);
		expect(reached.some((v) => v === 1)).toBe(true);
		const grid = reachGrid(yard);
		expect(reached[Math.floor(8 / grid.cellM) * grid.cols + Math.floor(8 / grid.cellM)]).toBe(1);
	});
});

describe('plotReach', () => {
	it('calls open ground routable', () => {
		const plot = bed('far', rectRing(7, 7, 2, 2));
		const yard = yardOf([plot]);
		expect(plotReach(plot, reachField(yard))).toBe('ok');
	});

	it('calls a plot walled off from the tap blocked', () => {
		const plot = bed('far', rectRing(7, 7, 2, 2));
		const yard = yardOf([plot], [WALL]);
		expect(plotReach(plot, reachField(yard))).toBe('blocked');
	});

	it('calls a plot that is itself keep-out no-ground', () => {
		const plot = bed('deck', rectRing(7, 7, 2, 2), true);
		const yard = yardOf([plot]);
		expect(plotReach(plot, reachField(yard))).toBe('no-ground');
	});

	it('answers for a plot too small to hold a cell center', () => {
		// A 0.2 m ring pinned between sample points still gets a verdict.
		const tiny = bed('sprig', rectRing(7.4, 7.4, 0.2, 0.2));
		expect(plotReach(tiny, reachField(yardOf([tiny])))).toBe('ok');
		expect(plotReach(tiny, reachField(yardOf([tiny], [WALL])))).toBe('blocked');
	});
});

describe('unroutablePlots', () => {
	it('names nothing when every plot can be reached', () => {
		const plots = [bed('a', rectRing(1, 1, 2, 2)), bed('b', rectRing(7, 7, 2, 2))];
		expect(unroutablePlots(yardOf(plots), plots)).toEqual([]);
	});

	it('names the stuck plots and says which way they are stuck', () => {
		const near = bed('near', rectRing(1, 1, 2, 2));
		const far = bed('far', rectRing(7, 7, 2, 2));
		const deck = bed('deck', rectRing(1, 3, 2, 1), true);
		const plots = [near, far, deck];
		const stuck = unroutablePlots(yardOf(plots, [WALL]), plots);
		expect(stuck.map((s) => [s.plot.id, s.why])).toEqual([
			['far', 'blocked'],
			['deck', 'no-ground']
		]);
	});

	it('frees a blocked plot again once the keep-out goes', () => {
		const far = bed('far', rectRing(7, 7, 2, 2));
		expect(unroutablePlots(yardOf([far], [WALL]), [far])).toHaveLength(1);
		expect(unroutablePlots(yardOf([far]), [far])).toEqual([]);
	});
});
