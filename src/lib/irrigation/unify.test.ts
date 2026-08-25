import { describe, expect, it } from 'vitest';
import { ADJACENCY_M, mergeZones, suggestZoneMerges } from './unify';
import type { MergeSuggestion } from './unify';
import { WIRE_SLACK_M } from './electrical';
import { dist, rectRing } from './geometry';
import type { Hydrozone, Plot, Yard } from './types';

/**
 * A flat 24 x 16 m lot with two lawns 1.5 m apart across a side path, two beds
 * 1 m apart down the east fence, and a lawn well away from everything. Every
 * shape is a rectangle so the distances in the assertions are readable.
 */
const plots: Plot[] = [
	{ id: 'lawn-w', name: 'Front lawn', kind: 'lawn', ring: rectRing(1, 1, 8, 6) },
	{ id: 'lawn-e', name: 'Back lawn', kind: 'lawn', ring: rectRing(10.5, 1, 8, 6) },
	{ id: 'far-lawn', name: 'Corner lawn', kind: 'lawn', ring: rectRing(1, 12, 6, 3) },
	{ id: 'bed-n', name: 'North bed', kind: 'bed', ring: rectRing(21, 1, 2, 5) },
	{ id: 'bed-s', name: 'South bed', kind: 'bed', ring: rectRing(21, 7, 2, 5) },
	{ id: 'well', name: 'Olive', kind: 'tree-well', ring: rectRing(12, 9, 1.6, 1.6) }
];

const yard: Yard = {
	id: 'test-yard',
	name: 'Test yard',
	size: [24, 16],
	plots,
	poc: [12, 8],
	supplyLpm: 30,
	soil: 'loam'
};

const plotById = new Map(plots.map((p) => [p.id, p]));

const zone = (over: Partial<Hydrozone> & Pick<Hydrozone, 'id' | 'plotIds'>): Hydrozone => ({
	name: over.id,
	method: 'spray',
	regimen: { minutes: 15, runsPerWeek: 3 },
	...over
});

/** The two lawns a stride apart — the pair this module exists to notice. */
const twoLawns: Hydrozone[] = [
	zone({ id: 'z-w', name: 'Front lawn', plotIds: ['lawn-w'] }),
	zone({ id: 'z-e', name: 'Back lawn', plotIds: ['lawn-e'] })
];

/** How far the nearest corner of a zone's ground sits from the tap. */
const nearestM = (plotId: string): number =>
	Math.min(...plotById.get(plotId)!.ring.map((v) => dist(v, yard.poc)));

/** Every plot any zone waters, deduplicated. */
const coverage = (zones: Hydrozone[]): Set<string> => new Set(zones.flatMap((z) => z.plotIds));

