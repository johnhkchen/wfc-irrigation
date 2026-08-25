import { describe, expect, it } from 'vitest';
import { diggableMask, isDiggable, plotIsKeepOut } from './keep-out';
import { rectRing } from './geometry';
import type { GridSpec, Plot, Yard } from './types';

const yardOf = (plots: Plot[], keepOuts?: Yard['keepOuts']): Yard => {
	const yard: Yard = {
		id: 'y',
		name: 'Y',
		size: [10, 10],
		plots,
		poc: [0.2, 0.2],
		supplyLpm: 30,
		soil: 'loam'
	};
	if (keepOuts) yard.keepOuts = keepOuts;
	return yard;
};

const plot = (id: string, kind: Plot['kind'], keepOut?: boolean): Plot => {
	const p: Plot = { id, name: id, kind, ring: rectRing(2, 2, 4, 4) };
	if (keepOut !== undefined) p.keepOut = keepOut;
	return p;
};

describe('plotIsKeepOut', () => {
	it('keeps the old kind defaults: hard standing is off limits, ground is not', () => {
		expect(plotIsKeepOut(plot('house', 'structure'))).toBe(true);
		expect(plotIsKeepOut(plot('walk', 'paving'))).toBe(true);
		expect(plotIsKeepOut(plot('lawn', 'lawn'))).toBe(false);
		expect(plotIsKeepOut(plot('bed', 'bed'))).toBe(false);
		expect(plotIsKeepOut(plot('tree', 'tree-well'))).toBe(false);
	});

	it('takes the flag on any kind, including ones that dig fine by default', () => {
		expect(plotIsKeepOut(plot('future-pool', 'lawn', true))).toBe(true);
		expect(plotIsKeepOut(plot('deck', 'paving', true))).toBe(true);
	});

	it('does not let the flag un-forbid hard standing', () => {
		// keepOut is a veto that only ever adds: `false` on paving is not a
		// permit to trench the driveway.
		expect(plotIsKeepOut(plot('drive', 'paving', false))).toBe(true);
	});
});

describe('isDiggable', () => {
	it('is true on open ground and false inside a structure', () => {
		const yard = yardOf([plot('house', 'structure')]);
		expect(isDiggable([0.5, 0.5], yard)).toBe(true);
		expect(isDiggable([4, 4], yard)).toBe(false);
	});

	it('forbids a flagged plot of a kind that would otherwise dig fine', () => {
		const open = yardOf([plot('lawn', 'lawn')]);
		const flagged = yardOf([plot('lawn', 'lawn', true)]);
		expect(isDiggable([4, 4], open)).toBe(true);
		expect(isDiggable([4, 4], flagged)).toBe(false);
	});

	it('forbids a standalone keep-out that belongs to no plot', () => {
		const yard = yardOf([plot('lawn', 'lawn')], [rectRing(7, 7, 2, 2)]);
		expect(isDiggable([8, 8], yard)).toBe(false);
		expect(isDiggable([6.5, 8], yard)).toBe(true);
	});

	it('needs only one veto: overlapping keep-outs still read as off limits', () => {
		const yard = yardOf([plot('lawn', 'lawn', true)], [rectRing(2, 2, 4, 4)]);
		expect(isDiggable([4, 4], yard)).toBe(false);
	});
});

describe('diggableMask', () => {
	const grid: GridSpec = { origin: [0, 0], cellM: 1, cols: 10, rows: 10 };

	it('samples cell centers, row-major, 1 where a pipe may go', () => {
		const yard = yardOf([plot('house', 'structure')]);
		const mask = diggableMask(grid, yard);
		expect(mask.length).toBe(100);
		// The 4x4 m house at (2,2) covers the centers of cells (2..5, 2..5).
		let blocked = 0;
		for (let r = 0; r < 10; r++)
			for (let c = 0; c < 10; c++) {
				const inHouse = c >= 2 && c <= 5 && r >= 2 && r <= 5;
				expect(mask[r * 10 + c], `cell (${c},${r})`).toBe(inHouse ? 0 : 1);
				if (!mask[r * 10 + c]) blocked++;
			}
		expect(blocked).toBe(16);
	});

	it('agrees with isDiggable at every cell center, offset grids included', () => {
		const yard = yardOf([plot('deck', 'lawn', true)], [rectRing(7, 7, 2, 2)]);
		const offset: GridSpec = { origin: [0.25, -0.5], cellM: 0.5, cols: 12, rows: 12 };
		const mask = diggableMask(offset, yard);
		for (let r = 0; r < offset.rows; r++)
			for (let c = 0; c < offset.cols; c++) {
				const p: [number, number] = [
					offset.origin[0] + (c + 0.5) * offset.cellM,
					offset.origin[1] + (r + 0.5) * offset.cellM
				];
				expect(mask[r * offset.cols + c] === 1, `cell (${c},${r})`).toBe(isDiggable(p, yard));
			}
	});

	it('is all ones for a yard with nothing off limits', () => {
		const mask = diggableMask(grid, yardOf([plot('lawn', 'lawn')]));
		expect(mask.every((v) => v === 1)).toBe(true);
	});
});
