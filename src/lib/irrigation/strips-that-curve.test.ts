/**
 * Curved mode (T-019-02): a bed that bends is laid the way it bends.
 *
 * Header-and-strips lays straight rows per rectangle, which is right for a
 * fence bed and wrong for a crescent — the rectangles come back as slivers and
 * the render shows comb teeth clipped to an arc. This is the other mode: rows
 * that are level sets of depth from the bed's own boundary, one header
 * straight across them, and no fitting anywhere in the body of a row because
 * flexible dripline takes a curve for nothing.
 *
 * The straight mode is the control throughout: it has to come back byte for
 * byte on every bed it was already right for.
 */
import { describe, expect, it } from 'vitest';
import {
	CURVED_MODE_UNCOVERED_FRACTION,
	CURVED_ROW_CLASS,
	HEADER_DIRECTIONS_DEG,
	bedSegments,
	curvedPlan,
	routeCurvedRows,
	routeHeaderStrips,
	straightModeMiss,
	wantsCurvedRows
} from './strips';
import { ROW_SAMPLE_M, tightestRadiusM } from './contours';
import { classifyTautCorners, minBendRadiusM } from './bends';
import { TAPE_SPEC } from './components';
import { WETTED_RADIUS_M } from './catalog';
import { dist, distToSegment, signedDepth } from './geometry';
import { buildDripInput, scoreFor, validateNetwork } from './wfc';
import { crescentYard, crescentZones } from './fixtures/crescent-yard';
import { madronaYard, madronaZones } from './fixtures/madrona-yard';
import { sampleYard, sampleZones } from './fixtures/sample-yard';
import type { DripCell, DripNetwork, Hydrozone, Plot, Vec2, Yard } from './types';
import { N, E, S, W } from './types';

const popc = (c: DripCell): number => [N, E, S, W].filter((b) => c.connections & b).length;

const yard = crescentYard();
const zone = crescentZones().find((z) => z.id === 'z-crescent-bed')!;
const ring = yard.plots.find((p) => p.id === 'crescent-bed')!.ring;
const input = buildDripInput(zone, yard, { seed: 1 });
const center = (col: number, row: number): Vec2 => [
	(col + 0.5) * input.grid.cellM,
	(row + 0.5) * input.grid.cellM
];
const plan = curvedPlan(input)!;
const net = routeCurvedRows(input)!;

/** The same zone with no boundary riding along: the straight-mode control. */
const straightControl = (i: typeof input): DripNetwork =>
	routeHeaderStrips({ ...i, bed: undefined })!;

/** A yard whose only bed is an L — the shape straight mode already fits. */
function lYard(): { yard: Yard; zone: Hydrozone } {
	const bed: Plot = {
		id: 'l-bed',
		name: 'L bed',
		kind: 'bed',
		ring: [
			[0.4, 0.4],
			[5.2, 0.4],
			[5.2, 2.0],
			[2.0, 2.0],
			[2.0, 7.6],
			[0.4, 7.6]
		]
	};
	return {
		yard: {
			id: 'l-yard',
			name: 'L yard',
			size: [12, 12],
			plots: [bed],
			poc: [11.5, 6],
			supplyLpm: 30,
			soil: 'loam'
		},
		zone: {
			id: 'z-l',
			name: 'L bed',
			method: 'drip',
			plotIds: ['l-bed'],
			regimen: { minutes: 45, runsPerWeek: 3 }
		}
	};
}

// ---------------------------------------------------------------------------
// Which mode a bed gets, and why
// ---------------------------------------------------------------------------

