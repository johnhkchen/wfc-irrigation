import { describe, expect, it } from 'vitest';
import {
	LATERAL_CELL_M,
	LATERAL_MAX_RUN_M,
	LATERAL_PIPE_CLASS,
	buildLateralInput,
	lateralStations,
	materializeLaterals,
	routeLaterals
} from './laterals';
import type { LateralNetwork, LateralStation } from './laterals';
import { buildPlan } from './plan';
import { buildStations } from './stations';
import { validateNetwork } from './wfc';
import { isDiggable } from './keep-out';
import { valveBoxOf } from './manifold';
import { rectRing } from './geometry';
import { sampleYard, sampleZones } from './fixtures/sample-yard';
import type { IrrigationPlan, Vec2, Yard } from './types';

const LPH_PER_LPM = 60;

const plan: IrrigationPlan = buildPlan(sampleYard, sampleZones, { seed: 7 });
const stations = buildStations(plan.sprinklers, plan.dripNets, sampleYard.supplyLpm);
const sprinklerStations = lateralStations(stations, plan.sprinklers);

/** Center of a lateral cell in plan meters. */
const center = (col: number, row: number): Vec2 => [
	(col + 0.5) * LATERAL_CELL_M,
	(row + 0.5) * LATERAL_CELL_M
];

const solved = (list: LateralNetwork[]): LateralNetwork[] => list.filter((l) => l.net !== null);

describe('lateralStations', () => {
	it('hands each sprinkler valve the heads it turns on, and skips the drip valves', () => {
		// Six sprinkler stations in the sample yard; the bed and the trees are drip.
		expect(sprinklerStations).toHaveLength(6);
		expect(sprinklerStations.map((s) => s.id)).toEqual(
			stations.filter((s) => s.headIds).map((s) => s.id)
		);
		for (const station of sprinklerStations) {
			const cut = stations.find((s) => s.id === station.id)!;
			expect(station.heads.map((h) => h.id)).toEqual(cut.headIds);
			expect(station.heads.every((h) => h.zoneId === station.zoneId)).toBe(true);
		}
	});
});

describe('buildLateralInput', () => {
	const station = sprinklerStations[0];
	const input = buildLateralInput(station, sampleYard);

	it('rasters the yard at half a meter and caps the run at 90 m', () => {
		expect(input.grid.cellM).toBe(0.5);
		expect(input.grid.cols).toBe(sampleYard.size[0] / LATERAL_CELL_M);
		expect(input.grid.rows).toBe(sampleYard.size[1] / LATERAL_CELL_M);
		expect(input.maxBands).toBe(LATERAL_MAX_RUN_M / LATERAL_CELL_M);
	});

	it('takes its passable ground from isDiggable, cell by cell', () => {
		for (let r = 0; r < input.grid.rows; r++) {
			for (let c = 0; c < input.grid.cols; c++) {
				const want = isDiggable(center(c, r), sampleYard) ? 1 : 0;
				expect(input.passable[r * input.grid.cols + c], `cell ${c},${r}`).toBe(want);
			}
		}
	});

	it('opens the run at the valve box when a manifold is in hand', () => {
		const withBoxes = buildLateralInput(station, sampleYard, { manifold: plan.manifold });
		const box = valveBoxOf(plan.manifold, station.id)!;
		expect(withBoxes.source).toEqual(box.cell);
	});

	it('opens the run at the diggable cell nearest the tap without one', () => {
		const { col, row } = input.source;
		expect(input.passable[row * input.grid.cols + col]).toBe(1);
		const here = Math.hypot(
			center(col, row)[0] - sampleYard.poc[0],
			center(col, row)[1] - sampleYard.poc[1]
		);
		for (let i = 0; i < input.passable.length; i++) {
			if (!input.passable[i]) continue;
			const p = center(i % input.grid.cols, (i / input.grid.cols) | 0);
			expect(Math.hypot(p[0] - sampleYard.poc[0], p[1] - sampleYard.poc[1])).toBeGreaterThanOrEqual(
				here - 1e-9
			);
		}
	});

	it('asks for one must-reach cell per head cell, carrying what those heads draw', () => {
		const wanted = new Map<string, number>();
		for (const head of station.heads) {
			const k = `${Math.floor(head.at[0] / LATERAL_CELL_M)},${Math.floor(head.at[1] / LATERAL_CELL_M)}`;
			wanted.set(k, (wanted.get(k) ?? 0) + head.flowLpm * LPH_PER_LPM);
		}
		expect(input.emitters).toHaveLength(wanted.size);
		for (const e of input.emitters) {
			expect(wanted.has(`${e.col},${e.row}`), `cell ${e.col},${e.row}`).toBe(true);
			expect(e.lph).toBeCloseTo(wanted.get(`${e.col},${e.row}`)!, 9);
		}
		// Nothing may fall back to the network default: it is not a flow.
		expect(input.emitterLph).toBe(0);
		expect(input.emitters.every((e) => (e.lph ?? 0) > 0)).toBe(true);
	});
});

