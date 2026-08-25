import { describe, expect, it } from 'vitest';
import { PIPE_BEND_POLICY, applyBendRules, kinkNote, minBendRadiusM } from './bends';
import { KIT_NODE_ID, materialize } from './materialize';
import { billOfMaterials } from './bom';
import type {
	DripEdge,
	DripPartRef,
	DripSystem,
	Fitting,
	FittingKind,
	PipeClass,
	PipeSegment
} from './components';
import { controlZoneKit } from './components';
import type { DripCell, DripNetwork, Hydrozone, IrrigationPlan, Vec2, Yard } from './types';
import { E, N, S, W } from './types';
import { emptyManifold } from './manifold';

/** The grid every fixture here is built on — the sample yard's cell size. */
const CELL_M = 0.4;

/**
 * A run leaving the kit and turning `turns` times, each turn `gapCells` cells
 * after the last. `gapCells: 1` is a staircase, anything more is a set of
 * isolated corners. The lead-in is always two cells, so the first turn never
 * counts as connected to the kit.
 */
function turningRun(cls: PipeClass, turns: number, gapCells: number): DripSystem {
	const segments: PipeSegment[] = [];
	const fittings: Fitting[] = [];
	const edges: DripEdge[] = [];
	let parent: DripPartRef = { kind: 'kit', id: KIT_NODE_ID };
	let at: Vec2 = [0, 0];

	for (let i = 0; i <= turns; i++) {
		const lengthM = (i === 0 ? 2 : gapCells) * CELL_M;
		const to: Vec2 = i % 2 === 0 ? [at[0] + lengthM, at[1]] : [at[0], at[1] + lengthM];
		const segRef: DripPartRef = { kind: 'segment', id: `seg-${i + 1}` };
		segments.push({ id: segRef.id, class: cls, from: at, to, lengthM });
		edges.push({ child: segRef, parent });
		at = to;
		parent = segRef;

		if (i < turns) {
			const fitRef: DripPartRef = { kind: 'fitting', id: `fit-${i + 1}` };
			fittings.push({ id: fitRef.id, kind: 'elbow', at });
			edges.push({ child: fitRef, parent: segRef });
			parent = fitRef;
		}
	}

	return {
		zoneId: 'z-bend',
		kit: controlZoneKit('point-emitter'),
		segments,
		fittings,
		bends: 0,
		devices: [],
		edges,
		notes: []
	};
}

const countKind = (s: DripSystem, kind: FittingKind): number =>
	s.fittings.filter((f) => f.kind === kind).length;

/** Walk `parent` refs up to the kit; false if a part never gets there. */
function reachesKit(system: DripSystem, start: DripPartRef): boolean {
	const parentOf = new Map<string, DripPartRef>();
	for (const e of system.edges) parentOf.set(`${e.child.kind}:${e.child.id}`, e.parent);
	let at = start;
	for (let hops = 0; hops <= system.edges.length; hops++) {
		if (at.kind === 'kit') return at.id === KIT_NODE_ID;
		const up = parentOf.get(`${at.kind}:${at.id}`);
		if (!up) return false;
		at = up;
	}
	return false;
}

/** A segment is straight when it moves along exactly one axis. */
const isAxisAligned = (s: PipeSegment): boolean =>
	(s.from[0] === s.to[0]) !== (s.from[1] === s.to[1]);

describe('bend policies', () => {
	it('reads the ten-diameters rule off the pipe specs', () => {
		// 13 mm poly sweeps a 0.14 m radius — comfortably inside a 0.4 m cell.
		expect(minBendRadiusM('lateral-13mm')).toBeCloseTo(0.136, 6);
		expect(minBendRadiusM('lateral-13mm')).toBeLessThan(CELL_M);
		expect(minBendRadiusM('mainline')).toBeGreaterThan(minBendRadiusM('lateral-13mm'));

		expect(PIPE_BEND_POLICY['mainline']).toBe('rigid');
		expect(PIPE_BEND_POLICY['lateral-13mm']).toBe('sweepable');
		expect(PIPE_BEND_POLICY['feeder-6mm']).toBe('flexible');
	});
});