describe('the decision rule', () => {
	it('names the threshold rather than burying it', () => {
		expect(CURVED_MODE_UNCOVERED_FRACTION).toBe(0.15);
	});

	it('reads 0 on every bed straight rows already fit', () => {
		const beds: Array<[string, ReturnType<typeof buildDripInput>]> = [
			[
				'fence bed',
				buildDripInput(
					sampleZones.find((z) => z.id === 'z-bed')!,
					sampleYard,
					{ seed: 7 }
				)
			],
			[
				'west bed',
				buildDripInput(
					madronaZones.find((z) => z.plotIds.includes('west-bed'))!,
					madronaYard,
					{
						seed: 1
					}
				)
			],
			[
				'side bed',
				buildDripInput(
					madronaZones.find((z) => z.plotIds.includes('side-bed'))!,
					madronaYard,
					{
						seed: 1
					}
				)
			]
		];
		const l = lYard();
		beds.push(['L bed', buildDripInput(l.zone, l.yard, { seed: 3 })]);
		for (const [name, i] of beds) {
			expect(straightModeMiss(i), name).toBe(0);
			expect(wantsCurvedRows(i), name).toBe(false);
		}
	});

	it('reads well past the threshold on the crescent', () => {
		// Twelve of the crescent's fourteen rectangles carry a single strip, and
		// one strip is a tooth rather than a comb — so the rows straight mode
		// really gives this bed leave four fifths of it dry.
		expect(bedSegments(input).filter((s) => s.strips < 2).length).toBeGreaterThan(10);
		expect(straightModeMiss(input)).toBeGreaterThan(0.7);
		expect(wantsCurvedRows(input)).toBe(true);
	});

	it('never fires on a zone with no boundary riding along', () => {
		expect(wantsCurvedRows({ ...input, bed: undefined })).toBe(false);
		expect(straightModeMiss({ ...input, bed: undefined })).toBe(0);
	});
});

// ---------------------------------------------------------------------------
// The regression gate: straight mode is untouched
// ---------------------------------------------------------------------------

describe('straight mode is byte for byte what it was', () => {
	const beds: Array<[string, ReturnType<typeof buildDripInput>]> = [
		[
			'fence bed',
			buildDripInput(
				sampleZones.find((z) => z.id === 'z-bed')!,
				sampleYard,
				{ seed: 7 }
			)
		],
		[
			'west bed',
			buildDripInput(
				madronaZones.find((z) => z.plotIds.includes('west-bed'))!,
				madronaYard,
				{
					seed: 1
				}
			)
		],
		[
			'side bed',
			buildDripInput(
				madronaZones.find((z) => z.plotIds.includes('side-bed'))!,
				madronaYard,
				{
					seed: 1
				}
			)
		]
	];

	for (const [name, i] of beds) {
		it(`lays the ${name} exactly as it did before the boundary rode along`, () => {
			const shipped = routeHeaderStrips(i)!;
			const control = straightControl(i);
			expect(shipped.cells).toEqual(control.cells);
			expect(shipped.tubingM).toBe(control.tubingM);
			expect(shipped.fittings).toEqual(control.fittings);
			expect(shipped.notes).toEqual(control.notes);
			expect(shipped.routes).toBeUndefined();
		});
	}

	it('leaves the L-shaped bed on straight mode too', () => {
		const l = lYard();
		const i = buildDripInput(l.zone, l.yard, { seed: 3 });
		expect(routeHeaderStrips(i)!.cells).toEqual(straightControl(i).cells);
	});
});

// ---------------------------------------------------------------------------
// The rows themselves
// ---------------------------------------------------------------------------