describe('routeLaterals on the sample yard', () => {
	it('routes all six sprinkler valves, and every run validates', { timeout: 60_000 }, () => {
		const started = Date.now();
		const laterals = routeLaterals(sprinklerStations, sampleYard, { seed: 1 });
		const elapsedMs = Date.now() - started;

		expect(laterals).toHaveLength(6);
		expect(solved(laterals)).toHaveLength(6);
		expect(elapsedMs).toBeLessThan(10_000);

		for (const lateral of laterals) {
			const station = sprinklerStations.find((s) => s.id === lateral.stationId)!;
			const input = buildLateralInput(station, sampleYard, { seed: 1 });
			// `sampleYard` passed too, so keep-out is re-asked of every pipe cell
			// rather than trusted from the mask.
			expect(validateNetwork(lateral.net!, input, sampleYard), lateral.stationId).toEqual([]);
			expect(lateral.net!.tubingM).toBeGreaterThan(0);
			expect(lateral.net!.tubingM).toBeLessThanOrEqual(lateral.net!.cells.length * LATERAL_CELL_M);
		}
	});

	it('feeds every head from a pipe cell, one for one', () => {
		const laterals = routeLaterals(sprinklerStations, sampleYard, { seed: 1 });
		for (const lateral of solved(laterals)) {
			const station = sprinklerStations.find((s) => s.id === lateral.stationId)!;
			expect(lateral.heads.map((h) => h.headId)).toEqual(station.heads.map((h) => h.id));

			const emitterCells = new Set(
				lateral.net!.cells.filter((c) => c.emitter).map((c) => `${c.col},${c.row}`)
			);
			const feedCells = new Set(lateral.heads.map((h) => `${h.col},${h.row}`));
			// 1:1 — every head's cell carries an emitter, and no emitter cell is
			// there for anything but a head.
			expect([...emitterCells].sort()).toEqual([...feedCells].sort());

			// A head stands over the cell it is fed from — unless that cell is off
			// limits, in which case the pipe stops at the nearest cell that is not
			// and the riser reaches the rest of the way. (The sample yard has one:
			// a back-lawn head on the patio edge.)
			for (const head of lateral.heads) {
				expect(isDiggable(center(head.col, head.row), sampleYard), head.headId).toBe(true);
				if (!head.snapped) expect(head.offsetM, head.headId).toBeLessThan(LATERAL_CELL_M);
			}
		}
	});

	it('gives the same yard the same runs, seed for seed', () => {
		const a = routeLaterals(sprinklerStations, sampleYard, { seed: 5 });
		const b = routeLaterals(sprinklerStations, sampleYard, { seed: 5 });
		expect(JSON.stringify(a)).toEqual(JSON.stringify(b));
	});
});

/**
 * The keep-out case. The front walk is paving and already un-diggable; drop a
 * ring over it and the ground either side, and the runs have to find another
 * way in without laying a meter of pipe inside the ring.
 */
describe('routeLaterals around a keep-out', () => {
	const KEEP_OUT = rectRing(14.8, 0, 2.6, 6.6);
	const fenced: Yard = { ...sampleYard, keepOuts: [KEEP_OUT] };
	const laterals = routeLaterals(sprinklerStations, fenced, { seed: 1 });

	it('still routes every valve, and every run validates', { timeout: 60_000 }, () => {
		expect(solved(laterals)).toHaveLength(6);
		for (const lateral of laterals) {
			const station = sprinklerStations.find((s) => s.id === lateral.stationId)!;
			const input = buildLateralInput(station, fenced, { seed: 1 });
			expect(validateNetwork(lateral.net!, input, fenced), lateral.stationId).toEqual([]);
		}
	});

	it('lays no pipe on the ground it may not dig', () => {
		for (const lateral of solved(laterals)) {
			for (const cell of lateral.net!.cells) {
				expect(isDiggable(center(cell.col, cell.row), fenced), `${cell.col},${cell.row}`).toBe(
					true
				);
			}
		}
	});

	it('goes around: the heads inside the ring are fed from beside it, and said so', () => {
		const snapped = laterals.flatMap((l) => l.heads.filter((h) => h.snapped));
		expect(snapped.length).toBeGreaterThan(0);
		for (const head of snapped) {
			expect(isDiggable(center(head.col, head.row), fenced)).toBe(true);
		}
		const notes = laterals.flatMap((l) => l.notes);
		expect(notes.some((n) => n.includes('may not be dug'))).toBe(true);
	});

	it('routes differently than it did with the ring lifted', () => {
		const open = routeLaterals(sprinklerStations, sampleYard, { seed: 1 });
		const cellsOf = (list: LateralNetwork[]): string =>
			JSON.stringify(list.map((l) => l.net?.cells.map((c) => [c.col, c.row])));
		expect(cellsOf(laterals)).not.toEqual(cellsOf(open));
	});
});