describe('applyBendRules, one hand-built run per pipe class', () => {
	it('sweeps isolated turns in 13 mm poly', () => {
		const swept = applyBendRules(turningRun('lateral-13mm', 3, 2), CELL_M);

		expect(countKind(swept, 'elbow')).toBe(0);
		expect(swept.bends).toBe(3);
		expect(swept.notes).toEqual([]);
		// The pipe itself is untouched — a sweep costs no length and moves nothing.
		expect(swept.segments).toEqual(turningRun('lateral-13mm', 3, 2).segments);
	});

	it('keeps every elbow of a staircase kink and flags it', () => {
		const before = turningRun('lateral-13mm', 3, 1);
		const kinked = applyBendRules(before, CELL_M);

		expect(countKind(kinked, 'elbow')).toBe(3);
		expect(kinked.bends).toBe(0);
		expect(kinked.notes).toEqual([kinkNote(before.fittings[0].at, 3)]);
		expect(kinked.notes[0]).toContain('consider re-routing');
	});

	it('takes two connected turns to make a kink', () => {
		const pair = applyBendRules(turningRun('lateral-13mm', 2, 1), CELL_M);
		expect(countKind(pair, 'elbow')).toBe(2);
		expect(pair.bends).toBe(0);
		expect(pair.notes).toHaveLength(1);
		expect(pair.notes[0]).toContain('2 elbows');

		const lone = applyBendRules(turningRun('lateral-13mm', 1, 1), CELL_M);
		expect(countKind(lone, 'elbow')).toBe(0);
		expect(lone.bends).toBe(1);
		expect(lone.notes).toEqual([]);
	});

	it('lets 6 mm micro tubing turn for free', () => {
		const feeder = applyBendRules(turningRun('feeder-6mm', 3, 1), CELL_M);

		expect(feeder.fittings).toEqual([]);
		expect(feeder.bends).toBe(0);
		expect(feeder.notes).toEqual([]);
	});

	it('turns rigid mainline only at a fitting, on straight runs between them', () => {
		const main = applyBendRules(turningRun('mainline', 3, 1), CELL_M);

		expect(countKind(main, 'elbow')).toBe(3);
		expect(main.bends).toBe(0);
		expect(main.notes).toEqual([]);

		// Every run between two fittings is one straight length of pipe.
		for (const seg of main.segments) expect(isAxisAligned(seg), seg.id).toBe(true);
		const joints = new Set(main.fittings.map((f) => `${f.at[0]},${f.at[1]}`));
		for (const seg of main.segments.slice(1)) {
			expect(joints.has(`${seg.from[0]},${seg.from[1]}`), seg.id).toBe(true);
		}
	});
});

describe('applyBendRules keeps the system usable', () => {
	it('leaves junction fittings alone in every class', () => {
		for (const cls of ['mainline', 'lateral-13mm', 'feeder-6mm'] as const) {
			const system = turningRun(cls, 1, 2);
			const teeRef: DripPartRef = { kind: 'fitting', id: 'fit-tee' };
			system.fittings.push({ id: teeRef.id, kind: 'tee', at: system.segments[1].to });
			system.edges.push({ child: teeRef, parent: { kind: 'segment', id: 'seg-2' } });

			const after = applyBendRules(system, CELL_M);
			expect(countKind(after, 'tee'), cls).toBe(1);
		}
	});

	it('re-parents whatever hung off a swept fitting, so devices still reach the kit', () => {
		const system = turningRun('lateral-13mm', 1, 2);
		const devRef: DripPartRef = { kind: 'device', id: 'dev-1' };
		system.devices.push({
			id: devRef.id,
			kind: 'emitter-pc',
			at: system.fittings[0].at,
			flowLph: 4
		});
		system.edges.push({ child: devRef, parent: { kind: 'fitting', id: 'fit-1' } });

		const after = applyBendRules(system, CELL_M);
		expect(after.fittings).toEqual([]);
		expect(reachesKit(after, devRef)).toBe(true);
		// No edge is left pointing at a fitting that no longer exists.
		const ids = new Set(after.fittings.map((f) => f.id));
		for (const e of after.edges) {
			if (e.parent.kind === 'fitting') expect(ids.has(e.parent.id), e.parent.id).toBe(true);
			if (e.child.kind === 'fitting') expect(ids.has(e.child.id), e.child.id).toBe(true);
		}
	});

	it('leaves a turn alone when the cell is tighter than the pipe can bend', () => {
		const tight = 0.1; // 10 cm cells: 13 mm poly needs 13.6 cm to sweep
		const after = applyBendRules(turningRun('lateral-13mm', 1, 2), tight);
		expect(countKind(after, 'elbow')).toBe(1);
		expect(after.bends).toBe(0);
	});
});

