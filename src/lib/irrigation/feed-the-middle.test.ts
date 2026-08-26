/**
 * Feed the middle (T-016-02).
 *
 * An end-fed run of eight heads pushes the whole valve's flow down the whole
 * length of the lateral, and the last head pays for every meter of it. The
 * plumber's move is a T into the interior: each side then carries about half
 * the heads over about half the length, and since friction goes as
 * flow^1.852 × length the worst path collapses. One tee, hugely earned.
 *
 * The fixture is that argument and nothing else: eight heads in a straight
 * line down a strip of lawn, a valve on the grass's edge, and the same
 * geometry laid twice — once as the run ships, once with its feed forced to
 * the end of the line, which is the layout the pass exists to beat.
 *
 * Then the sample yard, where the question is the other one: does holding
 * every station to the pressure it can get cost the person installing it
 * anything. It should not, and where it does the trade has to be written down
 * in words a person can read.
 */
import { describe, expect, it } from 'vitest';
import type { Hydrozone, Plot, SprinklerHead, Yard } from './types';
import { rectRing } from './geometry';
import {
	buildLateralInput,
	routeLaterals,
	LATERAL_PIPE_CLASS,
	materializeLaterals
} from './laterals';
import type { LateralOptions, LateralStation } from './laterals';
import { routeSupply } from './steiner';
import { chooseFeedPoint, pinPortal } from './feed-choice';
import { pressureSpreadKPa, worstPathLossKPa } from './feed-point';
import { ZONE_VARIATION_FRACTION, auditLateral } from './hydraulic-audit';
import { installerScore, validateNetwork } from './wfc';
import { tapPressureKPa } from './supply';
import { buildPlan } from './plan';
import { sampleYard, sampleZones } from './fixtures/sample-yard';

// ---------------------------------------------------------------------------
// The constructed fixture: eight heads in a line
// ---------------------------------------------------------------------------

const HEADS = 8;
/** Head spacing down the line, meters. */
const SPACING = 4;
/** What one head draws, Lpm — an ordinary spray on a big station. */
const FLOW_LPM = 5.5;
const X0 = 5;
/** The strip of lawn: one raster row deep, so every cell of it is its own edge. */
const LAWN_Y = 10;
const LAWN_DEEP = 1.2;
const HEAD_Y = 10.2;
/**
 * What the valve is fed at, kPa. Low on purpose: the even-watering band is a
 * FRACTION of what the heads see, so a yard at 483 kPa can carry a spread this
 * run cannot afford at 200.
 */
const INLET_KPA = 200;

const zones: Hydrozone[] = [
	{
		id: 'z-strip',
		name: 'Strip lawn',
		method: 'spray',
		plotIds: ['strip'],
		regimen: { minutes: 10, runsPerWeek: 3 }
	}
];

/** The yard and its one station, with the valve standing beside `valveX`. */
function straightRun(valveX: number): { yard: Yard; station: LateralStation } {
	const plots: Plot[] = [
		{ id: 'strip', name: 'Strip lawn', kind: 'lawn', ring: rectRing(3, LAWN_Y, 34, LAWN_DEEP) }
	];
	const yard: Yard = {
		id: 'straight-run',
		name: 'Straight run',
		size: [40, 20],
		plots,
		poc: [valveX, 5],
		supplyLpm: 90,
		soil: 'loam'
	};
	const heads: SprinklerHead[] = [];
	for (let k = 0; k < HEADS; k++)
		heads.push({
			id: `h${k}`,
			zoneId: 'z-strip',
			plotId: 'strip',
			at: [X0 + k * SPACING, HEAD_Y],
			modelId: 'spray',
			radiusM: 2,
			arcStartDeg: 0,
			arcDeg: 360,
			flowLpm: FLOW_LPM
		});
	return { yard, station: { id: 'z-strip-s1', zoneId: 'z-strip', heads, rows: [] } };
}

const OPTS: LateralOptions = { zones, inletKPa: INLET_KPA };
const flows = { cls: LATERAL_PIPE_CLASS };

/** How many tees a network cuts. */
function tees(net: { cells: { connections: number }[] }): number {
	let n = 0;
	for (const cell of net.cells) {
		const c = cell.connections;
		if ((c & 1) + ((c >> 1) & 1) + ((c >> 2) & 1) + ((c >> 3) & 1) === 3) n++;
	}
	return n;
}

