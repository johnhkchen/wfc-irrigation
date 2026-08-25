/**
 * The Madrona house: 36 x 24 m, and the property a person would put off laying
 * out by hand.
 *
 * An L-shaped house sits across the front with a wrap-around deck along its
 * west and south walls — boards you can't lift, so no pipe goes under them,
 * ever. Behind the deck the L folds into a courtyard lawn closed on three
 * sides: deck to the north, the house's back wing to the east, and a curved
 * flagstone path to the west. The only way in is the gap under the wing, and
 * every sprinkler that waters that lawn has to sneak through it.
 *
 * The same path keeps going, sweeping east across the back garden and cutting
 * it in two on its way to the studio in the back corner. There is a bed down
 * the west fence, raised 40 cm, another between the house and the studio, and
 * five trees — a madrona out front and a plum in the back lawn, both standing
 * in grass. The ground falls 1.8 m from the street to the back fence, gently
 * the whole way. The tap is on the house's east wall, on the far side of the
 * building from most of what needs watering.
 *
 * Coordinates in meters, y down (see types.ts). North = top of screen.
 */
import type { Hydrozone, Plant, Plot, Ring, Vec2, Yard } from '../types';
import { add, circleRing, len, mul, rectRing, sub } from '../geometry';
import { makeTerrain } from '../terrain';
import { PLANT_FLOW_LPH } from '../catalog';

const YARD: Vec2 = [36, 24];

// ---------------------------------------------------------------------------
// The flagstone path — a centerline walked out on the ground, given width
// ---------------------------------------------------------------------------

/**
 * A path is measured the way it is walked: down the middle. This turns that
 * centerline into the paving ring the planner reasons about, by offsetting
 * each point half a width to either side and joining the two sides into one
 * ring (left side out, right side back).
 *
 * The offset direction at a point comes from the chord through its neighbors,
 * not from either segment alone — a corner then rounds off instead of spiking
 * out, which is what keeps the ring free of self-intersections. Only good for
 * the gentle bends of a garden path, which is all it is asked for here.
 */
function pathRing(centerline: Vec2[], widthM: number): Ring {
	const half = widthM / 2;
	const normals = centerline.map((_, i) => {
		const before = centerline[Math.max(i - 1, 0)];
		const after = centerline[Math.min(i + 1, centerline.length - 1)];
		const chord = sub(after, before);
		// Left of travel with y down: rotate the tangent a quarter turn.
		const left: Vec2 = [-chord[1], chord[0]];
		return mul(left, 1 / len(left));
	});
	const left = centerline.map((p, i) => add(p, mul(normals[i], half)));
	const right = centerline.map((p, i) => sub(p, mul(normals[i], half)));
	return [...left, ...right.reverse()];
}

/** Where the flagstones go, walked from the deck steps out to the studio. */
const PATH_CENTERLINE: Vec2[] = [
	[5.7, 13.7],
	[6.9, 15.2],
	[7.8, 17.0],
	[9.3, 18.5],
	[12.6, 19.4],
	[17.0, 19.6],
	[21.2, 19.1],
	[24.6, 18.3]
];

/** Flagstone width, meters — two people abreast. */
const PATH_WIDTH_M = 1.3;

// ---------------------------------------------------------------------------
// The lay of the land
// ---------------------------------------------------------------------------

/** Fall from the street edge to the back fence, meters. */
const TOTAL_FALL_M = 1.8;
/** Elevation at the street edge, meters above a local datum. */
const TOP_ELEVATION_M = 1.8;

/** Eased 0..1 — flat by the house, flat at the fence, the fall in between. */
const smoothstep = (t: number): number => {
	const u = t < 0 ? 0 : t > 1 ? 1 : t;
	return u * u * (3 - 2 * u);
};

/**
 * Ground height as a function of y only — contours run east-west. The steepest
 * the slope ever gets is 1.5x the average, about 6.4 degrees mid-lot, which is
 * a lawn you can still push a mower up.
 */
const elevationOf = ([, y]: Vec2): number =>
	TOP_ELEVATION_M - TOTAL_FALL_M * smoothstep(y / YARD[1]);

