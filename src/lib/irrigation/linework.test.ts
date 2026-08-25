import { describe, expect, it } from 'vitest';
import { PIPE_CLASS_ORDER, TAPE_EMITTER_SPACING_M } from './components';
import type { PipeClass } from './components';
import {
	BURIED_DASH_M,
	HEAD_BODY_R_M,
	PIPE_CASING_M,
	PIPE_LEGEND_ROWS,
	PIPE_LINEWORK,
	PIPE_NOMINAL_OD_MM,
	PIPE_RENDER_SCALE,
	headNozzleEnd,
	pipeCoreWidthM,
	pipeLinework,
	pipeRunLabel,
	pipeWidthM,
	polylineLengthM,
	segmentPath,
	tapeTicks
} from './linework';

describe('width is data', () => {
	it('draws each class at its nominal OD times the one legibility constant', () => {
		expect(pipeWidthM('mainline')).toBe(0.125);
		expect(pipeWidthM('lateral-13mm')).toBe(0.065);
		expect(pipeWidthM('feeder-6mm')).toBe(0.03);
		expect(pipeWidthM('drip-tape')).toBe(0.08);
	});

	it('keeps the classes proportional when the constant changes', () => {
		const doubled = PIPE_CLASS_ORDER.map((cls) => pipeWidthM(cls, PIPE_RENDER_SCALE * 2));
		const single = PIPE_CLASS_ORDER.map((cls) => pipeWidthM(cls));
		for (let i = 0; i < doubled.length; i++) expect(doubled[i]).toBeCloseTo(single[i] * 2, 9);
	});

	it('reads every width off the nominal OD, so no class can drift on its own', () => {
		for (const cls of PIPE_CLASS_ORDER) {
			expect(pipeWidthM(cls)).toBeCloseTo((PIPE_NOMINAL_OD_MM[cls] / 1000) * PIPE_RENDER_SCALE, 9);
			expect(PIPE_LINEWORK[cls].widthM).toBe(pipeWidthM(cls));
		}
	});

	it('orders the classes coarsest to finest, mainline widest', () => {
		const widths = PIPE_CLASS_ORDER.map((cls) => pipeWidthM(cls));
		expect(Math.max(...widths)).toBe(pipeWidthM('mainline'));
		expect(Math.min(...widths)).toBe(pipeWidthM('feeder-6mm'));
	});

	it('refuses a class it does not know', () => {
		expect(() => pipeWidthM('garden-hose' as PipeClass)).toThrow(/unknown pipe class/);
		expect(() => pipeLinework('garden-hose' as PipeClass)).toThrow(/unknown pipe class/);
	});
});

describe('material linework', () => {
	it('dashes exactly the buried classes — the mainline and the sprinkler lateral', () => {
		const buried = new Set<PipeClass>(['mainline', 'lateral-19mm']);
		for (const cls of PIPE_CLASS_ORDER) {
			const line = PIPE_LINEWORK[cls];
			expect(line.buried).toBe(buried.has(cls));
			expect(line.dashArray === undefined).toBe(!line.buried);
		}
		expect(PIPE_LINEWORK.mainline.dashArray).toBe(`${BURIED_DASH_M[0]} ${BURIED_DASH_M[1]}`);
	});

	it('gives PVC an ink casing around an off-white core, and nothing else one', () => {
		expect(PIPE_LINEWORK.mainline.material).toBe('pvc');
		expect(PIPE_LINEWORK.mainline.casingStroke).toBe('var(--clay-ink)');
		expect(PIPE_LINEWORK.mainline.stroke).toBe('var(--clay-surface-raised)');
		expect(pipeCoreWidthM('mainline')).toBe(pipeWidthM('mainline') - 2 * PIPE_CASING_M);
		for (const cls of PIPE_CLASS_ORDER) {
			if (cls !== 'mainline') expect(PIPE_LINEWORK[cls].casingStroke).toBeUndefined();
		}
	});

	it('draws poly as a solid round-capped ink line', () => {
		const poly = PIPE_LINEWORK['lateral-13mm'];
		expect(poly.material).toBe('poly');
		expect(poly.stroke).toBe('var(--clay-ink)');
		expect(poly.cap).toBe('round');
		expect(poly.dashArray).toBeUndefined();
	});

	it('draws the feeder as a thin warm-gray hair, finer than the run it hangs off', () => {
		expect(PIPE_LINEWORK['feeder-6mm'].stroke).toBe('var(--clay-ink-soft)');
		expect(pipeWidthM('feeder-6mm')).toBeLessThan(pipeWidthM('lateral-13mm'));
	});

	it('ticks tape at the spacing its outlets are really at', () => {
		expect(PIPE_LINEWORK['drip-tape'].tickSpacingM).toBe(TAPE_EMITTER_SPACING_M);
		expect(PIPE_LINEWORK['drip-tape'].cap).toBe('butt');
	});

	it('never leans on hue alone — every class differs in width from every other', () => {
		const widths = PIPE_CLASS_ORDER.map((cls) => pipeWidthM(cls));
		expect(new Set(widths).size).toBe(PIPE_CLASS_ORDER.length);
	});
});

