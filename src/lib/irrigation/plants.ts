/**
 * Plants as point targets: the thing drip in the field actually waters.
 *
 * A bed in this planner has always been an area — so many square meters of
 * "bed", wanting so many mm a week. That is how a lawn drinks and it is not how
 * a border drinks. A border is fifteen shrubs standing in mulch, and the water
 * that lands between them is water nobody planted anything for. So a plot may
 * now say where its plants are (`Plot.plants`, types.ts), and a plot that does
 * becomes POINT demand: each plant asks for its own `flowLph` for as long as
 * the zone runs, and analysis.ts scores the layout on whether the plants got a
 * drink rather than on how evenly the mulch did.
 *
 * A plot that names no plants is exactly what it was. That is the whole
 * compatibility story: every yard in the fixture drawer that has not been
 * planted routes, waters and prices bit for bit as before.
 *
 * Three jobs live here:
 *
 * - **What a plant asks for** — `plantWantL`, the one place liters/week is
 *   derived from a plant and a regimen, so the demand side of the report and
 *   any router that wants to size a run never disagree.
 * - **Where plants go when nobody placed them** — `suggestPlants`, which fills
 *   a bed at the planting layer's own spacing for a chosen planting class.
 *   Deterministic and seeded through `makeRng`; there is no `Math.random` here
 *   or anywhere else in this folder.
 * - **Rows meeting plants** — `snapRowToPlants`, which slides a row's evenly
 *   spaced outlets sideways onto the plants they are nearly at. An outlet
 *   90 mm from a shrub is an outlet that should be AT the shrub; an outlet in
 *   open mulch stays where the even spacing put it.
 *
 * Pure, framework-free, rng-free except where a seed is passed in. Meters and
 * y-down like everything else here.
 */
import type { PlantingClass } from './biomes';
import { PLANT_FLOW_LPH, PLANT_SPACING_M } from './catalog';
import { bbox, dist, makeRng, pointInRing } from './geometry';
import type { Plant, PlantKind, Plot, Regimen, Vec2 } from './types';

/** Every plant kind, in the fixed order the catalog numbers are written in. */
export const PLANT_KINDS: readonly PlantKind[] = [
	'shrub',
	'tree',
	'perennial',
	'vegetable',
	'groundcover'
] as const;

/**
 * What each planting class plants, when the suggestion layer is asked to put
 * real plants in a bed. The classes are the biome layer's (biomes.ts); the
 * kinds are the ones a dripper is sized for.
 *
 * Succulents, natives and the mediterranean herbs all go in as shrubs — a
 * manzanita and a rosemary are the same problem to a dripper, one plant with
 * one emitter beside it. Lawn is here for completeness and plants groundcover:
 * a lawn is not a bed and never reaches this function through `suggestPlants`,
 * which refuses anything that is not a bed.
 */
export const CLASS_PLANT: Record<PlantingClass, PlantKind> = {
	succulents: 'shrub',
	natives: 'shrub',
	mediterranean: 'shrub',
	lawn: 'groundcover',
	perennials: 'perennial',
	vegetables: 'vegetable',
	'fruit-trees': 'tree'
};

/** The plants standing in a plot — an empty list where nobody said. */
export function plantsOf(plot: Plot): readonly Plant[] {
	return plot.plants ?? [];
}

/**
 * True when this plot waters points rather than square meters: somebody has
 * said where its plants are. The one predicate every consumer asks, so "has
 * plants" can never mean two different things in two modules.
 */
export function isPlantMode(plot: Plot): boolean {
	return plantsOf(plot).length > 0;
}

/**
 * Liters one plant asks for in a week: its `flowLph` for as long as its zone
 * runs, runs per week included. The demand side of everything below.
 */
export function plantWantL(plant: Plant, regimen: Regimen): number {
	return plant.flowLph * (regimen.minutes / 60) * regimen.runsPerWeek;
}

/** What a whole plot's plants ask for in a week, liters. */
export function plotWantL(plot: Plot, regimen: Regimen): number {
	let sum = 0;
	for (const plant of plantsOf(plot)) sum += plantWantL(plant, regimen);
	return sum;
}

/** How far off a lattice point a suggested plant may be jittered, as a fraction of the spacing. */
export const PLANT_JITTER = 0.2;

/** What `suggestPlants` may be told, when the class's own numbers are not what is wanted. */
export interface SuggestPlantsOptions {
	/** Plant this instead of the class's usual kind. */
	kind?: PlantKind;
	/** Stand them this far apart, meters, instead of the kind's nursery spacing. */
	spacingM?: number;
	/** Draw this much, liters/hour, instead of the kind's usual. */
	flowLph?: number;
}

