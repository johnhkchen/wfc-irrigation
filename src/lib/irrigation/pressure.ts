/**
 * Step down once: where a materialized system is allowed to cross from
 * pressurized pipe into drip tubing, and how many times.
 *
 * Pipe used to have no pressure domain, so nothing stopped a plan running the
 * 25 mm mainline straight into ½″ dripline halfway down the yard. In the ground
 * that junction is not a fitting, it is an ASSEMBLY — valve, filter, pressure
 * regulator, adapter, the control-zone kit `components.ts` already sells — and
 * an assembly is the expensive thing you economize. One per drip zone, at its
 * valve, not scattered mid-yard.
 *
 * So every pipe class now says which side of the regulator it lives on
 * (`PipeSpec.pressureDomain`), and this module is the check that reads it back
 * off a finished `DripSystem`, the way `validateNetwork` reads a solved network
 * back off its input:
 *
 * - walking every source-to-emitter path, **pressurized → low happens exactly
 *   once**, and only at the node carrying the control-zone kit;
 * - **low → pressurized never happens** — once the water is regulated, nothing
 *   downstream may be pipe rated for line pressure;
 * - **sprinkler-only paths are exempt**: a spray or rotor lateral runs at line
 *   pressure from the valve to the nozzle, crosses no step-down, and needs no
 *   kit;
 * - **every step-down sits downstream of the backflow preventer** at the
 *   headworks (`headworks.ts`), which is the safety order
 *   `CONTROL_ZONE_STAGE_ORDER` spells out and never a preference.
 *
 * A pipe-class change WITHIN a domain — mainline down to a 19 mm lateral, a
 * 13 mm lateral down to a ¼″ feeder — is an ordinary fitting and this module
 * has nothing to say about it. What it refuses is the free adapter: 19 mm poly
 * into 13 mm dripline with nothing between them.
 *
 * Tests trust this validator the way they trust `validateNetwork`: it rechecks
 * the finished parts from first principles rather than believing whoever built
 * them. Units follow types.ts — meters, y down. Pure and framework-free.
 */
import type {
	ControlZoneKit,
	DripPartRef,
	DripSystem,
	DripZoneStyle,
	PressureDomain
} from './components';
import {
	CONTROL_ZONE_STAGE_ORDER,
	POINT_EMITTER_REGULATOR_KPA,
	TAPE_REGULATOR_KPA,
	pressureDomainOf
} from './components';
import type { Headworks } from './headworks';
import { KIT_NODE_ID } from './materialize';
import type { Vec2 } from './types';

/** The `DripPartRef.kind` of the control-zone kit at the root of every system. */
const KIT_KIND = 'kit';

const refKey = (ref: DripPartRef): string => `${ref.kind}:${ref.id}`;

/** One crossing from pressurized pipe into low-pressure pipe. */
export interface StepDown {
	/** The part the water leaves pressurized — the kit, where the plan is right. */
	from: DripPartRef;
	/** The first low-pressure part below it. */
	to: DripPartRef;
	/** Where it happens on the plan, meters. */
	at: Vec2;
}

/** What {@link validatePressureDomains} needs beyond the system itself. */
export interface PressureDomainOptions {
	/**
	 * The headworks assembly this system's zone hangs off (T-003-08). Given
	 * one, every step-down is also checked to sit downstream of its backflow
	 * preventer — the strip is laid in flow order, so "downstream" is "further
	 * along the manifold than the backflow glyph".
	 */
	headworks?: Headworks;
}

/**
 * The regulator setting a drip zone of this style is bought with — the two
 * numbers `CONTROL_ZONE_KITS` is built from, said once here so the check and
 * the catalog cannot drift.
 */
const REGULATOR_KPA: Readonly<Record<DripZoneStyle, number>> = {
	tape: TAPE_REGULATOR_KPA,
	'point-emitter': POINT_EMITTER_REGULATOR_KPA
} as const;

/**
 * Which side of the regulator each part of a system sits on.
 *
 * A segment says so itself, through its pipe class. A fitting or a device says
 * whatever the pipe it is bolted to says, so it inherits from its parent. The
 * kit is the root and is fed by the mainline, so it is `pressurized` — which is
 * exactly what makes the kit the node a step-down is allowed to happen at.
 */
