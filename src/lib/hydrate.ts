/**
 * Laying the plan in stages, with the thread handed back in between.
 *
 * The engine (`src/lib/irrigation/`) stays what it always was: one sync, pure
 * pass over the yard. What changed is who drives it. `buildPlan` drains
 * {@link planSteps} in a tight loop and holds the main thread for as long as
 * that takes; the page drives the same generator one step at a time and lets
 * the browser breathe at every seam, so the ground and the chrome are on
 * screen before a single head is laid and the chips still answer while the
 * pipes are going in.
 *
 * Because it is the SAME generator, "staged" and "one-shot" are not two
 * implementations that have to be kept in step — they are one run of one piece
 * of code, stopped in different places. `hydrate.test.ts` pins that.
 *
 * Since T-018-02 the steps do not have to be generated HERE, either: hand in
 * {@link HydrationHooks.steps} and they arrive from a worker instead
 * (`solve.ts`), one `postMessage` at a time. Same commits, same stages, same
 * order — the orchestrator below cannot tell, which is the point.
 *
 * Nothing here is Svelte, and nothing here is DOM: the yielding itself arrives
 * from outside as {@link HydrationHooks.breathe}, the way `profile.ts` takes
 * its clock. A test hands in `() => Promise.resolve()` and the whole thing
 * runs in node.
 */
import { planSteps } from './irrigation/plan.ts';
import type { PlanCommit, PlanOptions, PlanStep } from './irrigation/plan.ts';
import type { PlanSteps } from './solve-protocol.ts';
import type { Hydrozone, IrrigationPlan, Yard } from './irrigation/types.ts';

/**
 * How far a plan has come up, in the order the screen fills.
 *
 * `ground` is the yard alone — plots, keep-out hatching, the house and the
 * drive — which is what the page paints before it asks anybody to solve
 * anything. Every stage after it is something the solver handed back:
 *
 * - `heads` — the sprinkler heads are down.
 * - `pipes` — every run is in: the mainline, the laterals, the drip.
 * - `water` — where the water lands, and the fortnight of soil behind it.
 * - `plants` — what could grow here, laid off that water.
 * - `settled` — nothing left to compute; the busy chip comes down.
 */
export type HydrationStage = 'ground' | 'heads' | 'pipes' | 'water' | 'plants' | 'settled';

/** The stages in the order they arrive — see {@link HydrationStage}. */
export const STAGE_ORDER: readonly HydrationStage[] = [
	'ground',
	'heads',
	'pipes',
	'water',
	'plants',
	'settled'
];

/** Whether a plan this far along has got as far as `mark`. */
export function reached(stage: HydrationStage, mark: HydrationStage): boolean {
	return STAGE_ORDER.indexOf(stage) >= STAGE_ORDER.indexOf(mark);
}

/** Which stage a settled part of the plan puts the page into. */
const STAGE_OF: Record<PlanCommit['kind'], HydrationStage> = {
	heads: 'heads',
	// The drip is pipe like any other pipe: it lands in the same stage the
	// mainline and the laterals do, and the page says "pipes" about all of it.
	pipes: 'pipes',
	drip: 'pipes',
	// The finished plan is what the water report is read off, so the page steps
	// on through `water` and `plants` from here under its own power.
	report: 'water'
};

/** What the page hands the orchestrator so it can paint as the plan lands. */
export interface HydrationHooks {
	/**
	 * A part of the plan has settled — hang it on the screen. Always a whole
	 * snapshot (see {@link PlanCommit}); a half-routed zone never arrives here.
	 */
	commit?(commit: PlanCommit): void;
	/** The page has moved on to this stage. Called in {@link STAGE_ORDER}. */
	stage?(stage: HydrationStage): void;
	/**
	 * Every seam, commit or not — the hook a test counts and the profile panel
	 * reads. Called before `commit`, so a listener sees the seam then the goods.
	 */
	step?(step: PlanStep): void;
	/**
	 * Hand the main thread back, and come back when it is ours again. The
	 * argument is whatever settled at this seam, or null when nothing did, so a
	 * caller can wait for the paint after a commit and merely yield otherwise.
	 *
	 * Default: a macrotask, which is enough for a test and enough for node.
	 */
	breathe?(commit: PlanCommit | null): Promise<void>;
	/**
	 * Whether this hydration has been overtaken — the tap moved again, the yard
	 * was swapped — in which case it stops where it is and commits nothing more.
	 */
	cancelled?(): boolean;
	/**
	 * Where the stages come from. Left off, they come from {@link planSteps}
	 * right here, which is the T-018-01 path and what every test drives.
	 *
	 * A worker is the other source (T-018-02): `solve.ts` hands in a reader
	 * whose `next()` resolves as each stage lands over a `postMessage`. That is
	 * the ONLY difference between solving on the thread and solving off it —
	 * everything below this line, the commits and the stages and the painting,
	 * is the same code either way, which is what stops the two from drifting.
	 */
	steps?: PlanSteps;
}

/** The default breathe: one macrotask, and nothing about a screen. */
const macrotask = (): Promise<void> => new Promise<void>((resolve) => setTimeout(resolve, 0));

/**
 * Lay the plan in stages, painting as it goes.
 *
 * Resolves with the finished plan, or with `null` when `cancelled` said so
 * partway — a caller that has already asked for a newer plan wants nothing
 * back from the old one.
 */
export async function hydratePlan(
	yard: Yard,
	zones: Hydrozone[],
	opts: PlanOptions = {},
	hooks: HydrationHooks = {}
): Promise<IrrigationPlan | null> {
	const breathe = hooks.breathe ?? macrotask;
	const steps: PlanSteps = hooks.steps ?? planSteps(yard, zones, opts);
	/** Nothing more is wanted from the source — it may be a worker. */
	const stop = (): null => {
		steps.stop?.();
		return null;
	};

	for (;;) {
		if (hooks.cancelled?.()) return stop();
		const next = await steps.next();
		if (next.done) {
			// The generator's last yield IS the finished plan, so by the time it
			// returns the page is already showing everything the plan holds. All
			// that is left is the derived work the stages below unlock.
			for (const stage of ['plants', 'settled'] as const) {
				await breathe(null);
				if (hooks.cancelled?.()) return stop();
				hooks.stage?.(stage);
			}
			return next.value;
		}
		const step = next.value;
		hooks.step?.(step);
		if (step.commit) {
			hooks.commit?.(step.commit);
			hooks.stage?.(STAGE_OF[step.commit.kind]);
		}
		await breathe(step.commit);
	}
}