describe('a run that cannot be laid', () => {
	it('says so in plain words instead of vanishing', () => {
		// Two meters of pipe will not reach across a yard. The station stays in
		// the list; what is missing is the route, and the note says which.
		const laterals = routeLaterals(sprinklerStations, sampleYard, { maxRunM: 2, seed: 1 });
		expect(laterals).toHaveLength(sprinklerStations.length);
		expect(solved(laterals)).toHaveLength(0);
		for (const lateral of laterals) {
			expect(lateral.net).toBeNull();
			expect(lateral.notes.join(' ')).toContain('No run from the valve reaches all');
			expect(lateral.notes.join(' ')).toContain('2 m');
		}
	});

	it('has nothing to run pipe to when a valve has no heads', () => {
		const empty: LateralStation = { id: 'z-none-s1', zoneId: 'z-none', heads: [], rows: [] };
		const [lateral] = routeLaterals([empty], sampleYard);
		expect(lateral.net).toBeNull();
		expect(lateral.heads).toEqual([]);
		expect(lateral.notes.join(' ')).toContain('no heads on it');
	});
});

describe('materializeLaterals', () => {
	const laterals = routeLaterals(sprinklerStations, sampleYard, { seed: 1 });

	it('buys 19 mm poly and puts a head on the end of it', () => {
		for (const lateral of solved(laterals)) {
			const system = materializeLaterals(lateral, sampleYard);
			expect(system.zoneId).toBe(lateral.stationId);
			expect(system.segments.length).toBeGreaterThan(0);
			for (const seg of system.segments) expect(seg.class).toBe(LATERAL_PIPE_CLASS);

			// One device per fed cell — two heads sharing a cell share one riser.
			const fed = new Set(lateral.heads.map((h) => `${h.col},${h.row}`));
			expect(system.devices).toHaveLength(fed.size);
			for (const device of system.devices) expect(device.kind).toBe('sprinkler-head');

			// The pipe carries exactly what the valve draws.
			const station = sprinklerStations.find((s) => s.id === lateral.stationId)!;
			const wanted = station.heads.reduce((sum, h) => sum + h.flowLpm, 0) * LPH_PER_LPM;
			expect(system.devices.reduce((sum, d) => sum + d.flowLph, 0)).toBeCloseTo(wanted, 6);
		}
	});

	it('sweeps its lone turns instead of buying elbows for them', () => {
		const systems = solved(laterals).map((l) => materializeLaterals(l, sampleYard));
		// Poly a size up bends the same way poly does: a run this long turns
		// often, and most of those turns are swept rather than fitted.
		expect(systems.reduce((n, s) => n + s.bends, 0)).toBeGreaterThan(0);
		for (const system of systems) {
			for (const fitting of system.fittings) {
				expect(['elbow', 'tee', 'cross']).toContain(fitting.kind);
			}
		}
	});

	it('refuses to materialize a run that was never laid', () => {
		const unrouted: LateralNetwork = {
			stationId: 'z-none-s1',
			zoneId: 'z-none',
			heads: [],
			net: null,
			swings: [],
			notes: []
		};
		expect(() => materializeLaterals(unrouted, sampleYard)).toThrow(/no routed lateral/);
	});
});

describe('buildPlan', () => {
	it('carries a lateral run for every sprinkler valve', { timeout: 60_000 }, () => {
		expect(plan.laterals.map((l) => l.stationId)).toEqual(sprinklerStations.map((s) => s.id));
		expect(solved(plan.laterals)).toHaveLength(6);
		expect(plan.laterals.every((l) => l.zoneId === 'z-front' || l.zoneId === 'z-back')).toBe(true);
	});

	it('leaves the water analysis alone — a lateral is pipe, not water', () => {
		// Laterals are not drip networks, and they add nothing to any zone's draw:
		// each sprinkler zone still asks for exactly the sum of its own heads.
		expect(plan.dripNets.map((n) => n.zoneId).sort()).toEqual(['z-bed', 'z-trees']);
		for (const layout of plan.sprinklers) {
			const stats = plan.report.zones.find((z) => z.zoneId === layout.zoneId)!;
			const heads = layout.heads.reduce((sum, h) => sum + h.flowLpm, 0);
			expect(stats.flowLpm, layout.zoneId).toBeCloseTo(heads, 6);
		}
	});
});