function domains(system: DripSystem): Map<string, PressureDomain> {
	const parentOf = new Map<string, DripPartRef>();
	for (const edge of system.edges) parentOf.set(refKey(edge.child), edge.parent);

	const classOf = new Map<string, PressureDomain>();
	for (const segment of system.segments) {
		classOf.set(refKey({ kind: 'segment', id: segment.id }), pressureDomainOf(segment.class));
	}

	const out = new Map<string, PressureDomain>();
	const maxHops = system.edges.length + 1;
	const resolve = (ref: DripPartRef): PressureDomain => {
		const own = classOf.get(refKey(ref));
		if (own) return own;
		// Not pipe: follow the parent chain up to the first thing that is, and
		// fall back to the kit's own side where nothing on the way says.
		let at: DripPartRef | undefined = ref;
		for (let hops = 0; at && hops < maxHops; hops++) {
			const known = classOf.get(refKey(at));
			if (known) return known;
			if (at.kind === KIT_KIND) return 'pressurized';
			at = parentOf.get(refKey(at));
		}
		return 'pressurized';
	};

	const every: DripPartRef[] = [
		{ kind: KIT_KIND, id: KIT_NODE_ID },
		...system.segments.map((s): DripPartRef => ({ kind: 'segment', id: s.id })),
		...system.fittings.map((f): DripPartRef => ({ kind: 'fitting', id: f.id })),
		...system.devices.map((d): DripPartRef => ({ kind: 'device', id: d.id }))
	];
	for (const ref of every) out.set(refKey(ref), resolve(ref));
	return out;
}

/** Where a part is on the plan, for a message a person can walk to. */
function positions(system: DripSystem): Map<string, Vec2> {
	const at = new Map<string, Vec2>();
	for (const s of system.segments) at.set(refKey({ kind: 'segment', id: s.id }), s.from);
	for (const f of system.fittings) at.set(refKey({ kind: 'fitting', id: f.id }), f.at);
	for (const d of system.devices) at.set(refKey({ kind: 'device', id: d.id }), d.at);
	return at;
}

/**
 * Every crossing from pressurized pipe into low-pressure pipe in this system,
 * in `edges` order.
 *
 * This is per EDGE, not per path: a kit whose header splits two ways leaves two
 * of them, and both are the same assembly. What matters is that every one of
 * them has the kit on its upstream side, and that each source-to-emitter path
 * walks through exactly one — which is what {@link validatePressureDomains}
 * checks. A sprinkler lateral has none at all.
 */
export function stepDowns(system: DripSystem): StepDown[] {
	const side = domains(system);
	const at = positions(system);
	const out: StepDown[] = [];
	for (const edge of system.edges) {
		const parent = side.get(refKey(edge.parent));
		const child = side.get(refKey(edge.child));
		if (parent === 'pressurized' && child === 'low') {
			out.push({
				from: edge.parent,
				to: edge.child,
				at: at.get(refKey(edge.child)) ?? at.get(refKey(edge.parent)) ?? [0, 0]
			});
		}
	}
	return out;
}

/** Plain words for a part, for a violation someone has to act on. */
const partName = (ref: DripPartRef): string =>
	ref.kind === KIT_KIND ? 'the control-zone kit' : `${ref.kind} ${ref.id}`;

const place = (at: Vec2): string => `(${at[0].toFixed(1)}, ${at[1].toFixed(1)})`;

/** The kit style a zone's devices call for — materialize.ts's rule, re-asked. */
function styleFor(system: DripSystem): DripZoneStyle {
	return system.devices.some((d) => d.kind === 'inline-tape') ? 'tape' : 'point-emitter';
}

/** What is wrong with a kit, as a list of complaints. */
function kitComplaints(kit: ControlZoneKit, wanted: DripZoneStyle): string[] {
	const v: string[] = [];
	if (kit.style !== wanted)
		v.push(`the control-zone kit is a ${kit.style} kit, but this zone's drip is ${wanted}`);
	const kPa = REGULATOR_KPA[wanted];
	if (kit.regulatorKPa !== kPa)
		v.push(
			`the control-zone kit regulates to ${kit.regulatorKPa} kPa, but ${wanted} drip wants ${kPa} kPa`
		);
	const stages = kit.components.map((c) => c.stage);
	if (stages.join(' ') !== CONTROL_ZONE_STAGE_ORDER.join(' '))
		v.push(
			`the control-zone kit is plumbed ${stages.join(' → ')}, not ${CONTROL_ZONE_STAGE_ORDER.join(' → ')}`
		);
	return v;
}