const terrain = makeTerrain({ origin: [0, 0], cellM: 0.5, cols: 72, rows: 48 }, elevationOf);

// ---------------------------------------------------------------------------
// What is planted in the side bed
// ---------------------------------------------------------------------------

/**
 * The side bed is the ornamental one — 8 x 4 m of shrubs and flowers along the
 * east fence, not a vegetable plot — so its plants are named one by one, the
 * way somebody who planted them would name them.
 *
 * Two ranks against the fence: shrubs at the back at about 1.6 m, which is what
 * they will want when they have filled out, and a front rank of perennials at
 * roughly a meter, offset half a step so nothing stands directly behind
 * anything. One small tree anchors the north end. Plan meters, y down; the bed
 * runs x 27.5..35.5, y 9..13.
 *
 * The west bed is deliberately left unplanted: it is the raised vegetable bed,
 * it is replanted every spring, and it is the control that shows an unplanted
 * bed still waters as uniform ground.
 */
const SIDE_BED_PLANTS: Plant[] = [
	// The anchor tree, in the bed's north-west corner.
	{ at: [28.6, 10.0], kind: 'tree', flowLph: PLANT_FLOW_LPH.tree },
	// Back rank: shrubs along the fence side.
	{ at: [30.4, 9.9], kind: 'shrub', flowLph: PLANT_FLOW_LPH.shrub },
	{ at: [32.0, 9.9], kind: 'shrub', flowLph: PLANT_FLOW_LPH.shrub },
	{ at: [33.6, 9.9], kind: 'shrub', flowLph: PLANT_FLOW_LPH.shrub },
	{ at: [35.0, 10.1], kind: 'shrub', flowLph: PLANT_FLOW_LPH.shrub },
	// Middle rank.
	{ at: [29.6, 11.2], kind: 'shrub', flowLph: PLANT_FLOW_LPH.shrub },
	{ at: [31.2, 11.2], kind: 'shrub', flowLph: PLANT_FLOW_LPH.shrub },
	{ at: [32.8, 11.2], kind: 'shrub', flowLph: PLANT_FLOW_LPH.shrub },
	{ at: [34.4, 11.2], kind: 'shrub', flowLph: PLANT_FLOW_LPH.shrub },
	// Front rank: flowers along the lawn side, half a step across.
	{ at: [28.4, 12.4], kind: 'perennial', flowLph: PLANT_FLOW_LPH.perennial },
	{ at: [29.5, 12.4], kind: 'perennial', flowLph: PLANT_FLOW_LPH.perennial },
	{ at: [30.6, 12.4], kind: 'perennial', flowLph: PLANT_FLOW_LPH.perennial },
	{ at: [31.7, 12.4], kind: 'perennial', flowLph: PLANT_FLOW_LPH.perennial },
	{ at: [32.8, 12.4], kind: 'perennial', flowLph: PLANT_FLOW_LPH.perennial },
	{ at: [33.9, 12.4], kind: 'perennial', flowLph: PLANT_FLOW_LPH.perennial },
	{ at: [35.0, 12.4], kind: 'perennial', flowLph: PLANT_FLOW_LPH.perennial }
];

// ---------------------------------------------------------------------------
// The property
// ---------------------------------------------------------------------------

