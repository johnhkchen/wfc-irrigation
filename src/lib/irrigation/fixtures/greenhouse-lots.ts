/**
 * The greenhouse lots: 32 x 20 m of old glasshouse floor, turned into housing.
 *
 * The glass came down, two small units went up on the old benches' footings,
 * and the concrete the greenhouse stood on stayed exactly where it was. What
 * is left of the dirt is what somebody broke out of that slab with a jackhammer
 * — five pockets, and nothing joins any of them to any other. This is the
 * showcase for the island machinery (T-025-01) and the hose tier (T-025-02),
 * because every answer the planner has appears once on this lot:
 *
 * - **Pocket A**, the big one behind the west unit, 63 m² with the old
 *   standpipe still rising out of it: a lawn to spray, veg rows to drip, valves
 *   in the ground, wire back to the timer on the wall. The full system.
 * - **Pocket B**, 25 m² of veg beside the east unit with its own bib: piped
 *   drip, its own kit, its own battery timer — the wire cannot cross the slab.
 * - **Pocket C**, 6 m² of herbs with no bib at all, two and a half meters of
 *   walk from B's bib: a hose, a timer on the bib and a kit staked in.
 * - **Pocket D**, a 3 m² planter by the west path with a bib of its own: too
 *   small to open the ground for, so the arithmetic sends it to the kit too.
 * - **Pocket E**, 10 m² in the far south-east corner with a fig in it and no
 *   water within a hose of it — but inside the thirty meters a 13 mm line
 *   carries: a permanent drip line pinned overland across the slab from B's
 *   bib, on its own timer. (It was refused until the overland tier existed;
 *   drip is not a trench's prisoner.)
 *
 * Every piece of ground that is not a pocket and not a unit is slab. That is
 * said by CONSTRUCTION here rather than drawn by hand: the concrete is the
 * exact complement of the pockets and the pads (`slabPieces`), so there is no
 * stray meter of dirt anywhere to quietly join two pockets into one.
 *
 * Coordinates in meters, y down (see types.ts). North = top of screen.
 */
import type { Hydrozone, Plant, Plot, Ring, Tap, Vec2, Yard } from '../types';
import { rectRing } from '../geometry';
import { PLANT_FLOW_LPH } from '../catalog';

const YARD: Vec2 = [32, 20];

/** A piece of ground as this fixture measures it out, meters. */
interface Rect {
	x: number;
	y: number;
	w: number;
	h: number;
}

const ring = (r: Rect): Ring => rectRing(r.x, r.y, r.w, r.h);
const areaOf = (r: Rect): number => r.w * r.h;

// ---------------------------------------------------------------------------
// The two units
// ---------------------------------------------------------------------------

const UNIT_WEST: Rect = { x: 6, y: 2, w: 9, h: 6 };
const UNIT_EAST: Rect = { x: 18, y: 2, w: 9, h: 6 };

// ---------------------------------------------------------------------------
// The five pockets
// ---------------------------------------------------------------------------

/** The big pocket: lawn at the top of it, the veg rows along the bottom. */
const POCKET_A: Rect = { x: 2, y: 11, w: 9, h: 7 };
const A_LAWN: Rect = { x: 2, y: 11, w: 8, h: 5 };
const A_VEG: Rect = { x: 2, y: 16.5, w: 9, h: 1.5 };

/** The east unit's own patch of veg. */
const POCKET_B: Rect = { x: 17, y: 11, w: 5, h: 5 };

/** The herb pocket, no bib on it — but a short walk from the east bib. */
const POCKET_C: Rect = { x: 24, y: 11, w: 3, h: 2 };

/** The planter by the west path: three square meters and its own bib. */
const POCKET_D: Rect = { x: 1.5, y: 3, w: 2, h: 1.5 };

/** The far corner: the fig, past any hose but inside an overland drip line. */
const POCKET_E: Rect = { x: 29.5, y: 14.5, w: 2, h: 5 };

/** Every pocket of dirt, and every pad standing on the old floor. */
const POCKETS: Rect[] = [POCKET_A, POCKET_B, POCKET_C, POCKET_D, POCKET_E];
const PADS: Rect[] = [UNIT_WEST, UNIT_EAST];

// ---------------------------------------------------------------------------
// The concrete: everything else, and exactly everything else
// ---------------------------------------------------------------------------