/**
 * Recheck a materialized system's pressure domains from first principles.
 *
 * Returns one plain-English line per thing wrong, empty where the system is
 * sound — the same shape, and the same contract, as `validateNetwork`.
 */
export function validatePressureDomains(
	system: DripSystem,
	opts: PressureDomainOptions = {}
): string[] {
	const v: string[] = [];
	const side = domains(system);
	const parentOf = new Map<string, DripPartRef>();
	for (const edge of system.edges) parentOf.set(refKey(edge.child), edge.parent);

	// --- Nothing may go back UP a domain ------------------------------------
	for (const edge of system.edges) {
		if (side.get(refKey(edge.parent)) === 'low' && side.get(refKey(edge.child)) === 'pressurized')
			v.push(
				`${partName(edge.child)} is pressurized pipe fed by ${partName(edge.parent)}, which is ` +
					`already downstream of the regulator — water never steps back up`
			);
	}

	// --- Every step-down happens at a kit, and nowhere else ------------------
	const crossings = stepDowns(system);
	for (const crossing of crossings) {
		if (crossing.from.kind === KIT_KIND) continue;
		v.push(
			`${partName(crossing.to)} is drip tubing hung straight off ${partName(crossing.from)} at ` +
				`${place(crossing.at)} — a step-down needs a control-zone kit (valve, filter, ` +
				`regulator, adapter), not a bare fitting`
		);
	}

	// --- One step-down per path, source to emitter ---------------------------
	const stepsAt = new Set(crossings.map((c) => refKey(c.to)));
	const maxHops = system.edges.length + 1;
	let regulated = 0;
	for (const device of system.devices) {
		const ref: DripPartRef = { kind: 'device', id: device.id };
		let crossed = 0;
		let at2: DripPartRef | undefined = ref;
		for (let hops = 0; at2 && hops < maxHops; hops++) {
			if (stepsAt.has(refKey(at2))) crossed++;
			if (at2.kind === KIT_KIND) break;
			at2 = parentOf.get(refKey(at2));
		}
		// A sprinkler runs at line pressure the whole way: no step-down, no kit.
		if (device.kind === 'sprinkler-head') {
			if (crossed !== 0)
				v.push(
					`sprinkler ${device.id} at ${place(device.at)} is fed through ${crossed} ` +
						`step-${crossed === 1 ? 'down' : 'downs'} — a spray or rotor runs at line pressure`
				);
			continue;
		}
		regulated++;
		if (crossed !== 1)
			v.push(
				`${device.kind} ${device.id} at ${place(device.at)} sits ${crossed} step-downs from the ` +
					`tap, not 1 — every drip path crosses the regulator exactly once`
			);
	}

	// --- The kit is the right kit, and there is a backflow above it ----------
	if (regulated > 0) {
		v.push(...kitComplaints(system.kit, styleFor(system)));
		if (!system.kit.components.some((c) => c.stage === 'backflow'))
			v.push('the control-zone kit carries no backflow preventer');
	}

	const works = opts.headworks;
	if (works && crossings.length > 0) {
		const backflow = works.parts.find((p) => p.kind === 'backflow');
		const kitPart = works.parts.find(
			(p) => p.kind === 'control-zone' && p.zoneId === system.zoneId
		);
		if (!backflow)
			v.push(
				`${system.zoneId} steps down to drip, but the headworks carries no backflow preventer ` +
					`for it to sit downstream of`
			);
		else if (!kitPart)
			v.push(`${system.zoneId} steps down to drip, but the headworks hangs no kit for it`);
		else if (kitPart.at[0] <= backflow.at[0])
			v.push(
				`${system.zoneId}'s kit sits at or above the backflow preventer on the headworks — ` +
					`every step-down belongs downstream of it`
			);
	}

	return v;
}
