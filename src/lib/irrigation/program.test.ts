import { describe, expect, it } from 'vitest';
import {
	DEFAULT_WINDOW,
	SOIL_INTAKE_MM_PER_HR,
	packWindow,
	programForPlan,
	type StationRun,
	type WateringWindow
} from './program';
import { buildStations } from './stations';
import { buildPlan } from './plan';
import { sampleYard, sampleZones } from './fixtures/sample-yard';

/**
 * Three identical stations that rain twice as fast as the ground drinks: two
 * cycles of 10 minutes each, and at least 10 minutes of soak between them.
 */
const abc = (): StationRun[] =>
	['A', 'B', 'C'].map((stationId) => ({
		stationId,
		minutes: 20,
		precipMmPerHr: 16,
		intakeMmPerHr: 8
	}));

const window = (endMin: number): WateringWindow => ({ startMin: 240, endMin });

const shape = (p: ReturnType<typeof packWindow>) =>
	p.entries.map((e) => [e.stationId, e.startMin, e.minutes, e.cycle]);

describe('packWindow', () => {
	it('fills each station soak with the other stations cycles', () => {
		const program = packWindow(abc(), window(360));
		expect(shape(program)).toEqual([
			['A', 240, 10, 0],
			['B', 250, 10, 0],
			['C', 260, 10, 0],
			['A', 270, 10, 1],
			['B', 280, 10, 1],
			['C', 290, 10, 1]
		]);
		expect(program.fits).toBe(true);
		expect(program.remedies).toEqual([]);
	});

	it('lets the clock idle through the soak when nothing else can run', () => {
		const program = packWindow([abc()[0]], window(360));
		expect(shape(program)).toEqual([
			['A', 240, 10, 0],
			['A', 260, 10, 1]
		]);
		expect(program.fits).toBe(true);
	});

	it('shows the whole overflowing morning and says how short it fell', () => {
		const program = packWindow(abc(), window(290));
		expect(program.fits).toBe(false);
		expect(program.entries).toHaveLength(6);
		expect(program.remedies.length).toBeGreaterThanOrEqual(1);
		expect(program.remedies.some((r) => r.includes('10 more minutes'))).toBe(true);
	});

	it('keeps a zone together and lets another zone borrow the soak', () => {
		// Two zones. The front has two stations that cover each other's soaks; the
		// bed is one station that cannot, so its single straight run may slot in.
		const runs: StationRun[] = [
			{ stationId: 'f1', zoneId: 'front', minutes: 20, precipMmPerHr: 16, intakeMmPerHr: 8 },
			{ stationId: 'f2', zoneId: 'front', minutes: 20, precipMmPerHr: 16, intakeMmPerHr: 8 },
			{ stationId: 'bed', zoneId: 'bed', minutes: 30, precipMmPerHr: 0, intakeMmPerHr: 8 }
		];
		const program = packWindow(runs, window(400));
		expect(shape(program)).toEqual([
			['f1', 240, 10, 0],
			['f2', 250, 10, 0],
			['f1', 260, 10, 1],
			['f2', 270, 10, 1],
			['bed', 280, 30, 0]
		]);
	});

	it('never lets a borrowed cycle outlast the soak it fills', () => {
		// The lone lawn station soaks 10 minutes at a time; the bed's 30-minute
		// straight run does not fit in that, so the lawn finishes first.
		const runs: StationRun[] = [
			{ stationId: 'lawn', zoneId: 'lawn', minutes: 20, precipMmPerHr: 16, intakeMmPerHr: 8 },
			{ stationId: 'bed', zoneId: 'bed', minutes: 30, precipMmPerHr: 0, intakeMmPerHr: 8 }
		];
		expect(shape(packWindow(runs, window(400)))).toEqual([
			['lawn', 240, 10, 0],
			['lawn', 260, 10, 1],
			['bed', 270, 30, 0]
		]);
	});

	it('finishes earlier when two valves may run at once', () => {
		const endOf = (p: ReturnType<typeof packWindow>) =>
			Math.max(...p.entries.map((e) => e.startMin + e.minutes));
		const one = packWindow(abc(), window(360), 1);
		const two = packWindow(abc(), window(360), 2);
		expect(endOf(two)).toBeLessThan(endOf(one));
	});

	it('runs a gentle station straight through, no cycling', () => {
		const program = packWindow(
			[{ stationId: 'drip', minutes: 45, precipMmPerHr: 0, intakeMmPerHr: 8 }],
			window(540)
		);
		expect(shape(program)).toEqual([['drip', 240, 45, 0]]);
	});

	it('never lets a station beat the soil, soak included', () => {
		const run: StationRun = { stationId: 'A', minutes: 21, precipMmPerHr: 40, intakeMmPerHr: 8 };
		const { entries } = packWindow([run], { startMin: 240, endMin: 600 });
		expect(entries.reduce((sum, e) => sum + e.minutes, 0)).toBe(21);
		// Earlier cycles take the extra minute when the split is not even.
		expect(entries.map((e) => e.minutes)).toEqual([5, 4, 4, 4, 4]);
		// Water plus the rest owed after it: the average rate over that never
		// beats the soil, which is the whole point of cycling.
		const surplus = (run.precipMmPerHr - run.intakeMmPerHr) / run.intakeMmPerHr;
		for (let i = 0; i < entries.length; i++) {
			const soak = Math.ceil(entries[i].minutes * surplus);
			const next = entries[i + 1];
			if (next)
				expect(next.startMin).toBeGreaterThanOrEqual(
					entries[i].startMin + entries[i].minutes + soak
				);
			const applied = (entries[i].minutes / 60) * run.precipMmPerHr;
			const hours = (entries[i].minutes + soak) / 60;
			expect(applied / hours).toBeLessThanOrEqual(run.intakeMmPerHr + 1e-9);
		}
	});
});

