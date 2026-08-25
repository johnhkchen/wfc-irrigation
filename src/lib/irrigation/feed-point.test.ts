/**
 * Pressure, priced (T-016-02).
 *
 * The arithmetic first, on hand-built runs where the answer can be written out
 * in closed form: what a network's worst path really loses, how far apart that
 * leaves its devices, and when that spread is wider than the band NRCS asks
 * for. Then the term itself — `installerScore` charging
 * {@link PRESSURE_PENALTY} a kPa past the band, and nothing at all inside it,
 * so a tee that fixes an uneven run wins and a tee that fixes nothing loses.
 *
 * The straight run is the whole argument in one fixture. End-fed, every cell
 * of it carries the flow of everything past it and the last emitter pays for
 * the lot. Fed in the MIDDLE, each side carries about half over about half,
 * and since friction goes as flow^1.852 the worst path collapses.
 */
import { describe, expect, it } from 'vitest';
import type { DripCell, DripNetwork, GridSpec } from './types';
import { E, N, S, W } from './types';
import { ZONE_VARIATION_FRACTION, frictionLossKPa } from './hydraulic-audit';
import {
	bandExcessKPa,
	pipePressure,
	pressureSpreadKPa,
	trunkSpine,
	worstPathLossKPa
} from './feed-point';
import { PRESSURE_PENALTY, TEE_COST, installerScore } from './wfc';
import { LATERAL_PIPE_CLASS } from './laterals';

const CLS = LATERAL_PIPE_CLASS;
const flows = { cls: CLS };
/** One head's draw, Lph — 5.5 Lpm, an ordinary spray. */
const Q = 5.5 * 60;
/** Four meters between heads, nine of them: an ordinary 32 m lateral. */
const CELL_M = 4;
const RUN = 9;

const grid: GridSpec = { origin: [0, 0], cellM: CELL_M, cols: RUN, rows: 2 };

/** A straight run of `RUN` emitters, one per cell, fed at `sourceCol`. */
function straightRun(sourceCol: number): DripNetwork {
	const cells: DripCell[] = [];
	for (let col = 0; col < RUN; col++) {
		const connections = (col > 0 ? W : 0) | (col < RUN - 1 ? E : 0);
		cells.push({
			col,
			row: 0,
			connections,
			band: Math.abs(col - sourceCol),
			emitter: true,
			emitterLph: Q
		});
	}
	return {
		zoneId: 'z',
		grid,
		source: { col: sourceCol, row: 0 },
		cells,
		emitterLph: Q,
		tubingM: (RUN - 1) * CELL_M,
		fittings: { elbows: 0, tees: 0, crosses: 0 },
		attempts: 1,
		notes: []
	};
}

/** Friction down one cell-step carrying `heads` heads' worth of water. */
const step = (heads: number): number => frictionLossKPa(CLS, heads * Q, CELL_M);

describe('what a run loses on its worst path', () => {
	it('rolls the flow up the tree and prices every step of it', () => {
		const walk = pipePressure(straightRun(0), flows);
		// The pipe feeding cell k carries everything from k outwards.
		for (let col = 1; col < RUN; col++)
			expect(walk.carriedLph.get(col), `cell ${col}`).toBeCloseTo((RUN - col) * Q, 9);
		// The source cell is the root: it has no pipe feeding it, so no loss.
		expect(walk.lossKPa.get(0)).toBe(0);
		expect(walk.lossKPa.get(2)).toBeCloseTo(step(RUN - 1) + step(RUN - 2), 9);
	});

	it('reports the loss down to the thirstiest end of an end-fed run', () => {
		const endFed = straightRun(0);
		let expected = 0;
		for (let heads = 1; heads < RUN; heads++) expected += step(heads);
		expect(worstPathLossKPa(endFed, flows)).toBeCloseTo(expected, 9);
		// Every device hangs off one inlet, so the spread IS the worst path here:
		// the emitter in the source cell has lost nothing at all.
		expect(pressureSpreadKPa(endFed, flows)).toBeCloseTo(expected, 9);
	});

	it('collapses when the same run is fed in the middle', () => {
		const endFed = worstPathLossKPa(straightRun(0), flows);
		const midFed = worstPathLossKPa(straightRun((RUN - 1) / 2), flows);
		let arm = 0;
		for (let heads = 1; heads <= (RUN - 1) / 2; heads++) arm += step(heads);
		expect(midFed).toBeCloseTo(arm, 9);
		// Half the heads over half the length, at flow^1.852 — the four-fold the
		// plumber's move is bought for.
		expect(midFed).toBeLessThan(endFed * 0.5);
	});

	it('walks the spine of the worst path, source first', () => {
		expect(trunkSpine(straightRun(0), flows)).toEqual([...Array(RUN).keys()]);
		// Fed in the middle, both arms tie on loss; the walk's own order settles
		// it, and it settles it the same way every time.
		const mid = (RUN - 1) / 2;
		expect(trunkSpine(straightRun(mid), flows)).toHaveLength(mid + 1);
		expect(trunkSpine(straightRun(mid), flows)).toEqual(trunkSpine(straightRun(mid), flows));
	});

	it('has nothing to say about a run with no devices on it', () => {
		const bare = straightRun(0);
		for (const cell of bare.cells) {
			cell.emitter = false;
			delete cell.emitterLph;
		}
		bare.emitterLph = 0;
		expect(worstPathLossKPa(bare, flows)).toBe(0);
		expect(pressureSpreadKPa(bare, flows)).toBe(0);
	});
});

