/**
 * T-020-03 — the looped header: a return header at the far end of the rows, so
 * every row is fed from both sides.
 *
 * Three things are being pinned here and they are worth naming apart:
 *
 * 1. **The loop is a loop, and the network is still a tree.** The return
 *    header lives on `DripNetwork.closureSegments` (types.ts) and nowhere in
 *    the cells, so `validateNetwork` walks exactly what it always walked and
 *    stays green — the closure never enters the band walk.
 * 2. **It is only ever taken when it is earned.** The looped candidate is
 *    priced by `installerScore` with its pressure term, against the open
 *    ladder, and the two constructed fixtures below take that both ways: a bed
 *    with 30 m rows where the loop wins, and the same bed with short rows
 *    where it does not.
 * 3. **What it costs is really counted.** Its meters and its fittings reach
 *    the parts list through `materialize`, its ground reaches the trench
 *    ledger through `recordTrench`, and it lives entirely below the zone's
 *    control-zone kit (T-016-04).
 */
import { describe, expect, it } from 'vitest';
import type { DripInput } from './wfc';
import { buildDripInput, installerScore, validateNetwork } from './wfc';
import { routeHeaderStrips } from './strips';
import { pressureSpreadKPa, worstPathLossKPa } from './feed-point';
import { materialize, KIT_NODE_ID } from './materialize';
import { openGround, recordTrench, trenchLedger } from './trenches';
import { dripDrawing } from './drip-path';
import type { DripPartRef, DripSystem } from './components';
import type { Hydrozone, Yard } from './types';
import { sampleYard, sampleZones } from './fixtures/sample-yard';
import { crescentYard, crescentZones } from './fixtures/crescent-yard';

// ---------------------------------------------------------------------------
// A bed built to make the question sharp
// ---------------------------------------------------------------------------

/** The pipe the constructed bed is laid in, and what its tap holds. */
const CLS = 'lateral-13mm';
const INLET_KPA = 150;
const CELL_M = 0.5;
/** Three strips: wide enough to be a ladder, narrow enough to read by hand. */
const STRIP_COLS = 3;

/**
 * A plain rectangular bed, `rowsLong` cells deep, three strips wide, with the
 * tap at the corner outside it.
 *
 * The one thing that varies is how LONG the rows are, because that is the only
 * thing the loop is about: a row's worst path is what a second header halves.
 * The draw per cell is deliberately a real one for a thirsty bed rather than a
 * tape outlet — 14 Lph, a shrub's worth — so the friction down 30 m of ½″ line
 * is a number a person would actually have to do something about.
 */
function bed(rowsLong: number, lph = 14): DripInput {
	const cols = STRIP_COLS + 2;
	const rows = rowsLong + 2;
	const emitters: DripInput['emitters'] = [];
	for (let r = 1; r <= rowsLong; r++)
		for (let c = 1; c <= STRIP_COLS; c++) emitters.push({ col: c, row: r });
	return {
		zoneId: 'z-probe',
		grid: { origin: [0, 0], cellM: CELL_M, cols, rows },
		passable: new Uint8Array(cols * rows).fill(1),
		source: { col: 0, row: 0 },
		emitters,
		maxBands: 400,
		emitterLph: lph,
		lossRail: { cls: CLS, flowLph: lph, budgetKPa: INLET_KPA }
	};
}

/** The bed as a plot and a zone, so the layout can be turned into parts. */
function bedYard(input: DripInput): { yard: Yard; zone: Hydrozone } {
	const w = input.grid.cols * CELL_M;
	const h = input.grid.rows * CELL_M;
	const yard: Yard = {
		id: 'y-probe',
		name: 'probe',
		size: [w, h],
		poc: [0, 0],
		supplyLpm: 30,
		soil: 'loam',
		plots: [
			{
				id: 'p-bed',
				name: 'the long bed',
				kind: 'bed',
				ring: [
					[0, 0],
					[w, 0],
					[w, h],
					[0, h]
				]
			}
		]
	};
	const zone: Hydrozone = {
		id: input.zoneId,
		name: 'the long bed',
		method: 'drip',
		plotIds: ['p-bed'],
		regimen: { minutes: 30, runsPerWeek: 3 }
	};
	return { yard, zone };
}

const flows = { cls: CLS } as const;
const score = (net: Parameters<typeof installerScore>[0]): number =>
	installerScore(net, undefined, undefined, { cls: CLS, inletKPa: INLET_KPA });