describe('programForPlan', () => {
	const CAPACITY_LPM = 30;
	const plan = buildPlan(sampleYard, sampleZones, { seed: 1 });
	const stations = buildStations(plan.sprinklers, plan.dripNets, CAPACITY_LPM);
	const program = programForPlan(
		stations,
		plan.zones,
		plan.sprinklers,
		plan.dripNets,
		sampleYard.soil,
		DEFAULT_WINDOW
	);

	/** Index of each of a zone's entries in the packed timeline. */
	const rowsOf = (zoneId: string): number[] => {
		const ids = new Set(stations.filter((s) => s.zoneId === zoneId).map((s) => s.id));
		return program.entries.flatMap((e, i) => (ids.has(e.stationId) ? [i] : []));
	};

	it('runs each zone as one event, start to finish', () => {
		for (const zoneId of new Set(stations.map((s) => s.zoneId))) {
			const rows = rowsOf(zoneId);
			expect(rows.length, zoneId).toBeGreaterThan(0);
			// One unbroken run of the timeline: no other zone in the middle of it.
			expect(rows[rows.length - 1] - rows[0] + 1, zoneId).toBe(rows.length);
		}
	});

	it("finishes the front lawn's three stations before the back lawn starts", () => {
		const front = rowsOf('z-front');
		expect(new Set(front.map((i) => program.entries[i].stationId)).size).toBe(3);
		expect(Math.max(...front)).toBeLessThan(Math.min(...rowsOf('z-back')));
	});

	it('still fits the morning window', () => {
		expect(program.fits).toBe(true);
		expect(program.remedies).toEqual([]);
	});

	it('gives every station a turn', () => {
		for (const s of stations) {
			expect(
				program.entries.some((e) => e.stationId === s.id),
				s.id
			).toBe(true);
		}
	});

	it('runs each station for exactly the minutes its share of the zone earns', () => {
		const zoneFlow = new Map<string, number>();
		for (const s of stations) zoneFlow.set(s.zoneId, (zoneFlow.get(s.zoneId) ?? 0) + s.flowLpm);

		for (const s of stations) {
			const zone = plan.zones.find((z) => z.id === s.zoneId)!;
			const expected = Math.max(
				1,
				Math.round((zone.regimen.minutes * s.flowLpm) / zoneFlow.get(s.zoneId)!)
			);
			const total = program.entries
				.filter((e) => e.stationId === s.id)
				.reduce((sum, e) => sum + e.minutes, 0);
			expect(total, s.id).toBe(expected);
		}
	});

	it('cycles the sprinkler stations and leaves the drip alone', () => {
		const cyclesOf = (id: string) => program.entries.filter((e) => e.stationId === id).length;
		const spray = stations.find((s) => s.zoneId === 'z-front')!;
		const drip = stations.find((s) => s.zoneId === 'z-bed')!;
		// Spray puts down 40 mm/hr on loam's 8 — five cycles.
		expect(cyclesOf(spray.id)).toBe(Math.ceil(40 / SOIL_INTAKE_MM_PER_HR.loam));
		expect(cyclesOf(drip.id)).toBe(1);
	});
});