describe('the even-watering band', () => {
	const endFed = straightRun(0);
	const spread = pressureSpreadKPa(endFed, flows);

	it('charges nothing while the devices agree closely enough', () => {
		// Fed at 483 kPa this run's spread is a small fraction of what its heads
		// see, which is exactly the case the term must stay silent about.
		expect(bandExcessKPa(endFed, flows, 483)).toBe(0);
		expect(installerScore(endFed, 0, undefined, { cls: CLS, inletKPa: 483 })).toBeCloseTo(
			installerScore(endFed, 0),
			9
		);
	});

	it('charges the kPa past the band, and only those', () => {
		const inletKPa = 200;
		const losses = [...pipePressure(endFed, flows).drawLph.keys()].map((i) =>
			pipePressure(endFed, flows).lossKPa.get(i)!
		);
		const avg = inletKPa - losses.reduce((a, b) => a + b, 0) / losses.length;
		const excess = spread - ZONE_VARIATION_FRACTION * avg;
		expect(excess).toBeGreaterThan(0);
		expect(bandExcessKPa(endFed, flows, inletKPa)).toBeCloseTo(excess, 9);
		expect(installerScore(endFed, 0, undefined, { cls: CLS, inletKPa })).toBeCloseTo(
			installerScore(endFed, 0) + PRESSURE_PENALTY * excess,
			9
		);
	});

	it('is worth a tee on this run, and no tee on an even one', () => {
		const inletKPa = 200;
		const priced = (net: DripNetwork): number =>
			installerScore(net, 0, undefined, { cls: CLS, inletKPa });
		// The same pipe fed in the middle: one more fitting, a quarter of the
		// unevenness. The pressure term has to be big enough to pay for the tee.
		const midFed = straightRun((RUN - 1) / 2);
		expect(priced(endFed) - priced(midFed)).toBeGreaterThan(TEE_COST);
		// The pipe alone cannot tell these two apart: same meters, same fittings,
		// and only the depth nudge between them — far less than a tee is worth.
		// Everything that buys the move is the pressure.
		expect(Math.abs(installerScore(endFed, 0) - installerScore(midFed, 0))).toBeLessThan(TEE_COST);
		// And a fitting nobody's pressure needed still loses. This run already
		// waters evenly at 483 kPa, so a tee cut into it — a stub off the middle
		// — is priced at what it costs and earns nothing back.
		const stubbed = straightRun(0);
		stubbed.cells[(RUN - 1) / 2].connections |= S;
		stubbed.cells.push({ col: (RUN - 1) / 2, row: 1, connections: N, band: RUN, emitter: false });
		stubbed.tubingM += CELL_M;
		const even = { cls: CLS, inletKPa: 483 };
		expect(installerScore(stubbed, 0, undefined, even)).toBeGreaterThan(
			installerScore(endFed, 0, undefined, even) + TEE_COST
		);
		expect(PRESSURE_PENALTY).toBe(1.5);
	});
});