/** The two numbers a looped note records: the spread before and after. */
function spreadNote(notes: readonly string[]): { before: number; after: number; text: string } {
	const text = notes.find((n) => /spread \d+→\d+ kPa/.test(n));
	if (!text) throw new Error(`no note records a spread:\n${notes.join('\n')}`);
	const [, before, after] = /spread (\d+)→(\d+) kPa/.exec(text)!;
	return { before: Number(before), after: Number(after), text };
}

// ---------------------------------------------------------------------------
// A long-row bed: the loop wins
// ---------------------------------------------------------------------------

describe('a bed with 30 m rows closes its ladder', () => {
	const input = bed(60);
	const net = routeHeaderStrips(input)!;

	it('ships the looped layout', () => {
		expect(net).not.toBeNull();
		expect(net.closureSegments).toBeDefined();
		// Three strips: two legs of return header, closing on an elbow at each
		// end with one tee at the strip end between them.
		expect(net.closureSegments).toHaveLength(STRIP_COLS - 1);
		const joints = net.closureSegments!.flatMap((leg) => [leg.startFitting, leg.endFitting]);
		expect(joints.filter((j) => j === 'elbow')).toHaveLength(2);
		expect(joints.filter((j) => j === 'tee')).toHaveLength(STRIP_COLS - 2);
	});

	it('records what the loop did to the pressure, in kPa and not in counts', () => {
		const { before, after, text } = spreadNote(net.notes);
		expect(text).toContain('looped header:');
		expect(text).toMatch(/looped header: spread 32→15 kPa/);
		// The criterion asks for a drop of at least 40%: it drops by 53%.
		expect(after).toBeLessThanOrEqual(before * 0.6);
		expect(before).toBeGreaterThan(after);
	});

	it('is chosen because the score says so, pressure term and all', () => {
		const open = routeHeaderStrips({ ...input, lossRail: undefined })!;
		expect(open.closureSegments).toBeUndefined();
		expect(score(net)).toBeLessThan(score(open));
		// And the loop really is the cheaper PIPE nowhere: it costs more
		// hardware and wins on pressure alone.
		expect(installerScore(net)).toBeGreaterThan(installerScore(open));
	});

	it('halves the worst path the way feeding from both ends does', () => {
		const open = routeHeaderStrips({ ...input, lossRail: undefined })!;
		expect(worstPathLossKPa(net, flows)).toBeLessThan(worstPathLossKPa(open, flows));
		expect(pressureSpreadKPa(net, flows)).toBeLessThan(pressureSpreadKPa(open, flows) * 0.6);
	});

	it('is still the tree the validator accepts — the closure never enters the walk', () => {
		expect(validateNetwork(net, input)).toEqual([]);
		const open = routeHeaderStrips({ ...input, lossRail: undefined })!;
		// Identical cells: a closure is pipe, not cells, so the band walk, the
		// parent rule and the recounted fittings are untouched by it.
		expect(net.cells).toEqual(open.cells);
		expect(net.fittings).toEqual(open.fittings);
		expect(net.tubingM).toBe(open.tubingM);
	});

	it('gives the same network twice', () => {
		expect(routeHeaderStrips(bed(60))).toEqual(net);
	});
});

// ---------------------------------------------------------------------------
// A short-row bed: the open ladder stays
// ---------------------------------------------------------------------------

describe('a bed with short rows keeps its open ladder', () => {
	const input = bed(20);
	const net = routeHeaderStrips(input)!;

	it('lays no return header', () => {
		expect(net.closureSegments).toBeUndefined();
	});

	it('says what closing it would have cost, and what it would have bought', () => {
		const { before, after, text } = spreadNote(net.notes);
		expect(text).toContain('open ladder kept:');
		expect(text).toContain('return header');
		// There is a real drop on offer — the loop is not refused because it
		// does nothing — it is refused because it does not do enough.
		expect(after).toBeLessThan(before);
	});

	it('is the tree the validator accepts', () => {
		expect(validateNetwork(net, input)).toEqual([]);
	});
});

// ---------------------------------------------------------------------------
// What the return header costs, counted where costs are counted
// ---------------------------------------------------------------------------

