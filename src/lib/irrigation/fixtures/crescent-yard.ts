/**
 * The crescent yard: 30 x 22 m, and not a straight line in the garden.
 *
 * Everything else in the fixture drawer is rectilinear, so this one is here to
 * be awkward on purpose. A long house sits across the top with the hose bib on
 * its east wall. Out of the front door a flagstone walk swings down the lot in
 * a lazy S — a real no-dig walk, laid on sand, and it splits the ground almost
 * in two on its way to the street. The only way past it is the two meters of
 * verge left between its bottom end and the sidewalk, or the long way round the
 * west end of the house.
 *
 * Three tree wells stand TANGENT to the house's south wall — trunk to
 * stucco, no gap at all. Nothing can be threaded between a well and the
 * wall; supply has to come at them from the open ground to the south.
 *
 * The planting is two curves. A kidney lawn — a bean, not an oval, with its
 * waist bending away from the house — fills the east half and holds a firepit
 * with a meter and a half of build-around around it that nobody digs. A
 * crescent bed hugs the OUTER side of the walk's lower bend, the way a border
 * follows a path in a real garden.
 *
 * Every curve here is a densely sampled ring: no edge is longer than 0.35 m, so
 * a circle reads as a circle and the passability mask never squares one off.
 *
 * Coordinates in meters, y down (see types.ts). North = top of screen.
 */
import type { Hydrozone, Plant, Plot, Ring, Vec2, Yard } from '../types';
import { arcRing, circleRing, degToRad, dist, lerp, rectRing, ribbonRing } from '../geometry';
import { PLANT_FLOW_LPH } from '../catalog';
import { makeTerrain } from '../terrain';

const YARD: Vec2 = [30, 22];

/** Longest edge any ring in this yard is allowed, meters. */
const MAX_EDGE_M = 0.35;

/**
 * Chop every edge of a ring down to `MAX_EDGE_M`. Curves are built at that
 * resolution already; this is what keeps the straight bits — a house wall, the
 * squared end of a walk — sampled just as finely, so one rule covers the yard.
 */
function densify(ring: Ring): Ring {
	const out: Ring = [];
	for (let i = 0; i < ring.length; i++) {
		const a = ring[i];
		const b = ring[(i + 1) % ring.length];
		const steps = Math.max(1, Math.ceil(dist(a, b) / MAX_EDGE_M));
		for (let s = 0; s < steps; s++) out.push(lerp(a, b, s / steps));
	}
	return out;
}

/** An arc sampled at `MAX_EDGE_M`, both ends included. */
const arc = (center: Vec2, r: number, startDeg: number, arcDeg: number): Ring =>
	arcRing(
		center,
		r,
		startDeg,
		arcDeg,
		Math.max(1, Math.ceil((Math.abs(degToRad(arcDeg)) * r) / MAX_EDGE_M))
	);

/**
 * A circle sampled at `MAX_EDGE_M`, rounded up to a multiple of four segments
 * so the compass points are real vertices — that is what lets a tree well sit
 * exactly on a wall instead of a hair's breadth off it.
 */
const circle = (center: Vec2, r: number): Ring =>
	circleRing(center, r, Math.max(8, Math.ceil((2 * Math.PI * r) / MAX_EDGE_M / 4) * 4));

// ---------------------------------------------------------------------------
// The house
// ---------------------------------------------------------------------------

/** The house's south wall — the line the tree wells stand against. */
const WALL_Y = 6;
const HOUSE = { x: 4, y: 0.5, w: 18, h: WALL_Y - 0.5 };
/** Where the front door opens onto the walk, on the south wall. */
const DOOR: Vec2 = [19, WALL_Y];

// ---------------------------------------------------------------------------
// The walk — two circular bends, opposite ways, and a short tangent tail
// ---------------------------------------------------------------------------

/** Upper bend: center WEST of the door, so the walk peels off to the left. */
const BEND_A = { center: [14, WALL_Y] as Vec2, r: 5, from: 0, sweep: 85 };

/**
 * Lower bend: center on the OTHER side of the walk, placed so the two bends
 * meet tangent — that join is what makes the S an S rather than a kink.
 */
const BEND_B = (() => {
	const a = BEND_A;
	const end = arcRing(a.center, a.r, a.from, a.sweep, 1)[1];
	// Unit vector from the join back to bend A's center; bend B sits the
	// opposite way along it, so the two arcs share a tangent there.
	const away: Vec2 = [(end[0] - a.center[0]) / a.r, (end[1] - a.center[1]) / a.r];
	const r = 7;
	const center: Vec2 = [end[0] + away[0] * r, end[1] + away[1] * r];
	// The join sits at the reflected angle on the new circle.
	const from = a.from + a.sweep + 180;
	return { center, r, from, sweep: -90 };
})();

/** Where the walk stops: 2 m of verge left between it and the sidewalk. */
const VERGE_Y = 20;

/** Walk width, meters — one person with a wheelbarrow. */
const WALK_WIDTH_M = 1.2;