/** Every distinct value in `xs`, ascending. */
const edges = (xs: number[]): number[] => [...new Set(xs)].sort((a, b) => a - b);

/**
 * The slab, cut into rectangles: the complement of the pockets and the pads
 * over the whole lot.
 *
 * Swept as horizontal bands between every y edge on the property. Inside a
 * band the excluded rectangles are the ones that span it, so what is left over
 * is the gaps between their x ranges — and those gaps are concrete. A band
 * decomposition covers the complement exactly, which is the whole point: a
 * meter of ground this misses is a meter of bare dirt that could join two
 * pockets into one island, and the smoke test asks for that by name.
 */
export function slabPieces(): Rect[] {
	const holes = [...POCKETS, ...PADS];
	const ys = edges([0, YARD[1], ...holes.flatMap((h) => [h.y, h.y + h.h])]);
	const out: Rect[] = [];
	for (let b = 0; b + 1 < ys.length; b++) {
		const y = ys[b];
		const h = ys[b + 1] - y;
		const mid = y + h / 2;
		const spans = holes
			.filter((hole) => hole.y < mid && mid < hole.y + hole.h)
			.map((hole) => [hole.x, hole.x + hole.w] as const)
			.sort((p, q) => p[0] - q[0]);
		let x = 0;
		for (const [from, to] of spans) {
			if (from > x) out.push({ x, y, w: from - x, h });
			x = Math.max(x, to);
		}
		if (x < YARD[0]) out.push({ x, y, w: YARD[0] - x, h });
	}
	return out;
}

// ---------------------------------------------------------------------------
// What is planted, and where
// ---------------------------------------------------------------------------

/** How far apart plants stand along a row here, meters. */
const ROW_STEP_M = 0.75;

/**
 * A row of one kind of plant across a bed: half a step in from each end, so
 * nothing is planted standing on the edge of the ground it grows in.
 */
function row(bed: Rect, y: number, kind: Plant['kind'], step = ROW_STEP_M): Plant[] {
	const count = Math.max(1, Math.floor(bed.w / step));
	const gap = bed.w / count;
	return Array.from({ length: count }, (_, i) => ({
		at: [bed.x + gap * (i + 0.5), y] as Vec2,
		kind,
		flowLph: PLANT_FLOW_LPH[kind]
	}));
}

/** Veg rows down a bed: as many rows as fit, a row-step apart. */
function vegRows(bed: Rect, rows: number): Plant[] {
	const gap = bed.h / rows;
	return Array.from({ length: rows }, (_, i) =>
		row(bed, bed.y + gap * (i + 0.5), 'vegetable')
	).flat();
}

const A_PLANTS: Plant[] = vegRows(A_VEG, 2);
const B_PLANTS: Plant[] = vegRows(POCKET_B, 5);
const C_PLANTS: Plant[] = [
	...row(POCKET_C, POCKET_C.y + 0.6, 'perennial'),
	...row(POCKET_C, POCKET_C.y + 1.4, 'perennial')
];
const D_PLANTS: Plant[] = row(POCKET_D, POCKET_D.y + 0.75, 'perennial');
/** One fig, standing in the pocket only an overland line can water. */
const E_PLANTS: Plant[] = [
	{
		at: [POCKET_E.x + POCKET_E.w / 2, POCKET_E.y + POCKET_E.h / 2],
		kind: 'tree',
		flowLph: PLANT_FLOW_LPH.tree
	}
];

// ---------------------------------------------------------------------------
// The taps: three standpipes the greenhouse left behind
// ---------------------------------------------------------------------------

/** The main tap, in the corner of the big pocket — where the header used to run. */
const MAIN_TAP: Tap = { at: [2.25, 11.25], kind: 'main-tap', flowLpm: 36, pressureKPa: 320 };
/** The east unit's bib, standing in its own veg patch. */
const EAST_BIB: Tap = { at: [21.75, 11.25], kind: 'hose-bib', flowLpm: 20, pressureKPa: 250 };
/** The bib by the west path, in the planter it was left in. */
const WEST_BIB: Tap = { at: [1.75, 3.25], kind: 'hose-bib', flowLpm: 20, pressureKPa: 250 };

const TAPS: Tap[] = [MAIN_TAP, EAST_BIB, WEST_BIB];

// ---------------------------------------------------------------------------
// The property
// ---------------------------------------------------------------------------

