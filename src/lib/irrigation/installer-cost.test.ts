/**
 * What a junction costs (T-014-01).
 *
 * `scoreNetwork` priced a tee and an elbow the same, at a meter and a half
 * each — the meters of tape a fitting displaces on a plan. That is the
 * surveyor's price, and it is not what a tee costs: a tee is a cut through a
 * charged line, a barb worked into three ends, clamps driven down, and minutes
 * of somebody's knees in a trench. An installer lays eight meters of tape
 * before cutting one, and will not build a cross at all if there is any way
 * around it.
 *
 * `installerScore` is that price list, and everything that picks one layout
 * over another now picks by it. What is checked here: the prices themselves,
 * that a bed laid as three strips beats the tighter many-tooth comb once the
 * tees are priced honestly, that the sampler ships fewer tees than it did, and
 * that the whole sample yard cuts fewer junctions than the control.
 */
import { describe, expect, it } from 'vitest';
import { withoutGate } from './portals';
import { withoutRisk } from './risk';
import type { DripCell, DripNetwork, GridSpec, Hydrozone, Yard } from './types';
import { E, N, S, W } from './types';
import {
	buildDripInput,
	CROSS_COST,
	DEPTH_WEIGHT,
	ELBOW_COST,
	installerScore,
	INSTALLER_PRICES,
	parallelRunPairs,
	PARALLEL_RUN_PENALTY,
	scoreNetwork,
	solveDrip,
	SURVEYOR_PRICES,
	TEE_COST,
	validateNetwork
} from './wfc';
import type { DripInput } from './wfc';
import { improveSteiner, routeSteiner, routeSupply } from './steiner';
import { buildLateralInput, lateralStations } from './laterals';
import { buildPlan } from './plan';
import { buildStations } from './stations';
import { sampleYard, sampleZones } from './fixtures/sample-yard';
import { madronaYard, madronaZones } from './fixtures/madrona-yard';

// ---------------------------------------------------------------------------
// The price list
// ---------------------------------------------------------------------------

describe('what the installer is charged for', () => {
	it('prices a junction far above a bend, and a cross above two tees', () => {
		expect(TEE_COST).toBe(8);
		expect(CROSS_COST).toBe(20);
		expect(ELBOW_COST).toBe(2.5);
		expect(DEPTH_WEIGHT).toBe(0.05);
		// The whole point of the repricing: a tee is not a bend, and a cross is
		// worse than the two tees it replaces.
		expect(TEE_COST).toBeGreaterThan(3 * ELBOW_COST);
		expect(CROSS_COST).toBeGreaterThan(2 * TEE_COST);
		// Depth is a tiebreak and nothing more: no reachable depth buys a tee.
		expect(DEPTH_WEIGHT * 100).toBeLessThan(TEE_COST);
	});

	it('adds the terms the price list names, and no others', () => {
		// Two three-cell columns a wall apart, joined only at the top row: two
		// elbows that are also a staircase kink, no tee, two parallel-run pairs,
		// deepest band 3.
		const grid: GridSpec = { origin: [0, 0], cellM: 0.5, cols: 2, rows: 3 };
		const net: DripNetwork = {
			zoneId: 'z',
			grid,
			source: { col: 0, row: 0 },
			cells: [
				{ col: 0, row: 0, connections: E | S, band: 0, emitter: false },
				{ col: 1, row: 0, connections: W | S, band: 1, emitter: false },
				{ col: 0, row: 1, connections: N | S, band: 1, emitter: false },
				{ col: 1, row: 1, connections: N | S, band: 2, emitter: false },
				{ col: 0, row: 2, connections: N, band: 2, emitter: true },
				{ col: 1, row: 2, connections: N, band: 3, emitter: true }
			],
			emitterLph: 4,
			tubingM: 2.5,
			fittings: { elbows: 2, tees: 0, crosses: 0 },
			attempts: 1,
			notes: []
		};
		expect(parallelRunPairs(net)).toBe(2);
		expect(installerScore(net)).toBeCloseTo(
			2.5 + 2 * ELBOW_COST + 2 + 2 * PARALLEL_RUN_PENALTY + 3 * DEPTH_WEIGHT,
			9
		);
		// The surveyor's list is still exactly what it was, non-emitter term and
		// all — the tests that pin it are pinning a live function.
		expect(scoreNetwork(net)).toBeCloseTo(
			2.5 + 2 * 1.5 + 2 + 4 * 0.3 + 2 * PARALLEL_RUN_PENALTY,
			9
		);
		expect(SURVEYOR_PRICES.tee).toBe(SURVEYOR_PRICES.elbow);
		expect(INSTALLER_PRICES.tee).toBeGreaterThan(INSTALLER_PRICES.elbow);
	});
});

