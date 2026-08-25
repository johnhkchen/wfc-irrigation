import { describe, expect, it } from 'vitest';
import { dayTicks, momentLabel, moisturePct } from './heatmap.ts';

describe('moisturePct', () => {
	it('reads stored water as a share of a full bucket', () => {
		expect(moisturePct(30, 60)).toBe(50);
		expect(moisturePct(60, 60)).toBe(100);
		expect(moisturePct(0, 60)).toBe(0);
	});

	it('lets a still-draining cell read above full', () => {
		expect(moisturePct(72, 60)).toBeCloseTo(120, 6);
	});

	it('is NaN wherever there is no bucket', () => {
		expect(moisturePct(NaN, 60)).toBeNaN();
		expect(moisturePct(10, NaN)).toBeNaN();
		expect(moisturePct(10, 0)).toBeNaN();
	});
});

describe('momentLabel', () => {
	it('names the day and the time of day, never a frame number', () => {
		expect(momentLabel(0)).toBe('Monday, before dawn');
		expect(momentLabel(1)).toBe('Monday, morning');
		expect(momentLabel(2)).toBe('Monday, midafternoon');
		expect(momentLabel(3)).toBe('Monday, evening');
		expect(momentLabel(12)).toBe('Thursday, before dawn');
	});

	it('marks the second week so the halves never read the same', () => {
		expect(momentLabel(28)).toBe('next Monday, before dawn');
		expect(momentLabel(40)).toBe('next Thursday, before dawn');
	});

	it('follows the step size it is given', () => {
		expect(momentLabel(1, 12)).toBe('Monday, midafternoon');
		expect(momentLabel(2, 12)).toBe('Tuesday, before dawn');
	});

	it('never emits jargon', () => {
		for (let f = 0; f < 56; f++) {
			expect(momentLabel(f)).not.toMatch(/frame|t\+|\d/i);
		}
	});
});

describe('dayTicks', () => {
	it('gives one tick per day, Mon through Sun twice over a fortnight', () => {
		const ticks = dayTicks(56);
		expect(ticks).toHaveLength(14);
		expect(ticks.map((t) => t.label)).toEqual([
			'Mon',
			'Tue',
			'Wed',
			'Thu',
			'Fri',
			'Sat',
			'Sun',
			'Mon',
			'Tue',
			'Wed',
			'Thu',
			'Fri',
			'Sat',
			'Sun'
		]);
		expect(ticks.map((t) => t.frame)).toEqual([
			0, 4, 8, 12, 16, 20, 24, 28, 32, 36, 40, 44, 48, 52
		]);
	});

	it('lands each tick on the frame that day starts at', () => {
		for (const tick of dayTicks(56)) {
			expect(momentLabel(tick.frame)).toContain('before dawn');
		}
	});

	it('has nothing to show for an empty series', () => {
		expect(dayTicks(0)).toEqual([]);
	});
});
