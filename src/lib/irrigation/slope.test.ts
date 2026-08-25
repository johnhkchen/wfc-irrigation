import { describe, expect, it } from 'vitest';
import type { DripSystem, PipeSegment } from './components';
import { controlZoneKit } from './components';
import type { Terrain } from './terrain';
import { makeTerrain } from './terrain';
import type { GridSpec, Vec2 } from './types';
import { CHECK_VALVE_DROP_M, applySlopeFittings } from './slope';
import { hillyYard, hillyZones } from './fixtures/hilly-yard';
import { buildDripInput, solveDrip } from './wfc';
import { materialize } from './materialize';

/**
 * A single lateral running east along y = 0.5, one segment per metre, hung off
 * the kit at the first point. Nothing else — no fittings, no devices — so the
 * counts a test reads back are entirely the slope pass's doing.
 */
function straightLateral(steps: number): DripSystem {
	const at = (i: number): Vec2 => [i + 0.5, 0.5];
	const segments: PipeSegment[] = [];
	for (let i = 0; i < steps; i++)
		segments.push({
			id: `seg-${i + 1}`,
			class: 'lateral-13mm',
			from: at(i),
			to: at(i + 1),
			lengthM: 1
		});
	return {
		zoneId: 'z-test',
		kit: controlZoneKit('point-emitter'),
		segments,
		fittings: [],
		bends: 0,
		devices: [],
		edges: segments.map((s, i) => ({
			child: { kind: 'segment' as const, id: s.id },
			parent:
				i === 0 ? { kind: 'kit' as const, id: 'kit' } : { kind: 'segment' as const, id: `seg-${i}` }
		})),
		notes: []
	};
}

/** A terrain whose height depends only on x, sampled at the given cell centers. */
function ridge(heights: number[]): Terrain {
	const grid: GridSpec = { origin: [0, 0], cellM: 1, cols: heights.length, rows: 1 };
	return { grid, elevationM: Float32Array.from(heights) };
}

const countKind = (s: DripSystem, kind: string): number =>
	s.fittings.filter((f) => f.kind === kind).length;

describe('applySlopeFittings', () => {
	it('puts one check valve per metre of fall down a straight lateral', () => {
		// Six points falling 0.5 m each: 2.5 m of fall in total.
		const system = straightLateral(5);
		const out = applySlopeFittings(system, ridge([2.75, 2.25, 1.75, 1.25, 0.75, 0.25]));
		expect(CHECK_VALVE_DROP_M).toBe(1);
		expect(countKind(out, 'check-valve')).toBe(2);
		expect(countKind(out, 'air-relief')).toBe(0);
		// Placed where the fall since the last valve reaches a metre.
		const valves = out.fittings.filter((f) => f.kind === 'check-valve').map((f) => f.at[0]);
		expect(valves.sort((a, b) => a - b)).toEqual([2.5, 4.5]);
	});

	it('puts an air relief on the summit of a lateral that goes over a rise', () => {
		const system = straightLateral(4);
		const out = applySlopeFittings(system, ridge([0, 0.2, 0.5, 0.2, 0]));
		expect(countKind(out, 'air-relief')).toBe(1);
		expect(countKind(out, 'check-valve')).toBe(0);
		expect(out.fittings.find((f) => f.kind === 'air-relief')!.at).toEqual([2.5, 0.5]);
	});

	it('adds nothing at all on flat ground', () => {
		const system = straightLateral(5);
		const out = applySlopeFittings(system, ridge([2, 2, 2, 2, 2, 2]));
		expect(out.fittings).toEqual([]);
		expect(out.notes).toEqual([]);
	});

	it('leaves the system it was handed alone and hangs new fittings off real pipe', () => {
		const system = straightLateral(5);
		const before = JSON.stringify(system);
		const out = applySlopeFittings(system, ridge([2.75, 2.25, 1.75, 1.25, 0.75, 0.25]));

		expect(JSON.stringify(system)).toBe(before); // input untouched
		expect(out.segments.map((s) => s.id)).toEqual(system.segments.map((s) => s.id));
		expect(new Set(out.fittings.map((f) => f.id)).size).toBe(out.fittings.length); // ids unique
		const segIds = new Set(out.segments.map((s) => s.id));
		for (const f of out.fittings) {
			const edge = out.edges.find((e) => e.child.kind === 'fitting' && e.child.id === f.id);
			expect(edge, `fitting ${f.id} is joined to the tree`).toBeDefined();
			expect(segIds.has(edge!.parent.id)).toBe(true);
		}
		expect(out.notes.some((n) => n.includes('check valve'))).toBe(true);
	});

	it('fits out a real bank zone solved on the hilly yard', { timeout: 30_000 }, () => {
		const zone = hillyZones.find((z) => z.id === 'z-bank')!;
		const input = buildDripInput(zone, hillyYard, { seed: 1 });
		const net = solveDrip(input)!;
		const system = materialize(net, zone, hillyYard);
		const out = applySlopeFittings(system, hillyYard.terrain!);

		// The west bed falls 3.2 m from the top bench to the bottom one, so its
		// laterals cannot get down the bank without check valves.
		expect(countKind(out, 'check-valve')).toBeGreaterThanOrEqual(2);
		expect(out.fittings.length).toBeGreaterThan(system.fittings.length);
		// Flat ground says the same network needs none of them.
		const flat = makeTerrain(hillyYard.terrain!.grid, () => 2);
		const none = applySlopeFittings(system, flat);
		expect(none.fittings.length).toBe(system.fittings.length);
	});
});