const WALK_CENTERLINE: Vec2[] = (() => {
	const upper = arc(BEND_A.center, BEND_A.r, BEND_A.from, BEND_A.sweep);
	const lower = arc(BEND_B.center, BEND_B.r, BEND_B.from, BEND_B.sweep);
	const pts = [DOOR, ...upper.slice(1), ...lower.slice(1)];
	// A straight tangent tail from the end of the lower bend down to the verge.
	const last = pts[pts.length - 1];
	const prev = pts[pts.length - 2];
	const step = dist(prev, last);
	const dir: Vec2 = [(last[0] - prev[0]) / step, (last[1] - prev[1]) / step];
	const tailM = (VERGE_Y - last[1]) / dir[1];
	const tailSteps = Math.max(1, Math.ceil(tailM / MAX_EDGE_M));
	for (let s = 1; s <= tailSteps; s++) {
		const t = (tailM * s) / tailSteps;
		pts.push([last[0] + dir[0] * t, last[1] + dir[1] * t]);
	}
	return pts;
})();

// ---------------------------------------------------------------------------
// The kidney lawn — a sausage bent along an arc, tapered at both ends
// ---------------------------------------------------------------------------

const LAWN = { center: [18, 20.5] as Vec2, r: 8, from: 255, sweep: 100, halfM: 3.2 };

/**
 * The bean. Its spine is a circular arc; the half-width swells from nothing at
 * one end to `halfM` in the middle and back, so the ends round off instead of
 * being sawn square. The inner side follows the SMALLER radius, which is what
 * puts the waist in it — this ring is genuinely concave, not an oval.
 */
const KIDNEY_RING: Ring = (() => {
	const { center, r, from, sweep, halfM } = LAWN;
	const steps = Math.max(8, Math.ceil((Math.abs(degToRad(sweep)) * r) / MAX_EDGE_M));
	const spine = (i: number) => {
		const t = i / steps;
		const rad = degToRad(from + sweep * t);
		const half = halfM * Math.pow(Math.sin(Math.PI * t), 0.6);
		return { rad, half };
	};
	const at = (rad: number, radius: number): Vec2 => [
		center[0] + radius * Math.cos(rad),
		center[1] + radius * Math.sin(rad)
	];
	const outer: Ring = [];
	for (let i = 0; i <= steps; i++) {
		const { rad, half } = spine(i);
		outer.push(at(rad, r + half));
	}
	const inner: Ring = [];
	// Back down the inside, skipping both tapered ends — they are single points
	// already on the outer side, and repeating them would fold the ring.
	for (let i = steps - 1; i >= 1; i--) {
		const { rad, half } = spine(i);
		inner.push(at(rad, r - half));
	}
	return [...outer, ...inner];
})();

/** The firepit sits at the fat middle of the bean. */
const FIREPIT: Vec2 = (() => {
	const rad = degToRad(LAWN.from + LAWN.sweep * 0.5);
	return [LAWN.center[0] + LAWN.r * Math.cos(rad), LAWN.center[1] + LAWN.r * Math.sin(rad)];
})();
/** The pit itself, meters. */
const FIREPIT_R = 0.6;
/**
 * And the ground kept clear around it: chairs, embers, and a mattock swung at
 * a buried line. The pit is its own keep-out, so the ring that is left for the
 * planner to route around is the ANNULUS between the two radii.
 */
const FIREPIT_CLEAR_R = 1.5;

// ---------------------------------------------------------------------------
// The crescent bed — concentric with the walk's lower bend, on its outer side
// ---------------------------------------------------------------------------

const BED_INNER_R = WALK_WIDTH_M / 2 + BEND_B.r + 0.3;
const BED_OUTER_R = BED_INNER_R + 1.7;
const BED_FROM = BEND_B.from - 20;
const BED_SWEEP = -60;

const CRESCENT_RING: Ring = [
	...arc(BEND_B.center, BED_OUTER_R, BED_FROM, BED_SWEEP),
	...arc(BEND_B.center, BED_INNER_R, BED_FROM + BED_SWEEP, -BED_SWEEP)
];

/**
 * What is planted in the crescent, and where — a border, planted the way a
 * border is planted rather than filled like a vegetable plot.
 *
 * Two ranks following the bed's own curve: shrubs along the back, half a meter
 * in from the outer edge, and a rank of perennials in front of them. Both are
 * spaced by ARC length, about 1.3 m apart, which is what a spade actually
 * measures when the bed bends. Written out from the bed's own radii and sweep
 * so the plants cannot drift out of the ring if the crescent is ever redrawn.
 */
const BED_RANKS = [
	{ inset: 0.45, kind: 'shrub' as const },
	{ inset: 1.25, kind: 'perennial' as const }
];

/** How far apart plants stand along the bed's curve, meters. */
const BED_PLANT_STEP_M = 1.3;