describe('suggestZoneMerges', () => {
	it('suggests uniting two adjacent lawn zones on the same tier, once', () => {
		const suggestions = suggestZoneMerges(twoLawns, yard);
		expect(suggestions).toHaveLength(1);
		expect(suggestions[0].zoneIds).toEqual(['z-w', 'z-e']);
		expect(suggestions[0].method).toBe('spray');
		expect(suggestions[0].valvesSaved).toBe(1);
		expect(suggestions[0].solenoidsSaved).toBe(1);
	});

	it('says what the merge saves, in plain words and in meters of wire', () => {
		const [suggestion] = suggestZoneMerges(twoLawns, yard);
		const wireM = nearestM('lawn-e') + WIRE_SLACK_M;
		expect(suggestion.wireSavedM).toBeCloseTo(wireM, 6);
		expect(suggestion.rationale).toBe(
			`Front lawn and Back lawn want the same water — one valve group saves a valve, ` +
				`a solenoid, and ~${Math.round(wireM)} m of wire.`
		);
	});

	it('leaves zones on different methods alone', () => {
		const zones = [twoLawns[0], { ...twoLawns[1], method: 'drip' as const }];
		expect(suggestZoneMerges(zones, yard)).toEqual([]);
	});

	it('leaves zones on different tiers alone', () => {
		// A lawn wants 30 mm/week and a bed 15 — twice the tier apart.
		const zones = [
			zone({ id: 'z-lawn', plotIds: ['lawn-e'] }),
			zone({ id: 'z-bed', plotIds: ['bed-n'] })
		];
		expect(suggestZoneMerges(zones, yard)).toEqual([]);
	});

	it('never unites a dry-down zone with a steady-moisture one', () => {
		const both = [
			zone({ id: 'z-bed-n', method: 'drip', plotIds: ['bed-n'] }),
			zone({ id: 'z-bed-s', method: 'drip', plotIds: ['bed-s'] })
		];
		// Same method, same target, 1 m apart: on the numbers alone they unite.
		expect(suggestZoneMerges(both, yard)).toHaveLength(1);

		const natives = [both[0], { ...both[1], lowWater: true }];
		expect(suggestZoneMerges(natives, yard)).toEqual([]);
	});

	it('leaves zones that are not neighbors alone', () => {
		const zones = [
			zone({ id: 'z-e', plotIds: ['lawn-e'] }),
			zone({ id: 'z-far', plotIds: ['far-lawn'] })
		];
		const gapM = 12 - 7; // corner lawn starts 5 m below the others' south edge
		expect(gapM).toBeGreaterThan(ADJACENCY_M);
		expect(suggestZoneMerges(zones, yard)).toEqual([]);
	});

	it('ignores zones with no ground of their own', () => {
		const zones = [...twoLawns, zone({ id: 'z-empty', plotIds: [] })];
		const suggestions = suggestZoneMerges(zones, yard);
		expect(suggestions).toHaveLength(1);
		expect(suggestions[0].zoneIds).not.toContain('z-empty');
	});

	it('keeps a neighbor on another tier out of the pair', () => {
		const zones = [...twoLawns, zone({ id: 'z-mid', name: 'Middle lawn', plotIds: ['well'] })];
		// The tree well wants 25 mm/week against the lawns' 30 — outside the 10%
		// tier, so the well stands apart and the lawns still pair up.
		const suggestions = suggestZoneMerges(zones, yard);
		expect(suggestions).toHaveLength(1);
		expect(suggestions[0].zoneIds).toEqual(['z-w', 'z-e']);
	});
});

describe('mergeZones', () => {
	const zones: Hydrozone[] = [
		zone({ id: 'z-w', name: 'Front lawn', plotIds: ['lawn-w'] }),
		zone({
			id: 'z-e',
			name: 'Back lawn',
			plotIds: ['lawn-e'],
			regimen: { minutes: 20, runsPerWeek: 3 }
		}),
		zone({ id: 'z-far', name: 'Corner lawn', plotIds: ['far-lawn'] })
	];
	const [suggestion] = suggestZoneMerges(zones, yard);
	const after = mergeZones(zones, suggestion);

	it('keeps the first zone, its id and its plot coverage', () => {
		expect(after.map((z) => z.id)).toEqual(['z-w', 'z-far']);
		expect(after[0].name).toBe('Front lawn');
		expect(after[0].plotIds).toEqual(['lawn-w', 'lawn-e']);
		expect(coverage(after)).toEqual(coverage(zones));
	});

	it('keeps the longer regimen', () => {
		expect(after[0].regimen).toEqual({ minutes: 20, runsPerWeek: 3 });
	});

	it('leaves every zone one valve group of distinct, real plots', () => {
		const seen = new Set<string>();
		for (const z of after) {
			expect(new Set(z.plotIds).size).toBe(z.plotIds.length);
			for (const id of z.plotIds) {
				expect(plotById.has(id)).toBe(true);
				expect(seen.has(id)).toBe(false);
				seen.add(id);
			}
		}
		expect(new Set(after.map((z) => z.id)).size).toBe(after.length);
	});

	it('has nothing more to suggest afterwards', () => {
		expect(suggestZoneMerges(after, yard)).toEqual([]);
	});

	it('shrugs off a suggestion whose zones are already gone', () => {
		const stale: MergeSuggestion = { ...suggestion, zoneIds: ['z-w', 'z-gone'] };
		expect(mergeZones(after, stale)).toBe(after);
	});
});