/**
 * Fill a bed with plants at the planting layer's recommended spacing.
 *
 * A quincunx, not a grid: every other row is offset half a spacing, which is
 * how a bed is actually planted and which keeps the gaps between plants even
 * in both directions rather than leaving aisles. Each plant is then jittered up
 * to {@link PLANT_JITTER} of the spacing off its lattice point, so a suggested
 * planting reads as a planting rather than as a spreadsheet — and jittered from
 * a seeded `makeRng`, so the same bed and the same seed give the same plants
 * down to the last decimal.
 *
 * Plants land wherever they land inside the ring; nothing is inset from the
 * edge, because a border plant is planted at the edge of the border. Row-major
 * order, top-left first, so the list a caller gets back is the order a person
 * would walk the bed in.
 *
 * Refuses anything that is not a bed — a lawn is mown, not planted, and a tree
 * well already IS one plant.
 */
export function suggestPlants(
	plot: Plot,
	cls: PlantingClass,
	seed: number,
	opts?: SuggestPlantsOptions
): Plant[] {
	if (plot.kind !== 'bed') {
		throw new Error(`suggestPlants: ${plot.id} is a ${plot.kind}, not a bed`);
	}
	const kind = opts?.kind ?? CLASS_PLANT[cls];
	const spacingM = opts?.spacingM ?? PLANT_SPACING_M[kind];
	const flowLph = opts?.flowLph ?? PLANT_FLOW_LPH[kind];
	if (!(spacingM > 0)) return [];

	const box = bbox(plot.ring);
	const rng = makeRng(seed);
	const jitter = PLANT_JITTER * spacingM;
	const rows = Math.max(1, Math.ceil(box.h / spacingM));
	const cols = Math.max(1, Math.ceil(box.w / spacingM));

	const out: Plant[] = [];
	for (let r = 0; r < rows; r++) {
		const y = box.min[1] + (r + 0.5) * spacingM;
		// Every other row steps half a spacing across: the quincunx.
		const shift = r % 2 === 0 ? 0.5 : 1;
		for (let c = 0; c < cols; c++) {
			const x = box.min[0] + (c + shift) * spacingM;
			// Both draws happen for every lattice point, planted or not, so the
			// jitter of a plant never depends on which of its neighbors landed.
			const dx = (rng() * 2 - 1) * jitter;
			const dy = (rng() * 2 - 1) * jitter;
			const at: Vec2 = [x + dx, y + dy];
			if (pointInRing(at, plot.ring)) out.push({ at, kind, flowLph });
		}
	}
	return out;
}

/**
 * Slide a row's evenly spaced outlets onto the plants they are nearly at.
 *
 * A strip laid down a planted bed is laid at the soil's emitter spacing, which
 * is a spacing chosen for soil and not for the plants standing in it. Where an
 * outlet falls within HALF that spacing of a plant, the plant is what the
 * outlet is for, and the outlet moves to it — that is the "dripper at the
 * plant" every reference layout shows. Where it falls in open mulch, nothing
 * moves: an evenly spaced outlet is still the right answer for the ground
 * between plants, and pulling it to a plant two meters away would only leave a
 * bigger gap behind it.
 *
 * One outlet per plant: the outlets are walked in the order water reaches them
 * and each claims the nearest plant nobody has claimed, so a plant standing
 * between two outlets gets one of them and the other stays put. Order in, order
 * out, same length in as out — a caller's outlet count never changes here.
 */
export function snapRowToPlants(
	points: readonly Vec2[],
	plants: readonly Plant[],
	spacingM: number
): Vec2[] {
	const reach = spacingM / 2;
	if (plants.length === 0 || !(reach > 0)) return points.map((p) => [p[0], p[1]] as Vec2);

	const taken = new Uint8Array(plants.length);
	return points.map((p) => {
		let best = -1;
		let bestD = reach;
		for (let k = 0; k < plants.length; k++) {
			if (taken[k]) continue;
			const d = dist(p, plants[k].at);
			// `<` and not `<=`: the first plant at a tied distance wins, which
			// makes the answer depend on the plant list and not on float noise.
			if (d < bestD) {
				bestD = d;
				best = k;
			}
		}
		if (best < 0) return [p[0], p[1]] as Vec2;
		taken[best] = 1;
		const at = plants[best].at;
		return [at[0], at[1]] as Vec2;
	});
}