const CRESCENT_PLANTS: Plant[] = BED_RANKS.flatMap(({ inset, kind }) => {
	const r = BED_OUTER_R - inset;
	const arcM = Math.abs(degToRad(BED_SWEEP)) * r;
	const count = Math.max(1, Math.round(arcM / BED_PLANT_STEP_M));
	// Half a step in from each end of the sweep, so the end plants are not
	// standing on the bed's corners.
	return Array.from({ length: count }, (_, i) => {
		const rad = degToRad(BED_FROM + (BED_SWEEP * (i + 0.5)) / count);
		return {
			at: [BEND_B.center[0] + r * Math.cos(rad), BEND_B.center[1] + r * Math.sin(rad)] as Vec2,
			kind,
			flowLph: PLANT_FLOW_LPH[kind]
		};
	});
});

// ---------------------------------------------------------------------------
// The tree wells — three trunks against the wall, tangent, no gap
// ---------------------------------------------------------------------------

const WELL_R = 0.9;
const WELLS: { id: string; name: string; x: number }[] = [
	{ id: 'well-olive', name: 'Olive (west wall)', x: 9 },
	{ id: 'well-bay', name: 'Bay (mid wall)', x: 12 },
	{ id: 'well-fig', name: 'Fig (east wall)', x: 15 }
];

// ---------------------------------------------------------------------------
// The lay of the land — a gentle fall from the house down to the street
// ---------------------------------------------------------------------------

const TOTAL_FALL_M = 0.9;
const TOP_ELEVATION_M = 1.2;
const elevationOf = ([, y]: Vec2): number => TOP_ELEVATION_M - TOTAL_FALL_M * (y / YARD[1]);
const terrain = makeTerrain({ origin: [0, 0], cellM: 0.5, cols: 60, rows: 44 }, elevationOf);

// ---------------------------------------------------------------------------
// The property
// ---------------------------------------------------------------------------

const plots: Plot[] = [
	// Hardscape first, so renderers can paint it underneath.
	{
		id: 'house',
		name: 'House',
		kind: 'structure',
		ring: densify(rectRing(HOUSE.x, HOUSE.y, HOUSE.w, HOUSE.h))
	},
	{
		id: 'front-walk',
		name: 'Front walk',
		kind: 'paving',
		// Flagstone on sand: pretty, and nobody is lifting it to sleeve a pipe.
		ring: densify(ribbonRing(WALK_CENTERLINE, WALK_WIDTH_M)),
		keepOut: true
	},
	{
		id: 'firepit',
		name: 'Firepit',
		kind: 'paving',
		ring: densify(circle(FIREPIT, FIREPIT_R))
	},

	// The lawn, and the bed that follows the walk.
	{ id: 'kidney-lawn', name: 'Kidney lawn', kind: 'lawn', ring: densify(KIDNEY_RING) },
	{
		id: 'crescent-bed',
		name: 'Crescent bed',
		kind: 'bed',
		ring: densify(CRESCENT_RING),
		plants: CRESCENT_PLANTS
	},

	// Three wells, each touching the house wall at exactly one point.
	...WELLS.map((w) => ({
		id: w.id,
		name: w.name,
		kind: 'tree-well' as const,
		ring: densify(circle([w.x, WALL_Y + WELL_R], WELL_R))
	}))
];

/**
 * Ground that belongs to no plot and still may not be dug: the build-around
 * ring the firepit keeps to itself.
 */
const keepOuts: Ring[] = [densify(circle(FIREPIT, FIREPIT_CLEAR_R))];

const YARD_DEF: Yard = {
	id: 'crescent-yard',
	name: 'The crescent yard',
	size: YARD,
	plots,
	poc: [22.4, 3], // hose bib on the house's east wall
	supplyLpm: 36,
	terrain,
	keepOuts,
	soil: 'loam'
};

/** The crescent yard, built once and handed out. */
export function crescentYard(): Yard {
	return YARD_DEF;
}

const ZONES: Hydrozone[] = [
	{
		id: 'z-kidney-lawn',
		name: 'Kidney lawn',
		method: 'spray',
		plotIds: ['kidney-lawn'],
		regimen: { minutes: 15, runsPerWeek: 3 }
	},
	{
		id: 'z-crescent-bed',
		name: 'Crescent bed',
		method: 'drip',
		plotIds: ['crescent-bed'],
		regimen: { minutes: 40, runsPerWeek: 3 }
	},
	{
		id: 'z-wall-trees',
		name: 'Wall trees',
		method: 'drip',
		plotIds: WELLS.map((w) => w.id),
		regimen: { minutes: 60, runsPerWeek: 2 }
	}
];

/** The starting zone assignment — the user can regroup plots from here. */
export function crescentZones(): Hydrozone[] {
	return ZONES;
}

/** Handles the smoke test measures the yard by, so it never re-derives them. */
export const CRESCENT_MARKS = {
	wallY: WALL_Y,
	door: DOOR,
	wellR: WELL_R,
	wellXs: WELLS.map((w) => w.x),
	walkCenterline: WALK_CENTERLINE,
	walkWidthM: WALK_WIDTH_M,
	firepit: FIREPIT,
	firepitR: FIREPIT_R,
	firepitClearR: FIREPIT_CLEAR_R,
	maxEdgeM: MAX_EDGE_M,
	vergeY: VERGE_Y,
	bedPlantStepM: BED_PLANT_STEP_M,
	bedPlantCount: CRESCENT_PLANTS.length
} as const;