// ---------------------------------------------------------------------------
// End to end: a staircase network materialized through the real pass.
//
//   (0,0)─(1,0)          cellM 0.4, source at (0,0), emitter at (2,2)
//           │            three connected turn cells: a kink chain
//         (1,1)─(2,1)
//                 │
//               (2,2)*
// ---------------------------------------------------------------------------

const cell = (col: number, row: number, band: number, connections: number, emitter = false) =>
	({ col, row, band, connections, emitter }) satisfies DripCell;

const staircase: DripNetwork = {
	zoneId: 'z-stair',
	grid: { origin: [0, 0], cellM: CELL_M, cols: 3, rows: 3 },
	source: { col: 0, row: 0 },
	cells: [
		cell(0, 0, 0, E),
		cell(1, 0, 1, W | S),
		cell(1, 1, 2, N | E),
		cell(2, 1, 3, W | S),
		cell(2, 2, 4, N, true)
	],
	emitterLph: 4,
	tubingM: 4 * CELL_M,
	fittings: { elbows: 3, tees: 0, crosses: 0 },
	attempts: 1,
	notes: []
};

const bareYard: Yard = {
	id: 'y-stair',
	name: 'Stair yard',
	size: [1.2, 1.2],
	plots: [],
	poc: [0.2, 0.2],
	supplyLpm: 20,
	soil: 'loam'
};

const stairZone: Hydrozone = {
	id: 'z-stair',
	name: 'Stair zone',
	method: 'drip',
	plotIds: [],
	regimen: { minutes: 30, runsPerWeek: 3 }
};

const emptyPlan = (): IrrigationPlan => ({
	yard: bareYard,
	zones: [stairZone],
	sprinklers: [],
	dripNets: [staircase],
	laterals: [],
	manifold: emptyManifold(bareYard),
	report: {
		grid: { origin: [0, 0], cellM: CELL_M, cols: 0, rows: 0, mmPerWeek: new Float32Array(0) },
		zones: []
	}
});

describe('materialize over a staircase run', () => {
	// Since T-015-03 a staircase does not survive materialization: the three
	// turn cells are one junction-to-junction run, the taut pass pulls it to the
	// diagonal it was always drawing, and a diagonal has no corners to kink. The
	// kink rules themselves are unchanged — see the `applyBendRules` cases
	// above, which is where a chain that DOES survive is still priced.
	it('pulls the staircase taut, so there is nothing left to kink', () => {
		const system = materialize(staircase, stairZone, bareYard);

		expect(system.fittings).toHaveLength(0);
		expect(system.bends).toBe(0);
		expect(system.notes).toHaveLength(0);

		// One straight leg, source cell centre to emitter cell centre.
		const laterals = system.segments.filter((s) => s.class === 'lateral-13mm');
		expect(laterals).toHaveLength(1);
		expect(laterals[0].from).toEqual([0.2, 0.2]);
		expect(laterals[0].to).toEqual([1.0, 1.0]);
		expect(laterals[0].lengthM).toBeCloseTo(Math.hypot(0.8, 0.8), 9);
		// The staircase billed 1.6 m for a 1.13 m diagonal — 41% long.
		expect(laterals[0].lengthM).toBeLessThan(staircase.tubingM);

		const bom = billOfMaterials(emptyPlan(), [system]);
		expect(bom.find((l) => l.item === 'elbow')).toBeUndefined();
		expect(bom.find((l) => l.item === 'swept bends in poly')).toBeUndefined();
	});
});