describe('the return header is bought, dug and drawn', () => {
	const input = bed(60);
	const looped = routeHeaderStrips(input)!;
	const open = routeHeaderStrips({ ...input, lossRail: undefined })!;
	const { yard, zone } = bedYard(input);
	const withLoop = materialize(looped, zone, yard);
	const without = materialize(open, zone, yard);

	const metersOf = (system: DripSystem): number =>
		system.segments.reduce((sum, s) => sum + s.lengthM, 0);
	const returnM = looped.closureSegments!.reduce((sum, leg) => sum + leg.lengthM, 0);

	it('adds its meters to the parts list, and only its meters', () => {
		expect(returnM).toBeCloseTo((STRIP_COLS - 1) * CELL_M, 9);
		expect(metersOf(withLoop) - metersOf(without)).toBeCloseTo(returnM, 9);
	});

	it('adds the closing fittings the legs name', () => {
		const count = (system: DripSystem, kind: string): number =>
			system.fittings.filter((f) => f.kind === kind).length;
		expect(count(withLoop, 'tee') - count(without, 'tee')).toBe(STRIP_COLS - 2);
		// The two closing fittings at the ends of the run are elbows — and the
		// bend rules get their say about which of those the poly simply sweeps
		// (bends.ts), exactly as they do for every other corner on the plan.
		const closing =
			count(withLoop, 'elbow') - count(without, 'elbow') + (withLoop.bends - without.bends);
		expect(closing).toBe(2);
	});

	it('hangs entirely below the zone kit — the T-016-04 step-down still holds', () => {
		const parentOf = new Map<string, DripPartRef>();
		for (const e of withLoop.edges) parentOf.set(`${e.child.kind}:${e.child.id}`, e.parent);
		const belowKit = (ref: DripPartRef): boolean => {
			for (let at: DripPartRef | undefined = ref, hops = 0; at && hops < 10_000; hops++) {
				if (at.kind === 'kit' && at.id === KIT_NODE_ID) return true;
				at = parentOf.get(`${at.kind}:${at.id}`);
			}
			return false;
		};
		// Every part the loop added, and every part at all: nothing floats.
		for (const segment of withLoop.segments)
			expect(belowKit({ kind: 'segment', id: segment.id }), segment.id).toBe(true);
		for (const fitting of withLoop.fittings)
			expect(belowKit({ kind: 'fitting', id: fitting.id }), fitting.id).toBe(true);
	});

	it('claims its ground in the trench ledger like any other run', () => {
		const withRun = openGround(input.grid);
		recordTrench(withRun, 'the loop', looped);
		const withoutRun = openGround(input.grid);
		recordTrench(withoutRun, 'the loop', open);
		// Two legs along the far edge of the bed are two edges of ground that
		// the open ladder never opens.
		expect(trenchLedger(withRun).totalM).toBeCloseTo(trenchLedger(withoutRun).totalM + returnM, 9);
	});

	it('is drawn: the drawing carries a run for every leg', () => {
		// The closure is outside the cell tree, so it can only appear on the
		// drawing if the drawing goes looking for it.
		expect(dripDrawing(looped).runs.length - dripDrawing(open).runs.length).toBe(
			looped.closureSegments!.length
		);
	});
});

// ---------------------------------------------------------------------------
// The yard's own beds, re-evaluated
// ---------------------------------------------------------------------------

describe('the fence bed and the crescent bed re-evaluate', () => {
	it('the fence bed keeps its open ladder, and the pressure says why', () => {
		const zone = sampleZones.find((z) => z.id === 'z-bed')!;
		const input = buildDripInput(zone, sampleYard, { seed: 7 });
		const net = routeHeaderStrips(input)!;
		expect(net.closureSegments).toBeUndefined();
		// 18 m of ½″ line carrying 3 strips of 2.2 Lph tape outlets loses a
		// fraction of a kPa end to end: there is no unevenness for a second
		// header to take out, so the loop is pure cost.
		expect(pressureSpreadKPa(net, { cls: 'lateral-13mm' })).toBeLessThan(1);
		expect(spreadNote(net.notes).text).toContain('open ladder kept:');
		expect(validateNetwork(net, input, sampleYard)).toEqual([]);
	});

	it('the crescent bed keeps its open contour rows, and the pressure says why', () => {
		const yard = crescentYard();
		const zone = crescentZones().find((z) => z.id === 'z-crescent-bed')!;
		const input = buildDripInput(zone, yard, { seed: 7 });
		const net = routeHeaderStrips(input)!;
		expect(net.closureSegments).toBeUndefined();
		expect(pressureSpreadKPa(net, { cls: 'lateral-13mm' })).toBeLessThan(1);
		const { text } = spreadNote(net.notes);
		expect(text).toContain('open ladder kept:');
		// Closing a curved bed carries each row on along its own offset curve
		// back to the header's other crossing — 9 m of dripline and four tees.
		expect(text).toMatch(/9\.\d\d m of return header in 4 legs, 0 elbows and 4 tees/);
		expect(validateNetwork(net, input, yard)).toEqual([]);
	});
});