/** The cell of the lawn the first head stands in — where an end feed comes in. */
function endCellOf(yard: Yard, station: LateralStation): number {
	const grid = buildLateralInput(station, yard, OPTS).grid;
	const col = Math.floor((X0 - grid.origin[0]) / grid.cellM);
	const row = Math.floor((HEAD_Y - grid.origin[1]) / grid.cellM);
	return row * grid.cols + col;
}

/** The same geometry with the feed forced to the end of the line — the control. */
function endFedControl(yard: Yard, station: LateralStation) {
	const input = buildLateralInput(station, yard, OPTS);
	const gate = input.portals!;
	const cell = endCellOf(yard, station);
	const pinned = pinPortal(input, gate, gate.areaOf[cell], cell);
	const net = routeSupply(pinned, { tubing: LATERAL_PIPE_CLASS, forceGate: true });
	return { input, gate, cell, net: net! };
}

describe('a straight eight-head lateral, teed into its interior', () => {
	// The valve stands beside the middle of the line, which is where a valve box
	// on this strip would go: the run then has an interior to tee into.
	const MID_X = X0 + ((HEADS - 1) * SPACING) / 2;

	it('beats the end-fed control on the worst path, for exactly one more tee', () => {
		const { yard, station } = straightRun(MID_X);
		const shipped = routeLaterals([station], yard, OPTS)[0].net!;
		const control = endFedControl(yard, station).net;

		const shippedLoss = worstPathLossKPa(shipped, flows);
		const controlLoss = worstPathLossKPa(control, flows);
		expect(controlLoss).toBeGreaterThan(0);
		expect(shippedLoss).toBeLessThanOrEqual(0.5 * controlLoss);
		expect(tees(shipped)).toBe(tees(control) + 1);
		// The tee is in the RUN's interior, not at either of its ends: the water
		// arrives somewhere it can go two ways.
		const spine = shipped.cells.filter((c) => c.band === 0);
		expect(spine).toHaveLength(1);
		expect(pressureSpreadKPa(shipped, flows)).toBeLessThan(pressureSpreadKPa(control, flows) * 0.5);
	});

	it('is a tree the validator is happy with, and the same one every time', () => {
		const { yard, station } = straightRun(MID_X);
		const input = buildLateralInput(station, yard, OPTS);
		const once = routeLaterals([station], yard, OPTS)[0].net!;
		const twice = routeLaterals([station], yard, OPTS)[0].net!;
		expect(validateNetwork(once, input, yard)).toEqual([]);
		expect(twice.cells).toEqual(once.cells);
		expect(twice.source).toEqual(once.source);
	});

	it('moves a feed that was forced to the end, and says what that bought', () => {
		const { yard, station } = straightRun(MID_X);
		const { input, net: control } = endFedControl(yard, station);
		const choice = chooseFeedPoint(input, control, {
			pressure: { cls: LATERAL_PIPE_CLASS, inletKPa: INLET_KPA },
			route: { tubing: LATERAL_PIPE_CLASS }
		});
		expect(choice.moved).toBe(true);
		expect(choice.worstLossKPa.after).toBeLessThanOrEqual(0.5 * choice.worstLossKPa.before);
		expect(choice.spreadKPa.after).toBeLessThan(choice.spreadKPa.before);
		expect(tees(choice.net)).toBe(tees(control) + 1);
		// The trade, in the words the ticket asks for.
		expect(choice.notes[0]).toMatch(/^tee added at mid-run: spread \d+ kPa → \d+ kPa$/);
		expect(choice.net.notes).toContain(choice.notes[0]);
		// And it clears the bar it has to clear: priced the way it gets
		// installed, pressure term and all, the moved feed is the cheaper run.
		const priced = (n: typeof control) =>
			installerScore(n, undefined, undefined, {
				cls: LATERAL_PIPE_CLASS,
				inletKPa: INLET_KPA
			});
		expect(priced(choice.net)).toBeLessThan(priced(control));
	});

	it('cuts no tee at all when the valve stands at the run’s own end', () => {
		// The plumber's move is about where the water ENTERS, not about tees for
		// their own sake. With the valve beside the first head there is no
		// interior to tee into that the water does not have to be dragged past
		// first, so the pass leaves the run end-fed — and cuts nothing.
		const { yard, station } = straightRun(X0);
		const shipped = routeLaterals([station], yard, OPTS)[0].net!;
		// The control is the same run with the pass turned off. (It used to be
		// `endFedControl`, the run pinned to cross at the first head's cell;
		// since T-023-01 that pin is a different run from the free one, because
		// a lateral held straight past its heads by their swing pipe no longer
		// has to come to the first head's cell at all. The question here was
		// never about the pin.)
		const control = routeLaterals([station], yard, { ...OPTS, feedPoint: false })[0].net!;
		expect(tees(shipped)).toBe(0);
		expect(tees(control)).toBe(0);
		// Re-pinned this session (T-026-02). The two arms used to be the same run
		// to the last decimal and the pass wrote nothing at all. Now the
		// constructed shapes are allowed a cell of raster doubling before the
		// duel refuses them (steiner.ts `bestOfShapes`), the arm the pass
		// re-routes settles a cell over, and it is a real cell: the worst path
		// loses three kPa less on a 200 kPa inlet. So the claim this test holds
		// is the one it was always about — the pass never buys a TEE on a run
		// its valve already stands at the end of — and where it moves the
		// crossing at all it says what that bought, in kPa and on the bill.
		expect(worstPathLossKPa(shipped, flows)).toBeLessThanOrEqual(
			worstPathLossKPa(control, flows) + 1e-9
		);
		const notes = routeLaterals([station], yard, OPTS)[0].notes;
		for (const note of notes) expect(note).toMatch(/kPa|tees/);
	});
});