describe('words', () => {
	it('names a run the way the parts list prints it', () => {
		expect(pipeRunLabel('lateral-13mm', 6.24)).toBe('13 mm poly — 6.2 m run');
		expect(pipeRunLabel('mainline', 12)).toBe('25 mm PVC — 12.0 m run');
		expect(pipeRunLabel('drip-tape', 17.7)).toBe('16 mm drip tape — 17.7 m run');
	});

	it('gives the legend a plain-words row per class, in pipe order', () => {
		expect(PIPE_LEGEND_ROWS.map((row) => row.cls)).toEqual([...PIPE_CLASS_ORDER]);
		expect(PIPE_LEGEND_ROWS[0].words).toBe('25 mm PVC, buried (dashed)');
		expect(PIPE_LEGEND_ROWS[1].words).toBe('19 mm poly, buried (dashed)');
		expect(PIPE_LEGEND_ROWS[2].words).toBe('13 mm poly, on the surface');
		expect(PIPE_LEGEND_ROWS[4].words).toBe('16 mm drip tape, on the surface');
	});
});

describe('geometry', () => {
	it('writes one straight segment as path data', () => {
		expect(segmentPath([1, 2], [3, 4.5])).toBe('M 1 2 L 3 4.5');
	});

	it('measures a run along its corners, not across them', () => {
		expect(polylineLengthM([])).toBe(0);
		expect(polylineLengthM([[1, 1]])).toBe(0);
		expect(
			polylineLengthM([
				[0, 0],
				[3, 0],
				[3, 4]
			])
		).toBeCloseTo(7, 9);
	});

	it('puts a tick at every outlet along a run, square across the band', () => {
		const ticks = tapeTicks([0, 0], [3, 0]);
		expect(ticks).toHaveLength(11); // 0 m through 3 m at 0.3 m
		// Square across a run that goes east: the tick runs north–south.
		const [a, b] = ticks[1];
		expect(a[0]).toBeCloseTo(0.3, 9);
		expect(b[0]).toBeCloseTo(0.3, 9);
		expect(b[1] - a[1]).toBeCloseTo(2 * 0.075, 9);
	});

	it('centers each tick on the band and steps along the run', () => {
		const ticks = tapeTicks([0, 0], [0, 1], 0.5, 0.1);
		expect(ticks).toHaveLength(3);
		const mid = (t: [[number, number], [number, number]]): number => (t[0][1] + t[1][1]) / 2;
		expect(ticks.map((t) => mid(t as [[number, number], [number, number]]))).toEqual([0, 0.5, 1]);
	});

	it('has no ticks for a run of no length', () => {
		expect(tapeTicks([2, 2], [2, 2])).toEqual([]);
	});
});

describe('head glyphs', () => {
	it('points the nozzle tick down the middle of the arc, clockwise on screen', () => {
		// A quarter throwing from due east round to due south: middle is 45°.
		const end = headNozzleEnd([0, 0], 0, 90, 1);
		expect(end[0]).toBeCloseTo(Math.SQRT1_2, 6);
		expect(end[1]).toBeCloseTo(Math.SQRT1_2, 6);
	});

	it('reaches past the body it leaves', () => {
		expect(headNozzleEnd([0, 0], 0, 0)[0]).toBeGreaterThan(HEAD_BODY_R_M);
	});
});