// ---------------------------------------------------------------------------
// The bed with teeth: a comb against three strips
// ---------------------------------------------------------------------------

/**
 * A bed 21 cells wide and 4 deep, plants in three close rows at every OTHER
 * column, fed from the corner. The spacing is the whole fixture: plants are
 * two cells apart across the bed and one cell apart down it, so a tooth
 * dropped down a plant column is short and a strip run across the bed spends
 * half its meters on ground with nothing planted in it.
 */
const BED_COLS = 21;
const BED_ROWS = 4;
const bedGrid: GridSpec = { origin: [0, 0], cellM: 0.5, cols: BED_COLS, rows: BED_ROWS };
const plantCols = [...Array(BED_COLS).keys()].filter((c) => c % 2 === 0);
const plantRows = [1, 2, 3];

function bedInput(over: Partial<DripInput> = {}): DripInput {
	const emitters: { col: number; row: number }[] = [];
	for (const col of plantCols) for (const row of plantRows) emitters.push({ col, row });
	return {
		zoneId: 'z-teeth',
		grid: bedGrid,
		passable: new Uint8Array(BED_COLS * BED_ROWS).fill(1),
		source: { col: 0, row: 0 },
		emitters,
		maxBands: BED_COLS + BED_ROWS + 8,
		emitterLph: 4,
		seed: 1,
		...over
	};
}

/** Turn a parent map into the network the scores read. Keys are `row * cols + col`. */
function netFrom(parentOf: Map<number, number>): DripNetwork {
	const cols = BED_COLS;
	const conn = new Map<number, number>();
	for (const key of parentOf.keys()) conn.set(key, 0);
	for (const [key, parent] of parentOf) {
		if (parent < 0) continue;
		const dc = (key % cols) - (parent % cols);
		const dr = ((key / cols) | 0) - ((parent / cols) | 0);
		const bit = dc === 1 ? W : dc === -1 ? E : dr === 1 ? N : S;
		const back = bit === W ? E : bit === E ? W : bit === N ? S : N;
		conn.set(key, (conn.get(key) ?? 0) | bit);
		conn.set(parent, (conn.get(parent) ?? 0) | back);
	}
	const depthOf = (key: number): number => {
		let d = 0;
		for (let k = key; parentOf.get(k)! >= 0; k = parentOf.get(k)!) d++;
		return d;
	};
	const plant = new Set(plantCols.flatMap((c) => plantRows.map((r) => r * cols + c)));
	const cells: DripCell[] = [];
	let bits = 0,
		elbows = 0,
		tees = 0,
		crosses = 0;
	for (const key of [...parentOf.keys()].sort((a, b) => a - b)) {
		const mask = conn.get(key)!;
		const deg = (mask & 1) + ((mask >> 1) & 1) + ((mask >> 2) & 1) + ((mask >> 3) & 1);
		bits += deg;
		if (deg === 2 && mask !== (N | S) && mask !== (E | W)) elbows++;
		else if (deg === 3) tees++;
		else if (deg === 4) crosses++;
		cells.push({
			col: key % cols,
			row: (key / cols) | 0,
			connections: mask,
			band: depthOf(key),
			emitter: plant.has(key)
		});
	}
	return {
		zoneId: 'z-teeth',
		grid: bedGrid,
		source: { col: 0, row: 0 },
		cells,
		emitterLph: 4,
		tubingM: (bits / 2) * bedGrid.cellM,
		fittings: { elbows, tees, crosses },
		attempts: 1,
		notes: []
	};
}

/** The comb: one trunk along the head of the bed, one tooth down each plant column. */
function combNetwork(): DripNetwork {
	const cols = BED_COLS;
	const parentOf = new Map<number, number>();
	parentOf.set(0, -1);
	for (let c = 1; c < cols; c++) parentOf.set(c, c - 1);
	for (const c of plantCols)
		for (let r = 1; r < BED_ROWS; r++) parentOf.set(r * cols + c, (r - 1) * cols + c);
	return netFrom(parentOf);
}

