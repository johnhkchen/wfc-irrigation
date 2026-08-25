import { describe, expect, it } from 'vitest';
import { TAPE_ROW_SPACING_M, layoutTape, tapeHeaderAnchor } from './tape';
import { TAPE_SPEC } from './components';
import { buildDripInput } from './wfc';
import { pointInRing, rectRing } from './geometry';
import { sampleYard, sampleZones } from './fixtures/sample-yard';
import type { Plot, Vec2, Yard } from './types';

const bed = sampleYard.plots.find((p) => p.id === 'fence-bed')!;
const bedZone = sampleZones.find((z) => z.id === 'z-bed')!;

describe('layoutTape on the sample yard fence bed', () => {
	const layout = layoutTape(bed, bedZone, sampleYard);

	it('is the raised bed the ticket assumes: 1.2 x 18 m of loam', () => {
		expect(bed.raisedCm).toBe(30);
		expect(sampleYard.soil).toBe('loam');
		expect(TAPE_ROW_SPACING_M.loam).toBe(0.45);
		// Tighter in sand, wider in clay — water there moves down, not sideways.
		expect(TAPE_ROW_SPACING_M.sand).toBeLessThan(TAPE_ROW_SPACING_M.loam);
		expect(TAPE_ROW_SPACING_M.clay).toBeGreaterThan(TAPE_ROW_SPACING_M.loam);
	});

	it('lays three rows at a 0.4 m cross pitch', () => {
		expect(layout.zoneId).toBe('z-bed');
		expect(layout.plotId).toBe('fence-bed');
		expect(layout.rows).toHaveLength(3); // round(1.2 / 0.45)
		expect(layout.rowSpacingM).toBeCloseTo(0.4, 9);
		// The bed's west edge is x = 0.4, so rows sit half a pitch in from it.
		const across = layout.rows.map((r) => r.start[0] - 0.4).sort((a, b) => a - b);
		expect(across[0]).toBeCloseTo(0.2, 2);
		expect(across[1]).toBeCloseTo(0.6, 2);
		expect(across[2]).toBeCloseTo(1.0, 2);
	});

	it('heads off the north short edge — the one nearest the tap', () => {
		expect(sampleYard.poc).toEqual([22.4, 6.8]);
		expect(tapeHeaderAnchor(bed, sampleYard)[1]).toBeCloseTo(1, 9);
		expect(layout.header.from[1]).toBeLessThan(2);
		expect(layout.header.to[1]).toBeLessThan(2);
		expect(layout.header.lengthM).toBeCloseTo(0.8, 9); // two pitches across
		// Every flush end is at the far, southern end of the bed.
		const flushEnds = layout.system.fittings.filter((f) => f.kind === 'flush-end');
		expect(flushEnds).toHaveLength(3);
		for (const f of flushEnds) expect(f.at[1]).toBeGreaterThan(17);
	});

	it('runs 17.7 m rows of 60 outlets each, 180 in the bed', () => {
		expect(layout.rowLengthM).toBeCloseTo(17.7, 2); // 18 - 2 * 0.15
		expect(layout.rowLengthM).toBeLessThanOrEqual(TAPE_SPEC.maxRunM);
		for (const row of layout.rows) expect(row.emitterCount).toBe(60);
		expect(layout.emitterCount).toBe(180);
		expect(layout.totalRunM).toBeCloseTo(53.1, 6);
	});

	it('materializes into a system the BOM and flow code can read', () => {
		expect(layout.kit.style).toBe('tape');
		expect(layout.kit.regulatorKPa).toBe(55);
		expect(layout.kit.filterMesh).toBe(150);
		expect(layout.system.zoneId).toBe('z-bed');
		expect(layout.system.devices).toHaveLength(180);
		for (const d of layout.system.devices) {
			expect(d.kind).toBe('inline-tape');
			expect(d.flowLph).toBeCloseTo(2.2, 9);
			// Outlets sit in the soil, never out over the bed boards.
			expect(pointInRing(d.at, bed.ring)).toBe(true);
		}
		// One header + three rows of tape, every part reachable from the kit.
		expect(layout.system.segments.filter((s) => s.class === 'drip-tape')).toHaveLength(3);
		expect(layout.system.segments.filter((s) => s.class === 'lateral-13mm')).toHaveLength(1);
		const parentOf = new Map(
			layout.system.edges.map((e) => [`${e.child.kind}:${e.child.id}`, e.parent])
		);
		for (const d of layout.system.devices) {
			let at = parentOf.get(`device:${d.id}`);
			let hops = 0;
			while (at && at.kind !== 'kit' && hops < 10) {
				at = parentOf.get(`${at.kind}:${at.id}`);
				hops++;
			}
			expect(at?.kind, d.id).toBe('kit');
		}
	});
});

describe('the max-run rule', () => {
	/** Same 1.2 m width, but 160 m long — past tape's 150 m limit. */
	const longBed: Plot = {
		id: 'long-bed',
		name: 'Long bed',
		kind: 'bed',
		ring: rectRing(1, 1, 1.2, 160),
		raisedCm: 30
	};
	const longYard: Yard = {
		...sampleYard,
		id: 'long-yard',
		size: [30, 170],
		plots: [longBed],
		poc: [10, 0]
	};

	it('refuses a row longer than the tape can feed, and says what to do', () => {
		expect(() => layoutTape(longBed, bedZone, longYard)).toThrow(/past tape's 150 m limit/);
		expect(() => layoutTape(longBed, bedZone, longYard)).toThrow(/mid-bed header|two zones/);
	});

	it('lays the same bed once it is inside the limit', () => {
		const ok: Plot = { ...longBed, ring: rectRing(1, 1, 1.2, 149) };
		const layout = layoutTape(ok, bedZone, { ...longYard, plots: [ok] });
		expect(layout.rowLengthM).toBeCloseTo(148.7, 6);
		expect(layout.rowLengthM).toBeLessThanOrEqual(TAPE_SPEC.maxRunM);
	});
});

describe('buildDripInput hands beds back to the solver (T-005-03)', () => {
	// T-005-02 collapsed a raised bed to one supply cell and let layoutTape own
	// the inside of it. That layout never reached analyze(), so the bed read as
	// unwatered. Beds are procedural again — layoutTape stays available, but it
	// is no longer what buildDripInput asks for.
	const cellM = 0.4; // loam emitter spacing

	it('gives a raised bed its whole in-bed lattice, at dripline flow', () => {
		const input = buildDripInput(bedZone, sampleYard);
		expect(input.grid.cellM).toBeCloseTo(cellM, 9);
		expect(input.emitters).toHaveLength(135); // the 3 x 45 strip
		for (const e of input.emitters) {
			const at: Vec2 = [(e.col + 0.5) * cellM, (e.row + 0.5) * cellM];
			expect(pointInRing(at, bed.ring)).toBe(true);
			// Tape hardware semantics survive at the flow, not at the layout.
			expect(e.lph).toBe(TAPE_SPEC.emitterLph);
		}
	});

	it('treats a raised bed and one at grade exactly alike', () => {
		const atGrade = { ...bed, raisedCm: 0 };
		const yard: Yard = {
			...sampleYard,
			plots: sampleYard.plots.map((p) => (p.id === bed.id ? atGrade : p))
		};
		expect(buildDripInput(bedZone, yard).emitters).toEqual(
			buildDripInput(bedZone, sampleYard).emitters
		);
	});
});