describe('the crescent bed, laid in contour rows', () => {
	it('cuts the bed into contour rows and says so', () => {
		expect(plan.rows.length).toBeGreaterThanOrEqual(2);
		expect(net.notes[0]).toBe(`curved bed: ${plan.rows.length} contour rows`);
	});

	it('puts every point of every row on its own level set', () => {
		for (const row of plan.rows) {
			for (const p of row.points) {
				expect(
					Math.abs(signedDepth(p, ring) - row.depthM),
					`row ${row.index} at ${p[0].toFixed(2)},${p[1].toFixed(2)}`
				).toBeLessThanOrEqual(0.15);
			}
		}
	});

	it('walks each row at no more than 0.4 m', () => {
		expect(ROW_SAMPLE_M).toBeLessThanOrEqual(0.4);
		for (const row of plan.rows)
			for (let i = 1; i < row.points.length; i++)
				expect(dist(row.points[i - 1], row.points[i])).toBeLessThanOrEqual(ROW_SAMPLE_M + 1e-9);
	});

	it('spaces the outlets along the row ARC, not across the bed', () => {
		for (const row of plan.rows)
			expect(row.emitterCount).toBe(Math.floor(row.lengthM / TAPE_SPEC.emitterSpacingM + 1e-9) + 1);
	});

	it('bends no row tighter than the tubing may be bent', () => {
		const minR = minBendRadiusM(CURVED_ROW_CLASS);
		for (const row of plan.rows)
			expect(tightestRadiusM(row.points, false), `row ${row.index}`).toBeGreaterThanOrEqual(minR);
		// Nothing had to be trimmed on this bed, so every row sits at the offset
		// it was asked for.
		for (const row of plan.rows) {
			expect(row.trimmed).toBe(false);
			expect(row.depthM).toBeCloseTo(row.wantedM, 9);
		}
	});

	it('waters every cell of the bed from some row', () => {
		const wet = WETTED_RADIUS_M[yard.soil];
		for (const e of input.emitters) {
			const p = center(e.col, e.row);
			let nearest = Infinity;
			for (const row of plan.rows)
				for (let i = 1; i < row.points.length; i++)
					nearest = Math.min(nearest, distToSegment(p, row.points[i - 1], row.points[i]));
			expect(nearest, `cell (${e.col},${e.row})`).toBeLessThanOrEqual(wet);
		}
	});
});

// ---------------------------------------------------------------------------
// The header
// ---------------------------------------------------------------------------

describe('one header, crossing every row once', () => {
	it('runs straight across the bed, square to the grid', () => {
		expect(HEADER_DIRECTIONS_DEG).toEqual([0, 90]);
		const dx = Math.abs(plan.header.to[0] - plan.header.from[0]);
		const dy = Math.abs(plan.header.to[1] - plan.header.from[1]);
		expect(Math.min(dx, dy)).toBeLessThan(1e-9);
		expect(plan.header.lengthM).toBeCloseTo(Math.max(dx, dy), 9);
	});

	it('gives every row exactly one take-off, and every take-off is a tee', () => {
		const takeOffs = plan.rows.map((row) => row.takeOff);
		expect(takeOffs).toHaveLength(plan.rows.length);
		const cellAt = (p: Vec2): DripCell | undefined => {
			const col = Math.floor(p[0] / input.grid.cellM);
			const row = Math.floor(p[1] / input.grid.cellM);
			return net.cells.find((c) => c.col === col && c.row === row);
		};
		const seen = new Set<string>();
		for (const at of takeOffs) {
			const cell = cellAt(at);
			expect(cell, `take-off at ${at[0].toFixed(2)},${at[1].toFixed(2)}`).toBeDefined();
			expect(popc(cell!)).toBe(3); // a tee: header in, header on, row off
			const key = `${cell!.col},${cell!.row}`;
			expect(seen.has(key), 'two rows on one cell would be a cross').toBe(false);
			seen.add(key);
		}
		expect(net.fittings.crosses).toBe(0);
	});

	it('reaches the rows in the order the water does', () => {
		for (let i = 1; i < plan.rows.length; i++)
			expect(plan.rows[i].alongHeaderM).toBeGreaterThanOrEqual(plan.rows[i - 1].alongHeaderM);
		for (const row of plan.rows) {
			// Every take-off is on the header line itself, so a row and the header
			// meet at one point rather than at two a rounding apart.
			expect(distToSegment(row.takeOff, plan.header.from, plan.header.to)).toBeLessThan(1e-9);
			expect(row.points[0]).toEqual(row.takeOff);
		}
	});

	it('cuts no fitting into the body of a row', () => {
		// The raster under a curve is a staircase and the raster's own mask count
		// says so; what gets BUILT is the polyline, and bends.ts prices corner
		// after corner the same way as one swept bend. That is the claim: not one
		// fitting in the body of any row.
		for (const row of plan.rows) {
			const kinds = classifyTautCorners(CURVED_ROW_CLASS, row.points, input.grid.cellM);
			expect(
				kinds.filter((k) => k === 'fitting'),
				`row ${row.index}`
			).toHaveLength(0);
		}
	});
});

