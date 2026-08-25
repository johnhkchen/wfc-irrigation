import { describe, expect, it } from 'vitest';
import { ringArea } from '../geometry';
import type { Plot, Yard } from '../types';
import { DEFAULT_SUPPLY_LPM, ingestSvg, type SvgIngestResult } from './svg';

/** A yard drawn the way we expect one to arrive: legend fills, a marked tap. */
function yardSvg(rootAttrs = ''): string {
	return `<?xml version="1.0"?>
<svg xmlns="http://www.w3.org/2000/svg" id="back-yard" viewBox="0 0 30 20"${rootAttrs}>
	<rect x="1" y="1" width="10" height="6" fill="#4CAF50" />
	<rect x="15" y="2" width="8" height="5" fill="#4caf50" />
	<rect x="2" y="12" width="6" height="6" fill="#9e9e9e" />
	<circle cx="4" cy="10" r="0.3" data-poc="yes" fill="#ff0000" />
</svg>`;
}

/** Unwrap a result we expect to be good, so tests read as yard assertions. */
function yardOf(result: SvgIngestResult): Yard {
	if (!result.ok) throw new Error(`expected ok, got ${result.error.code}: ${result.error.message}`);
	return result.yard;
}

function plot(yard: Yard, kind: Plot['kind'], nth = 0): Plot {
	return yard.plots.filter((p) => p.kind === kind)[nth];
}

/** ±1% of the drawn rectangle. */
function expectArea(ring: Plot['ring'], expected: number) {
	expect(Math.abs(ringArea(ring) - expected) / expected).toBeLessThanOrEqual(0.01);
}

describe('ingestSvg — a drawn yard', () => {
	it('round-trips plots, kinds, areas and the marked tap', () => {
		const result = ingestSvg(yardSvg());
		const yard = yardOf(result);

		expect(yard.size).toEqual([30, 20]);
		expect(yard.plots).toHaveLength(3);
		expect(yard.plots.map((p) => p.kind)).toEqual(['lawn', 'lawn', 'structure']);

		expectArea(plot(yard, 'lawn', 0).ring, 10 * 6);
		expectArea(plot(yard, 'lawn', 1).ring, 8 * 5);
		expectArea(plot(yard, 'structure').ring, 6 * 6);

		expect(yard.poc[0]).toBeCloseTo(4, 6);
		expect(yard.poc[1]).toBeCloseTo(10, 6);
		expect(yard.id).toBe('back-yard');
	});

	it('follows the marker when the tap has been moved and the drawing written back', () => {
		// The same drawing with data-poc moved onto the house's north-west
		// corner: a re-import has to respect where the tap was left, not where
		// it first was.
		const moved = yardSvg().replace('cx="4" cy="10"', 'cx="2" cy="12"');
		const yard = yardOf(ingestSvg(moved));

		expect(yard.poc[0]).toBeCloseTo(2, 6);
		expect(yard.poc[1]).toBeCloseTo(12, 6);
	});

	it('notes the flow and soil it had to assume', () => {
		const result = ingestSvg(yardSvg());
		if (!result.ok) throw new Error(result.error.message);
		expect(result.yard.supplyLpm).toBe(DEFAULT_SUPPLY_LPM);
		expect(result.yard.soil).toBe('loam');
		expect(result.notes.some((n) => n.includes('liters/minute'))).toBe(true);
		expect(result.notes.some((n) => n.includes('loam'))).toBe(true);
	});

	it('scales everything by data-meters-per-unit', () => {
		const yard = yardOf(ingestSvg(yardSvg(' data-meters-per-unit="0.5"')));

		expect(yard.size).toEqual([15, 10]);
		expectArea(plot(yard, 'lawn', 0).ring, 10 * 6 * 0.25);
		expectArea(plot(yard, 'lawn', 1).ring, 8 * 5 * 0.25);
		expectArea(plot(yard, 'structure').ring, 6 * 6 * 0.25);
		expect(yard.poc[0]).toBeCloseTo(2, 6);
		expect(yard.poc[1]).toBeCloseTo(5, 6);
	});

	it('shifts a viewBox that does not start at the origin into [0,w]x[0,h]', () => {
		const yard = yardOf(
			ingestSvg(
				`<svg viewBox="10 5 20 20"><rect x="12" y="7" width="4" height="2" fill="#8d6e63"/></svg>`
			)
		);
		expect(yard.size).toEqual([20, 20]);
		expect(plot(yard, 'bed').ring[0]).toEqual([2, 2]);
	});

	it('reads data-kind over the fill legend', () => {
		const yard = yardOf(
			ingestSvg(
				`<svg viewBox="0 0 10 10"><rect x="0" y="0" width="4" height="4" fill="#4caf50" data-kind="paving"/></svg>`
			)
		);
		expect(yard.plots[0].kind).toBe('paving');
	});

	it('skips a shape with no kind and says so', () => {
		const result = ingestSvg(
			`<svg viewBox="0 0 10 10"><rect x="0" y="0" width="4" height="4" fill="#4caf50"/><rect x="5" y="5" width="1" height="1" fill="#123456"/></svg>`
		);
		if (!result.ok) throw new Error(result.error.message);
		expect(result.yard.plots).toHaveLength(1);
		expect(result.notes).toContain('skipped a shape with no kind');
	});
});