const plots: Plot[] = [
	// Hardscape first (so renderers can paint it underneath).
	{
		id: 'house',
		name: 'House',
		kind: 'structure',
		// L-shaped: a block across the front, a wing running back on the east.
		ring: [
			[8, 3.6],
			[26, 3.6],
			[26, 16.5],
			[20, 16.5],
			[20, 11],
			[8, 11]
		]
	},
	{
		id: 'deck',
		name: 'Deck',
		kind: 'paving',
		// Wraps the house's west and south walls. Paving by kind, but flagged
		// as well: a slab can be lifted and sleeved one summer, a deck can't.
		ring: [
			[5.6, 3.6],
			[8, 3.6],
			[8, 11],
			[20, 11],
			[20, 13.4],
			[5.6, 13.4]
		],
		keepOut: true
	},
	{ id: 'studio', name: 'Studio', kind: 'structure', ring: rectRing(29.5, 19, 5.5, 4) },
	{
		id: 'flagstone-path',
		name: 'Flagstone path',
		kind: 'paving',
		ring: pathRing(PATH_CENTERLINE, PATH_WIDTH_M)
	},

	// Lawns.
	{ id: 'front-lawn', name: 'Front lawn', kind: 'lawn', ring: rectRing(1.5, 0.7, 33, 2.3) },
	{
		id: 'courtyard-lawn',
		name: 'Courtyard lawn',
		kind: 'lawn',
		// Shut in by the deck, the house's back wing and the path; open only to
		// the south, under the wing.
		ring: rectRing(8.6, 13.7, 11, 2.5)
	},
	{ id: 'back-lawn', name: 'Back lawn', kind: 'lawn', ring: rectRing(3, 20.6, 22, 2.6) },

	// Beds.
	{
		id: 'west-bed',
		name: 'West bed',
		kind: 'bed',
		ring: rectRing(0.5, 3, 1.7, 16),
		raisedCm: 40
	},
	{
		id: 'side-bed',
		name: 'Side bed',
		kind: 'bed',
		ring: rectRing(27.5, 9, 8, 4),
		plants: SIDE_BED_PLANTS
	},

	// Tree wells — the madrona and the plum both stand in grass.
	{
		id: 'tree-madrona',
		name: 'Madrona (front)',
		kind: 'tree-well',
		ring: circleRing([30.5, 1.85], 0.8)
	},
	{
		id: 'tree-plum',
		name: 'Plum (back lawn)',
		kind: 'tree-well',
		ring: circleRing([20, 21.9], 0.8)
	},
	{ id: 'tree-fig', name: 'Fig (courtyard)', kind: 'tree-well', ring: circleRing([12, 17.4], 0.7) },
	{ id: 'tree-olive', name: 'Olive (west)', kind: 'tree-well', ring: circleRing([3.6, 16.5], 0.7) },
	{
		id: 'tree-pear',
		name: 'Pear (by the studio)',
		kind: 'tree-well',
		ring: circleRing([27.6, 21], 0.7)
	}
];

export const madronaYard: Yard = {
	id: 'madrona-yard',
	name: 'Madrona house',
	size: YARD,
	plots,
	poc: [26.5, 8], // hose bib on the house's east side wall
	supplyLpm: 36,
	terrain,
	soil: 'clay'
};

/** The starting zone assignment — the user can regroup plots from here. */
export const madronaZones: Hydrozone[] = [
	{
		id: 'z-front-lawn',
		name: 'Front lawn',
		method: 'spray',
		plotIds: ['front-lawn'],
		regimen: { minutes: 15, runsPerWeek: 3 }
	},
	{
		id: 'z-courtyard',
		name: 'Courtyard lawn',
		method: 'spray',
		plotIds: ['courtyard-lawn'],
		regimen: { minutes: 15, runsPerWeek: 3 }
	},
	{
		id: 'z-back-lawn',
		name: 'Back lawn',
		method: 'spray',
		plotIds: ['back-lawn'],
		regimen: { minutes: 15, runsPerWeek: 3 }
	},
	{
		// The raised bed drains faster than the ground does, so it drinks on its
		// own valve — and it is far enough from the tap to want one anyway.
		id: 'z-west-bed',
		name: 'West bed',
		method: 'drip',
		plotIds: ['west-bed'],
		regimen: { minutes: 45, runsPerWeek: 3 }
	},
	{
		id: 'z-side-bed',
		name: 'Side bed',
		method: 'drip',
		plotIds: ['side-bed'],
		regimen: { minutes: 40, runsPerWeek: 3 }
	},
	{
		id: 'z-trees',
		name: 'Trees',
		method: 'drip',
		plotIds: ['tree-madrona', 'tree-plum', 'tree-fig', 'tree-olive', 'tree-pear'],
		regimen: { minutes: 60, runsPerWeek: 2 }
	}
];