// ---------------------------------------------------------------------------
// The sample yard
// ---------------------------------------------------------------------------

describe('the sample yard, station by station', () => {
	const plan = buildPlan(sampleYard, sampleZones, { seed: 1 });
	const control = buildPlan(sampleYard, sampleZones, { seed: 1, feedPoint: false });
	const inletKPa = tapPressureKPa(sampleYard);

	it('waters every station inside the even-watering band', () => {
		expect(plan.laterals.length).toBeGreaterThan(0);
		for (const lateral of plan.laterals) {
			if (!lateral.net) continue;
			const audit = auditLateral(materializeLaterals(lateral, sampleYard), sampleYard, inletKPa);
			const seen = materializeLaterals(lateral, sampleYard)
				.devices.map((d) => audit.nodePressures.get(d.id))
				.filter((kPa): kPa is number => kPa !== undefined);
			expect(seen.length, lateral.stationId).toBeGreaterThan(0);
			const avg = seen.reduce((a, b) => a + b, 0) / seen.length;
			const spread = Math.max(...seen) - Math.min(...seen);
			expect(spread, `${lateral.stationId} spread`).toBeLessThanOrEqual(
				ZONE_VARIATION_FRACTION * avg
			);
			// And the audit agrees with the raster-level number this pass chose by.
			expect(audit.violations.filter((v) => v.kind === 'zone-variation')).toEqual([]);
		}
	});

	it('never costs the installer more than the run it replaced', () => {
		const pressure = { cls: LATERAL_PIPE_CLASS, inletKPa };
		expect(plan.laterals).toHaveLength(control.laterals.length);
		for (let i = 0; i < plan.laterals.length; i++) {
			const shipped = plan.laterals[i].net;
			const was = control.laterals[i].net;
			expect(plan.laterals[i].stationId).toBe(control.laterals[i].stationId);
			if (!shipped || !was) {
				expect(shipped === null).toBe(was === null);
				continue;
			}
			// The pressure term is inside this price, so a run that moved its feed
			// moved it because the trade was worth it.
			expect(
				installerScore(shipped, undefined, undefined, pressure),
				plan.laterals[i].stationId
			).toBeLessThanOrEqual(installerScore(was, undefined, undefined, pressure) + 1e-9);
		}
	});

	it('lays the same yard twice from one seed', () => {
		const again = buildPlan(sampleYard, sampleZones, { seed: 1 });
		expect(again.laterals.map((l) => l.net?.cells)).toEqual(plan.laterals.map((l) => l.net?.cells));
	});
});