/** Three strips: one run per plant row, all three hung off one riser at the corner. */
function stripNetwork(): DripNetwork {
	const cols = BED_COLS;
	const parentOf = new Map<number, number>();
	parentOf.set(0, -1);
	for (let r = 1; r < BED_ROWS; r++) parentOf.set(r * cols, (r - 1) * cols);
	for (const r of plantRows)
		for (let c = 1; c < cols; c++) parentOf.set(r * cols + c, r * cols + c - 1);
	return netFrom(parentOf);
}

describe('a bed with teeth in it', () => {
	const comb = combNetwork();
	const strips = stripNetwork();

	it('lays the comb with less tubing and far more tees', () => {
		expect(comb.tubingM).toBeLessThan(strips.tubingM);
		// The strips spend real pipe for what they save: more than a tenth again.
		expect(strips.tubingM / comb.tubingM).toBeGreaterThan(1.1);
		expect(comb.fittings.tees).toBeGreaterThanOrEqual(9);
		expect(strips.fittings.tees).toBeLessThanOrEqual(2);
		expect(comb.fittings.tees - strips.fittings.tees).toBeGreaterThanOrEqual(7);
	});

	it('is the comb the surveyor picks and the strips the installer picks', () => {
		// The old price list buys the tubing and pays 1.5 a tee for it.
		expect(scoreNetwork(comb)).toBeLessThan(scoreNetwork(strips));
		// The new one counts what those nine tees cost to cut, and the strips win.
		expect(installerScore(strips)).toBeLessThan(installerScore(comb));
	});

	it('ships fewer tees than a scoreNetwork-selected control, on the same seeds', () => {
		// Both arms solve the same bed at the shipping bound, and differ in one
		// thing: which price list every selector reads. On a bed this tight the
		// sampler cannot beat the deterministic tree on pipe, so what ships is
		// that tree either way — and the installer-priced one cuts one fewer tee
		// for the extra tape it lays, at every seed.
		for (const seed of [1, 4, 9]) {
			const input = bedInput({ seed });
			const shipped = solveDrip(input)!;
			const control = solveDrip(bedInput({ seed, selectBy: 'surveyor' }))!;
			expect(shipped, `seed ${seed}`).not.toBeNull();
			expect(control, `seed ${seed}: control`).not.toBeNull();
			expect(validateNetwork(shipped, input), `seed ${seed}`).toEqual([]);
			const junctions = (net: DripNetwork): number => net.fittings.tees + net.fittings.crosses;
			expect(shipped.fittings.tees, `seed ${seed}: tees`).toBeLessThan(control.fittings.tees);
			expect(junctions(shipped), `seed ${seed}: junctions`).toBeLessThan(junctions(control));
		}
	});
});

// ---------------------------------------------------------------------------
// The sample yard, against the yard as it was priced before
// ---------------------------------------------------------------------------

/** Every routable network in a yard: the drip zones and every station. */
function yardInputs(
	yard: Yard,
	zones: readonly Hydrozone[]
): { label: string; zone: Hydrozone | null; input: DripInput }[] {
	const plan = buildPlan(yard, [...zones], { seed: 7 });
	const stations = buildStations(plan.sprinklers, plan.dripNets, yard.supplyLpm);
	const out: { label: string; zone: Hydrozone | null; input: DripInput }[] = [];
	for (const zone of zones)
		if (zone.method === 'drip')
			out.push({
				label: `drip ${zone.id}`,
				zone,
				input: buildDripInput(zone, yard, { seed: 7 })
			});
	for (const station of lateralStations(stations, plan.sprinklers)) {
		// Laid free of the T-016-01 portal rule, and of the T-023-02 tree-risk
		// price: this file prices two SCORE lists against each other, and a rule
		// or a second price that re-routes both arms would have them answering a
		// different question than the one asked.
		const input = withoutRisk(
			withoutGate(buildLateralInput(station, yard, { seed: 7, manifold: plan.manifold }))
		);
		out.push({ label: `station ${station.id}`, zone: null, input });
	}
	return out;
}

