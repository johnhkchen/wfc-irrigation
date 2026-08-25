/**
 * The hilly property: a 20 x 14 m backyard that falls away from the house.
 *
 * Contours run east-west, so elevation depends only on y: a near-flat bench at
 * the top of the lot (where the house and the hose bib are), a bank across the
 * middle, and a second near-flat bench at the bottom. Total fall is 3.2 m.
 *
 * The bank is steeper than a gentle 12 degrees, and it has to be: 3.2 m of
 * fall inside 14 m of yard averages ~13 degrees over the WHOLE lot, so once
 * the two benches are held to 1.5 degrees the bank must carry nearly all of
 * it — about 23 degrees here, a normal cut bank in a sloping backyard.
 *
 * Coordinates in meters, y down (see types.ts). North = top of screen.
 */
import type { Hydrozone, Plot, Vec2, Yard } from '../types';
import { circleRing, rectRing } from '../geometry';
import { makeTerrain } from '../terrain';

const YARD: Vec2 = [20, 14];

/** Slope of the two benches, meters of fall per meter of y (1.5 degrees). */
const BENCH_FALL_PER_M = Math.tan((1.5 * Math.PI) / 180);
/** Where the mid-yard bank starts and ends, in y. */
const BANK_TOP_Y = 3.5;
const BANK_BOTTOM_Y = 10.5;
/** Fall from the top edge of the lot to the bottom edge, meters. */
const TOTAL_FALL_M = 3.2;
/** Elevation at the top edge, meters above a local datum. */
const TOP_ELEVATION_M = 3.2;

/** What the bank alone drops, once the benches have taken their share. */
const BANK_FALL_M = TOTAL_FALL_M - BENCH_FALL_PER_M * YARD[1];

const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);

/** Ground height as a function of y only — contours run east-west. */
const elevationOf = ([, y]: Vec2): number =>
	TOP_ELEVATION_M -
	BENCH_FALL_PER_M * y -
	BANK_FALL_M * clamp01((y - BANK_TOP_Y) / (BANK_BOTTOM_Y - BANK_TOP_Y));

const terrain = makeTerrain({ origin: [0, 0], cellM: 0.5, cols: 40, rows: 28 }, elevationOf);

const plots: Plot[] = [
	// Upper bench: the flat strip of lawn right off the back door.
	{ id: 'upper-lawn', name: 'Upper lawn', kind: 'lawn', ring: rectRing(2.6, 0.5, 16.8, 2.6) },

	// The long bed down the west fence — it starts on the upper bench, crosses
	// the whole bank, and finishes on the lower bench.
	{ id: 'west-bed', name: 'West bed', kind: 'bed', ring: rectRing(0.4, 0.5, 1.5, 13) },

	// Lower bench: the flat bed at the bottom of the lot.
	{ id: 'lower-bed', name: 'Lower bed', kind: 'bed', ring: rectRing(4, 11.2, 12, 2.2) },

	// Three shrubs holding the bank together (1.2 m wells).
	{
		id: 'shrub-1',
		name: 'Shrub (top of bank)',
		kind: 'tree-well',
		ring: circleRing([5, 5.2], 0.6)
	},
	{ id: 'shrub-2', name: 'Shrub (bank)', kind: 'tree-well', ring: circleRing([10, 7], 0.6) },
	{
		id: 'shrub-3',
		name: 'Shrub (foot of bank)',
		kind: 'tree-well',
		ring: circleRing([15, 8.8], 0.6)
	}
];

export const hillyYard: Yard = {
	id: 'hilly-yard',
	name: 'Hilly yard',
	size: YARD,
	plots,
	poc: [0.6, 0.3], // hose bib at the northwest corner of the house — the local high
	supplyLpm: 30,
	terrain,
	soil: 'loam'
};

/** The starting zone assignment for the hilly yard. */
export const hillyZones: Hydrozone[] = [
	{
		id: 'z-upper-lawn',
		name: 'Upper lawn',
		method: 'spray',
		plotIds: ['upper-lawn'],
		regimen: { minutes: 15, runsPerWeek: 3 }
	},
	{
		id: 'z-bank',
		name: 'West bed, down the bank',
		method: 'drip',
		plotIds: ['west-bed'],
		regimen: { minutes: 45, runsPerWeek: 3 }
	},
	{
		id: 'z-lower',
		name: 'Lower bed and shrubs',
		method: 'drip',
		plotIds: ['lower-bed', 'shrub-1', 'shrub-2', 'shrub-3'],
		regimen: { minutes: 45, runsPerWeek: 3 }
	}
];
