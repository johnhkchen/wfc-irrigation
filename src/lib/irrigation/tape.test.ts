import { describe, expect, it } from 'vitest';
import { TAPE_ROW_SPACING_M, layoutTape, tapeHeaderAnchor } from './tape';
import { TAPE_SPEC } from './components';
import { buildDripInput } from './wfc';
import { buildPlan } from './plan';
import { analyze } from './analysis';
import { WETTED_RADIUS_M } from './catalog';
import { distToRing, pointInRing, rectRing } from './geometry';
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

describe('buildDripInput on a raised bed', () => {
	it('asks the solver for supply to one cell and nothing else', () => {
		const input = buildDripInput(bedZone, sampleYard);
		expect(input.emitters).toHaveLength(1);

		const [e] = input.emitters;
		const { cellM } = input.grid;
		const at: Vec2 = [(e.col + 0.5) * cellM, (e.row + 0.5) * cellM];
		expect(pointInRing(at, bed.ring)).toBe(true);
		// At the north end, where the header connects — not wandering the bed.
		expect(at[1]).toBeLessThan(2);
		const anchor = tapeHeaderAnchor(bed, sampleYard);
		expect(Math.hypot(at[0] - anchor[0], at[1] - anchor[1])).toBeLessThanOrEqual(cellM);
	});

	it('leaves a bed at grade to the solver, cell by cell', () => {
		const atGrade = { ...bed, raisedCm: 0 };
		const yard: Yard = {
			...sampleYard,
			plots: sampleYard.plots.map((p) => (p.id === bed.id ? atGrade : p))
		};
		const input = buildDripInput(bedZone, yard);
		expect(input.emitters).toHaveLength(135); // the 3x45 strip, as before
	});
});

describe('buildPlan wires the fence bed end to end', () => {
	const plan = buildPlan(sampleYard, sampleZones, { seed: 7 });

	it('produces the tape layout alongside the solved supply run', () => {
		expect(plan.tapes?.map((t) => t.plotId)).toEqual(['fence-bed']);
		expect(plan.tapes![0].emitterCount).toBe(180);
		// The bed's WFC net is now supply only: one delivery cell.
		const net = plan.dripNets.find((n) => n.zoneId === 'z-bed')!;
		expect(net.cells.filter((c) => c.emitter)).toHaveLength(1);
	});

	it('conserves the tape volume over the ground it wets', () => {
		// 180 outlets * 2.2 Lph * 0.75 h * 3 runs a week.
		const analytic = 180 * TAPE_SPEC.emitterLph * (45 / 60) * 3;
		expect(analytic).toBeCloseTo(891, 6);

		// A 0.1 m raster, not the 0.25 m default: the bed is only 1.2 m wide, and
		// at 0.25 m its ring quantizes to four cell columns — a tenth of the bed
		// area, and the water over it, falls off the raster before it is counted.
		const layout = plan.tapes![0];
		const report = analyze(sampleYard, sampleZones, [], [], { cellM: 0.1, tapes: [layout] });
		const { cellM, cols, rows, mmPerWeek } = report.grid;
		const wetR = WETTED_RADIUS_M[sampleYard.soil];
		expect(wetR).toBe(0.35);

		// Integrate mm/week over the bed ring dilated by the wetted radius.
		let liters = 0;
		for (let r = 0; r < rows; r++) {
			for (let c = 0; c < cols; c++) {
				const p: Vec2 = [(c + 0.5) * cellM, (r + 0.5) * cellM];
				const inside = pointInRing(p, bed.ring);
				if (!inside && distToRing(p, bed.ring) > wetR) continue;
				const mm = mmPerWeek[r * cols + c];
				if (!Number.isFinite(mm)) continue;
				liters += mm * cellM * cellM; // 1 mm over 1 m^2 = 1 liter
			}
		}
		expect(liters).toBeGreaterThan(analytic * 0.9);
		expect(liters).toBeLessThan(analytic * 1.1);
	});

	it('counts the tape in the zone the bed belongs to', () => {
		const bedStats = plan.report.zones.find((z) => z.zoneId === 'z-bed')!;
		// 180 tape outlets at 2.2 Lph = 396 Lph = 6.6 Lpm, plus the one supply cell.
		expect(bedStats.flowLpm).toBeGreaterThan(6.6);
		expect(bedStats.flowLpm).toBeLessThan(7);
		expect(bedStats.litersPerWeek).toBeGreaterThan(891);
		expect(bedStats.litersPerWeek).toBeLessThan(910);
	});
});