/** The two yards this file prices, each with the inputs that route it. */
const YARDS = [
	['the sample yard', sampleYard, sampleZones],
	['the Madrona yard', madronaYard, madronaZones]
] as const;

/** Whether a zone's emitters ARE the bed — the one shape worth sampling for. */
function isEmitterField(yard: Yard, zone: Hydrozone | null): boolean {
	return (
		zone !== null &&
		yard.plots.some((plot) => plot.kind === 'bed' && zone.plotIds.includes(plot.id))
	);
}

/** Route one network the way the plan routes it: sampler for a field, deterministic for a run. */
function routeLikeThePlan(
	yard: Yard,
	zone: Hydrozone | null,
	input: DripInput
): DripNetwork | null {
	return isEmitterField(yard, zone) ? solveDrip(input) : routeSupply(input);
}

describe('the refinement pass and the score agree on a number', () => {
	it('prices the tree it ships at what the network it emits costs', { timeout: 600_000 }, () => {
		// improveSteiner reads its candidates straight off the standing tree
		// rather than emitting a network for each one. Same terms, same number —
		// and if the two ever part company, the note it wrote says so.
		// Both yards, because since T-014-02 the direction-aware search lays a
		// tree the refinement pass cannot improve on any of the SAMPLE yard's
		// networks — there is no note to read there any more. The Madrona yard
		// is still knotty enough that the pass buys something, which is what
		// keeps this pin pinning a live number.
		let checked = 0;
		const all = YARDS.flatMap(([, yard, zones]) => yardInputs(yard, zones));
		for (const { label, input } of all) {
			const greedy = routeSteiner(input);
			expect(greedy, `${label}: greedy tree`).not.toBeNull();
			const refined = improveSteiner(greedy!, input);
			const note = refined.notes.find((n) => n.startsWith('installer cost: '));
			if (!note) continue;
			const m = note.match(/installer cost: ([\d.]+) → ([\d.]+)/);
			expect(m, `${label}: ${note}`).not.toBeNull();
			expect(Number(m![1]), `${label}: what it started at`).toBeCloseTo(
				installerScore(greedy!, PARALLEL_RUN_PENALTY, input.openGround),
				2
			);
			expect(Number(m![2]), `${label}: what it ships at`).toBeCloseTo(
				installerScore(refined, PARALLEL_RUN_PENALTY, input.openGround),
				2
			);
			checked++;
		}
		expect(checked, 'at least one tree was refined').toBeGreaterThan(0);
	});
});

describe('the yards against the yard as it was priced', () => {
	it('cuts strictly fewer junctions than the control', { timeout: 600_000 }, () => {
		// Both yards, added up. Since T-014-02 the direction-aware search reaches
		// the same tree under either price list on every sample-yard network, so
		// the sample yard alone no longer separates the two lists; the Madrona
		// yard, with its keep-outs and its five valves, still does. Neither yard
		// may go BACKWARDS, which is the part worth holding.
		let shippedJunctions = 0,
			controlJunctions = 0,
			routed = 0;
		for (const [name, yard, zones] of YARDS) {
			let shippedHere = 0,
				controlHere = 0;
			for (const { label, zone, input } of yardInputs(yard, zones)) {
				const shipped = routeLikeThePlan(yard, zone, input);
				// The control is the same yard with every selector reading the price
				// list T-014-01 replaced: `scoreNetwork`, 1.5 a tee, 1.5 a bend.
				const control = routeLikeThePlan(yard, zone, { ...input, selectBy: 'surveyor' });
				expect(shipped, `${name} ${label}: routed`).not.toBeNull();
				expect(control, `${name} ${label}: control routed`).not.toBeNull();
				expect(validateNetwork(shipped!, input, yard), `${name} ${label}`).toEqual([]);
				shippedHere += shipped!.fittings.tees + shipped!.fittings.crosses;
				controlHere += control!.fittings.tees + control!.fittings.crosses;
				routed++;
			}
			expect(shippedHere, `${name}: no worse than the control`).toBeLessThanOrEqual(controlHere);
			shippedJunctions += shippedHere;
			controlJunctions += controlHere;
		}
		expect(routed).toBeGreaterThan(2);
		expect(controlJunctions).toBeGreaterThan(0);
		expect(shippedJunctions).toBeLessThan(controlJunctions);
	});
});
