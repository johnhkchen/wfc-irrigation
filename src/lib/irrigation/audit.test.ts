import { describe, expect, it } from 'vitest';
import {
	auditPlan,
	renderAuditReport,
	runTimeMultiplier,
	headPrecipMmPerHr,
	CLEAN_BILL_LINE,
	CLEAN_PLAN_LINE,
	MAX_PRECIP_SPREAD,
	MIN_DU_LQ
} from './audit';
import type { AuditFinding, AuditFindingKind } from './audit';
import { buildStations } from './stations';
import { analyze } from './analysis';
import { headModel } from './catalog';
import { rectRing } from './geometry';
import type { Hydrozone, IrrigationPlan, Plot, SprinklerHead, Vec2, Yard } from './types';
import { emptyManifold } from './manifold';

/**
 * Four hand-built yards, each engineered to trip exactly one finding.
 *
 * All of them share a shape: a 1 x 1 m patch of lawn in the middle of a 20 x 20
 * yard, with full-circle heads placed either side of it. The patch sits where
 * the two throws overlap flatly, so coverage is even unless a fixture goes out
 * of its way to break it — which lets each of the other three findings be
 * tested without the evenness one firing alongside.
 */
const MODEL = headModel('spray-15');
const LAWN: Plot = { id: 'lawn', name: 'Lawn', kind: 'lawn', ring: rectRing(9.5, 9.5, 1, 1) };

const head = (id: string, at: Vec2, over: Partial<SprinklerHead> = {}): SprinklerHead => ({
	id,
	zoneId: 'z',
	plotId: 'lawn',
	at,
	modelId: MODEL.id,
	radiusM: MODEL.radiusM,
	arcStartDeg: 0,
	arcDeg: 360,
	flowLpm: MODEL.fullCircleFlowLpm,
	...over
});

const zone: Hydrozone = {
	id: 'z',
	name: 'Lawn',
	method: 'spray',
	plotIds: ['lawn'],
	regimen: { minutes: 20, runsPerWeek: 3 }
};

/** A whole plan around one sprinkler zone, analyzed for real. */
function makePlan(heads: SprinklerHead[], extraPlots: Plot[] = [], supplyLpm = 60): IrrigationPlan {
	const yard: Yard = {
		id: 'y',
		name: 'Test yard',
		size: [20, 20],
		plots: [LAWN, ...extraPlots],
		poc: [0, 0],
		supplyLpm,
		soil: 'loam'
	};
	const sprinklers = [
		{ zoneId: 'z', modelId: MODEL.id, heads, rows: [], spacingM: MODEL.radiusM, notes: [] }
	];
	return {
		yard,
		zones: [zone],
		sprinklers,
		dripNets: [],
		manifold: emptyManifold(yard),
		laterals: [],
		report: analyze(yard, [zone], sprinklers, [])
	};
}

/** One station holding every head: capacity well above what the heads draw. */
const auditOf = (plan: IrrigationPlan): AuditFinding[] =>
	auditPlan(plan, buildStations(plan.sprinklers, plan.dripNets, 1000));

const kinds = (findings: AuditFinding[]): AuditFindingKind[] => findings.map((f) => f.kind);

// The four fixtures.
const CLEAN = makePlan([head('h1', [7.5, 10]), head('h2', [12.5, 10])]);
const UNEVEN = makePlan([head('h1', [6, 10])]);
const OVERSPRAYING = makePlan(
	[head('h1', [7.5, 10]), head('h2', [12.5, 10])],
	[{ id: 'drive', name: 'Driveway', kind: 'paving', ring: rectRing(2, 8, 4, 4) }]
);
const MISMATCHED = makePlan([
	head('h1', [7.5, 10]),
	head('h2', [12.5, 10], { flowLpm: MODEL.fullCircleFlowLpm * 1.5 })
]);
const THIRSTY = makePlan([head('h1', [7.5, 10]), head('h2', [12.5, 10])], [], 5);

describe('auditPlan', () => {
	it('passes a plan with nothing wrong with it', () => {
		expect(auditOf(CLEAN)).toEqual([]);
		expect(CLEAN.report.zones[0].duLq).toBeGreaterThanOrEqual(MIN_DU_LQ);
	});

	it('flags a station whose driest patches lag the rest', () => {
		const findings = auditOf(UNEVEN);
		expect(kinds(findings)).toEqual(['low-uniformity']);
		expect(findings[0].data.duLq).toBeLessThan(MIN_DU_LQ);
		expect(findings[0].data.rtm).toBeGreaterThan(1);
	});

	it('flags a head throwing water onto the driveway', () => {
		const findings = auditOf(OVERSPRAYING);
		expect(kinds(findings)).toEqual(['overspray']);
		expect(findings[0].message).toContain('driveway');
		expect(findings[0].data.fraction).toBeGreaterThan(0.1);
	});

	it('flags a valve whose heads rain at different speeds', () => {
		const findings = auditOf(MISMATCHED);
		expect(kinds(findings)).toEqual(['unmatched-precip']);
		expect(findings[0].data.spread).toBeGreaterThan(MAX_PRECIP_SPREAD);
	});

	it('flags a station that asks for more than the tap gives', () => {
		const findings = auditOf(THIRSTY);
		expect(kinds(findings)).toEqual(['over-capacity']);
		expect(findings[0].data.flowLpm).toBeGreaterThan(findings[0].data.supplyLpm);
	});

	it('keys every finding to a real station and repeats itself exactly', () => {
		const stations = buildStations(OVERSPRAYING.sprinklers, OVERSPRAYING.dripNets, 1000);
		const first = auditPlan(OVERSPRAYING, stations);
		expect(auditPlan(OVERSPRAYING, stations)).toEqual(first);
		for (const f of first) {
			expect(stations.some((s) => s.id === f.stationId)).toBe(true);
		}
	});
});

describe('the numbers behind the sentences', () => {
	it('stretches the run time by a fifth at the evenness floor', () => {
		expect(runTimeMultiplier(0.7)).toBeCloseTo(1.22, 2);
		expect(runTimeMultiplier(1)).toBeCloseTo(1, 6);
	});

	it('spreads a head flow over the ground it actually throws on', () => {
		// A quarter-circle covers a quarter of the area, so the rate is unchanged
		// when the flow is quartered with it — that is matched precipitation.
		const full = head('h1', [10, 10]);
		const quarter = head('h2', [10, 10], { arcDeg: 90, flowLpm: full.flowLpm / 4 });
		expect(headPrecipMmPerHr(quarter)).toBeCloseTo(headPrecipMmPerHr(full), 6);
	});
});

describe('renderAuditReport', () => {
	it('prints every finding under its own station', () => {
		const findings = [...auditOf(UNEVEN), ...auditOf(OVERSPRAYING)];
		const report = renderAuditReport(findings);
		for (const f of findings) {
			expect(report).toContain(f.message);
			expect(report).toContain(`## Station ${f.stationId}`);
		}
	});

	it('gives a clean plan a clean bill', () => {
		const stations = buildStations(CLEAN.sprinklers, CLEAN.dripNets, 1000);
		const report = renderAuditReport(
			auditOf(CLEAN),
			stations.map((s) => s.id)
		);
		expect(report).toContain(CLEAN_PLAN_LINE);
		expect(report).toContain(CLEAN_BILL_LINE);
	});

	it('keeps the jargon out of the prose', () => {
		const report = renderAuditReport(auditOf(UNEVEN));
		expect(report).not.toContain('DU_LQ');
		expect(report).not.toContain('precipitation');
	});
});