describe('ingestSvg — shapes', () => {
	it('reads an absolute M/L/Z path as a ring with no repeated closing vertex', () => {
		const yard = yardOf(
			ingestSvg(`<svg viewBox="0 0 10 10"><path d="M 0 0 L 4 0 L 4 3 Z" fill="#8d6e63"/></svg>`)
		);
		const ring = yard.plots[0].ring;
		expect(ring).toEqual([
			[0, 0],
			[4, 0],
			[4, 3]
		]);
		expect(ringArea(ring)).toBeCloseTo(6, 6);
	});

	it('approximates a circle as a 16-vertex ring', () => {
		const yard = yardOf(
			ingestSvg(`<svg viewBox="0 0 10 10"><circle cx="5" cy="5" r="2" fill="#2e7d32"/></svg>`)
		);
		expect(yard.plots[0].ring).toHaveLength(16);
		// A regular 16-gon inscribed in r=2: (1/2) n r^2 sin(2pi/n) — ~97% of the circle.
		expect(ringArea(yard.plots[0].ring)).toBeCloseTo(0.5 * 16 * 4 * Math.sin(Math.PI / 8), 6);
	});

	it('reads a polygon and drops its repeated closing vertex', () => {
		const yard = yardOf(
			ingestSvg(`<svg viewBox="0 0 10 10"><polygon points="0,0 4,0 4,3 0,0" fill="#bdbdbd"/></svg>`)
		);
		expect(yard.plots[0].ring).toHaveLength(3);
	});
});

describe('ingestSvg — guessing the tap', () => {
	it('picks the structure vertex nearest the property edge', () => {
		const result = ingestSvg(
			`<svg viewBox="0 0 20 20"><rect x="1" y="4" width="6" height="6" fill="#9e9e9e"/><rect x="10" y="10" width="5" height="5" fill="#4caf50"/></svg>`
		);
		if (!result.ok) throw new Error(result.error.message);
		expect(result.yard.poc).toEqual([1, 4]);
		expect(result.notes.some((n) => n.includes('guessed the tap'))).toBe(true);
	});

	it('falls back to the middle of the yard when nothing is a building', () => {
		const result = ingestSvg(
			`<svg viewBox="0 0 20 10"><rect x="1" y="1" width="4" height="4" fill="#4caf50"/></svg>`
		);
		if (!result.ok) throw new Error(result.error.message);
		expect(result.yard.poc).toEqual([10, 5]);
		expect(result.notes.some((n) => n.includes('guessed the tap'))).toBe(true);
	});
});

describe('ingestSvg — malformed input', () => {
	const cases: Array<[string, string, string]> = [
		['plain text is not a drawing', 'hello, this is not a drawing at all', 'not-svg'],
		['a drawing with no viewBox', `<svg width="30"><rect fill="#4caf50"/></svg>`, 'no-viewbox'],
		[
			'a path with a curve command',
			`<svg viewBox="0 0 10 10"><path d="M 0 0 C 1 1 2 2 3 3 Z" fill="#4caf50"/></svg>`,
			'bad-shape'
		],
		[
			'a relative path command',
			`<svg viewBox="0 0 10 10"><path d="M 0 0 l 4 0 Z" fill="#4caf50"/></svg>`,
			'bad-shape'
		],
		[
			'nothing the legend recognizes',
			`<svg viewBox="0 0 10 10"><rect x="0" y="0" width="2" height="2" fill="#ff00ff"/></svg>`,
			'no-plots'
		],
		['an empty string', '', 'not-svg']
	];

	for (const [name, input, code] of cases) {
		it(`${name} → ${code}, without throwing`, () => {
			expect(() => ingestSvg(input)).not.toThrow();
			const result = ingestSvg(input);
			expect(result.ok).toBe(false);
			if (result.ok) return;
			expect(result.error.code).toBe(code);
			expect(result.error.message.length).toBeGreaterThan(0);
		});
	}

	it('names the path command it cannot read', () => {
		const result = ingestSvg(
			`<svg viewBox="0 0 10 10"><path d="M 0 0 C 1 1 2 2 3 3 Z" fill="#4caf50"/></svg>`
		);
		if (result.ok) throw new Error('expected a bad-shape error');
		expect(result.error.message).toContain('"C"');
	});
});

describe('ingestSvg — keep-outs', () => {
	const drawing = `<svg viewBox="0 0 30 20" id="y">
	<rect x="1" y="1" width="10" height="6" fill="#4caf50" id="deck-lawn" data-keep-out="true" />
	<rect x="15" y="2" width="8" height="5" fill="#4caf50" id="plain-lawn" />
	<rect x="2" y="12" width="6" height="6" fill="#bdbdbd" id="drive" data-keep-out="false" />
	<rect x="20" y="12" width="4" height="4" data-keep-out="" id="septic" />
</svg>`;

	it('flags the plot that says so and leaves the others alone', () => {
		const yard = yardOf(ingestSvg(drawing));
		const byId = new Map(yard.plots.map((p) => [p.id, p]));
		expect(byId.get('deck-lawn')!.keepOut).toBe(true);
		expect(byId.get('plain-lawn')!.keepOut).toBeUndefined();
		// The flag only ever adds: "false" on paving does not become a permit,
		// it simply leaves no flag on a plot that is un-diggable by kind.
		expect(byId.get('drive')!.keepOut).toBeUndefined();
	});

	it('keeps a marked shape with no kind as a standalone keep-out area', () => {
		const result = ingestSvg(drawing);
		const yard = yardOf(result);
		expect(yard.plots.map((p) => p.id)).toEqual(['deck-lawn', 'plain-lawn', 'drive']);
		expect(yard.keepOuts).toHaveLength(1);
		expectArea(yard.keepOuts![0], 4 * 4);
		// It was kept, not skipped.
		if (!result.ok) throw new Error(result.error.message);
		expect(result.notes.some((n) => n.includes('no kind'))).toBe(false);
	});

	it('leaves keepOuts off a drawing that marks nothing', () => {
		expect(yardOf(ingestSvg(yardSvg())).keepOuts).toBeUndefined();
	});
});