// ---------------------------------------------------------------------------
// The network the validator sees
// ---------------------------------------------------------------------------

describe('the shipped network', () => {
	it('is one the validator accepts from first principles', () => {
		expect(validateNetwork(net, input, yard)).toEqual([]);
	});

	it('carries the rows as the runs it was planned as', () => {
		expect(net.routes?.length).toBeGreaterThanOrEqual(plan.rows.length);
		expect(net.tautM).toBeGreaterThan(0);
	});

	it('waters the same bed as the straight-mode control, for the same liters', () => {
		const control = straightControl(input);
		const lph = (n: DripNetwork): number =>
			n.cells.filter((c) => c.emitter).reduce((sum, c) => sum + (c.emitterLph ?? n.emitterLph), 0);
		const outlets = (n: DripNetwork): number => n.cells.filter((c) => c.emitter).length;
		const week = (n: DripNetwork): number =>
			(lph(n) * zone.regimen.minutes * zone.regimen.runsPerWeek) / 60;
		expect(outlets(net) / outlets(control)).toBeGreaterThan(0.9);
		expect(outlets(net) / outlets(control)).toBeLessThan(1.1);
		expect(week(net) / week(control)).toBeGreaterThan(0.9);
		expect(week(net) / week(control)).toBeLessThan(1.1);
	});

	it('costs the installer less than the straight rows it replaces', () => {
		// Same coverage, same outlets, fewer fittings — which is the whole point.
		expect(scoreFor(input, net)).toBeLessThan(scoreFor(input, straightControl(input)));
		expect(net.fittings.elbows).toBeGreaterThan(0); // the raster staircase, priced on the polyline instead
	});

	it('gives the same network twice', () => {
		const again = routeCurvedRows(buildDripInput(zone, yard, { seed: 1 }))!;
		expect(again.cells).toEqual(net.cells);
		expect(again.tubingM).toBe(net.tubingM);
		expect(again.fittings).toEqual(net.fittings);
		expect(again.routes).toEqual(net.routes);
		// And the seed changes nothing: this router does not sample.
		const seeded = routeCurvedRows(buildDripInput(zone, yard, { seed: 99 }))!;
		expect(seeded.cells).toEqual(net.cells);
	});

	it('is what routeHeaderStrips ships for this bed', () => {
		const shipped = routeHeaderStrips(input)!;
		expect(shipped.cells).toEqual(net.cells);
		expect(shipped.notes[0]).toBe(net.notes[0]);
	});
});

// ---------------------------------------------------------------------------
// What curved mode leaves alone
// ---------------------------------------------------------------------------

describe('nothing else moves', () => {
	it('leaves the kidney lawn alone — it is spray, not strips', () => {
		const lawn = crescentZones().find((z) => z.id === 'z-kidney-lawn')!;
		expect(lawn.method).toBe('spray');
		const i = buildDripInput(lawn, yard, { seed: 1 });
		expect(i.bed).toBeUndefined(); // no bed plot, so no boundary and no curved mode
		expect(wantsCurvedRows(i)).toBe(false);
	});

	it('leaves every drip zone of the sample and madrona yards on straight mode', () => {
		for (const [name, zones, y] of [
			['sample', sampleZones, sampleYard],
			['madrona', madronaZones, madronaYard]
		] as const) {
			for (const z of zones) {
				if (z.method !== 'drip') continue;
				const i = buildDripInput(z, y, { seed: 1 });
				expect(wantsCurvedRows(i), `${name} ${z.id}`).toBe(false);
				const shipped = routeHeaderStrips(i);
				const control = routeHeaderStrips({ ...i, bed: undefined });
				expect(shipped?.cells, `${name} ${z.id}`).toEqual(control?.cells);
			}
		}
	});
});