const plots: Plot[] = [
	// Hardscape first, so renderers paint it underneath everything else.
	{ id: 'unit-west', name: 'West unit', kind: 'structure', ring: ring(UNIT_WEST) },
	{ id: 'unit-east', name: 'East unit', kind: 'structure', ring: ring(UNIT_EAST) },
	...slabPieces().map((piece, i) => ({
		id: `slab-${i + 1}`,
		name: 'Concrete',
		kind: 'paving' as const,
		ring: ring(piece)
	})),

	// The five pockets.
	{ id: 'a-lawn', name: 'Back lawn', kind: 'lawn', ring: ring(A_LAWN) },
	{ id: 'a-veg', name: 'Long rows', kind: 'bed', ring: ring(A_VEG), plants: A_PLANTS },
	{ id: 'b-veg', name: 'East rows', kind: 'bed', ring: ring(POCKET_B), plants: B_PLANTS },
	{ id: 'c-herbs', name: 'Herb pocket', kind: 'bed', ring: ring(POCKET_C), plants: C_PLANTS },
	{ id: 'd-planter', name: 'The planter', kind: 'bed', ring: ring(POCKET_D), plants: D_PLANTS },
	{ id: 'e-fig', name: 'Fig corner', kind: 'bed', ring: ring(POCKET_E), plants: E_PLANTS }
];

const YARD_DEF: Yard = {
	id: 'greenhouse-lots',
	name: 'The greenhouse lots',
	size: YARD,
	plots,
	poc: MAIN_TAP.at,
	supplyLpm: MAIN_TAP.flowLpm,
	taps: TAPS,
	soil: 'loam'
};

/** The greenhouse lots, built once and handed out. */
export function greenhouseLots(): Yard {
	return YARD_DEF;
}

const ZONES: Hydrozone[] = [
	{
		id: 'z-back-lawn',
		name: 'Back lawn',
		method: 'spray',
		plotIds: ['a-lawn'],
		regimen: { minutes: 15, runsPerWeek: 3 }
	},
	{
		id: 'z-long-rows',
		name: 'Long rows',
		method: 'drip',
		plotIds: ['a-veg'],
		regimen: { minutes: 40, runsPerWeek: 3 }
	},
	{
		id: 'z-east-rows',
		name: 'East rows',
		method: 'drip',
		plotIds: ['b-veg'],
		regimen: { minutes: 40, runsPerWeek: 3 }
	},
	{
		id: 'z-herbs',
		name: 'Herb pocket',
		method: 'drip',
		plotIds: ['c-herbs'],
		regimen: { minutes: 25, runsPerWeek: 2 }
	},
	{
		id: 'z-planter',
		name: 'The planter',
		method: 'drip',
		plotIds: ['d-planter'],
		regimen: { minutes: 20, runsPerWeek: 2 }
	},
	{
		id: 'z-fig',
		name: 'Fig corner',
		method: 'drip',
		plotIds: ['e-fig'],
		regimen: { minutes: 45, runsPerWeek: 2 }
	}
];

/** The starting zone assignment — the user can regroup plots from here. */
export function greenhouseZones(): Hydrozone[] {
	return ZONES;
}

/**
 * The handles the smoke test measures this lot by, so it never re-derives
 * them. `pockets` are in the order the story tells them (A first); the island
 * ids they come out as are found from the plan, never assumed.
 */
export const GREENHOUSE_MARKS = {
	size: YARD,
	pockets: [
		{ letter: 'A', rect: POCKET_A, areaM2: areaOf(POCKET_A), plotIds: ['a-lawn', 'a-veg'] },
		{ letter: 'B', rect: POCKET_B, areaM2: areaOf(POCKET_B), plotIds: ['b-veg'] },
		{ letter: 'C', rect: POCKET_C, areaM2: areaOf(POCKET_C), plotIds: ['c-herbs'] },
		{ letter: 'D', rect: POCKET_D, areaM2: areaOf(POCKET_D), plotIds: ['d-planter'] },
		{ letter: 'E', rect: POCKET_E, areaM2: areaOf(POCKET_E), plotIds: ['e-fig'] }
	],
	pads: PADS,
	taps: { main: MAIN_TAP, east: EAST_BIB, west: WEST_BIB },
	plantCounts: {
		'a-veg': A_PLANTS.length,
		'b-veg': B_PLANTS.length,
		'c-herbs': C_PLANTS.length,
		'd-planter': D_PLANTS.length,
		'e-fig': E_PLANTS.length
	}
} as const;
