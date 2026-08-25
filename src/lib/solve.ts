/**
 * Which thread lays the plan — and what happens when that thread lets you down.
 *
 * Above this module, nothing knows. `hydrate.ts` drains plan stages and paints
 * them; `planner.svelte.ts` asks for a plan and hangs the layers on the screen.
 * This is the one place that decides whether those stages come out of a worker
 * (`plan.worker.ts`) or out of the same generator run inline, and it is the one
 * place that knows a worker can die.
 *
 * The rules, in order:
 *
 * 1. A page with `Worker` in it solves in a worker. The main thread then does
 *    nothing but paint, which is what the long-task budget in
 *    `off-the-thread.e2e.ts` holds it to.
 * 2. Anywhere without one — the vitest server project, SSR — solves inline, on
 *    the staged path T-018-01 built. Same generator, same plan.
 * 3. A worker that fails, at any point, is not fatal: the plan is laid again
 *    inline and still arrives. Every commit is a whole snapshot, so the second
 *    run simply paints over whatever the first got as far as.
 *
 * `solvedIn` comes back with the plan so the `?profile` strip can say which of
 * the three happened, in words.
 */
import { hydratePlan } from './hydrate.ts';
import type { HydrationHooks } from './hydrate.ts';
import { readSolve, reasonOf } from './solve-protocol.ts';
import type { SolveMessage, SolvePort, SolveRequest, WirePlanOptions } from './solve-protocol.ts';
import { makeProfiler } from './irrigation/profile.ts';
import type { SpanNode } from './irrigation/profile.ts';
import type { Hydrozone, IrrigationPlan, Yard } from './irrigation/types.ts';

/** Which side of the boundary did the work. */
export type SolvedIn = 'worker' | 'inline';

/** How a solve went: the plan, who laid it, and where its time went. */
export interface SolveResult {
	/** The finished plan, or null when a newer solve overtook this one. */
	plan: IrrigationPlan | null;
	/** Which side laid it — what the `?profile` strip says out loud. */
	solvedIn: SolvedIn;
	/** The span tree, when the solve was asked to time itself; else null. */
	tree: SpanNode | null;
	/** Why the worker was not used, in a sentence; null when it was. */
	fellBack: string | null;
}

/** Anything that can open a conversation with a solver. */
export type PortFactory = () => SolvePort;

export interface SolveOptions extends WirePlanOptions {
	/**
	 * Where to solve. Left off, a page uses a real worker and everywhere else
	 * solves inline ({@link defaultPort}); `null` forces inline; a factory of
	 * your own is how a test stands up a stub — including a broken one.
	 */
	port?: PortFactory | null;
}

/**
 * Whether this is somewhere a solving worker can actually be started: a page,
 * with `Worker` in it.
 *
 * `document` is in the test as well as `Worker` on purpose. Node's test runner
 * has no `Worker` today, but the interesting question is not "does the global
 * exist" — it is "is there a main thread here worth getting off", and that is
 * only true on a page.
 */
export function workerAvailable(): boolean {
	return typeof Worker !== 'undefined' && typeof document !== 'undefined';
}

/**
 * A conversation with a real `plan.worker.ts`, or null where none can run.
 *
 * The `new URL(...)` form is what Vite bundles a worker from — no plugin, no
 * dependency, no separate build step.
 */
export function defaultPort(): SolvePort | null {
	if (!workerAvailable()) return null;
	return portFor(new Worker(new URL('./plan.worker.ts', import.meta.url), { type: 'module' }));
}

/** A worker, wearing the framework-free shape the protocol talks to. */
export function portFor(worker: Worker): SolvePort {
	return {
		post: (request) => worker.postMessage(request),
		onMessage: (handler) =>
			worker.addEventListener('message', (event: MessageEvent) =>
				handler(event.data as SolveMessage)
			),
		onError: (handler) => {
			worker.addEventListener('error', (event: ErrorEvent) =>
				handler(event.message || 'the worker failed to start')
			);
			worker.addEventListener('messageerror', () =>
				handler('the worker sent something the page could not read')
			);
		},
		close: () => worker.terminate()
	};
}

/**
 * A port that is broken on purpose: it refuses the request and says so.
 *
 * It ships rather than living in a test because the fallback is a claim about
 * the APP — "a worker that dies still gets you a plan" — and the only honest
 * way to check that is to break the real page's worker and watch the real page
 * carry on. `?solve=broken` does exactly that; see `planner.svelte.ts`.
 */
export function faultyPort(): SolvePort {
	return {
		post: () => {
			throw new Error('the solving worker was broken on purpose (?solve=broken)');
		},
		onMessage: () => {},
		onError: () => {},
		close: () => {}
	};
}

/**
 * Lay the plan, off the main thread where that is possible, and paint it in
 * stages either way.
 *
 * `hooks` are `hydrate.ts`'s, verbatim: the same `commit`, `stage`, `step`,
 * `breathe` and `cancelled` the inline path takes, because the stages arriving
 * over a `postMessage` go through exactly the same commit path as the stages
 * arriving out of a generator.
 */
export async function solvePlan(
	yard: Yard,
	zones: Hydrozone[],
	options: SolveOptions = {},
	hooks: HydrationHooks = {}
): Promise<SolveResult> {
	const { port: factory, ...wire } = options;
	const port = factory === undefined ? defaultPort() : factory === null ? null : openPort(factory);

	if (port) {
		try {
			return await solveOverPort(port, yard, zones, wire, hooks);
		} catch (err) {
			// Rule 3: a worker that failed is a worker that is not going to lay
			// this plan. The page still wants one, so it is laid here instead.
			return { ...(await solveInline(yard, zones, wire, hooks)), fellBack: reasonOf(err) };
		}
	}
	return { ...(await solveInline(yard, zones, wire, hooks)), fellBack: null };
}

/** Open a port, treating a factory that throws as a port that failed. */
function openPort(factory: PortFactory): SolvePort {
	try {
		return factory();
	} catch (err) {
		// Handed back rather than thrown, so the one fallback below covers a
		// worker that would not start and a worker that died mid-solve alike.
		const reason = reasonOf(err);
		return {
			post: () => {
				throw new Error(reason);
			},
			onMessage: () => {},
			onError: () => {},
			close: () => {}
		};
	}
}

/** Drive one solve across a port; throws if the far side lets go. */
async function solveOverPort(
	port: SolvePort,
	yard: Yard,
	zones: Hydrozone[],
	wire: WirePlanOptions,
	hooks: HydrationHooks
): Promise<SolveResult> {
	let tree: SpanNode | null = null;
	const request: SolveRequest = { kind: 'solve', yard, zones, options: wire };
	const steps = readSolve(port, request, (sent) => (tree = sent));
	try {
		const plan = await hydratePlan(yard, zones, {}, { ...hooks, steps });
		return { plan, solvedIn: 'worker', tree, fellBack: null };
	} finally {
		// Overtaken, finished or failed — either way nothing more is wanted from
		// the far side, and a worker nobody stands down is a worker still solving.
		steps.stop?.();
	}
}

/** Lay it here, on the staged path, with our own clock if one was asked for. */
async function solveInline(
	yard: Yard,
	zones: Hydrozone[],
	wire: WirePlanOptions,
	hooks: HydrationHooks
): Promise<Omit<SolveResult, 'fellBack'>> {
	const { profile, ...rest } = wire;
	// Timing is a measurement, not an ingredient: the clock arrives from out
	// here, and the plan is the same plan either way.
	const profiler = profile ? makeProfiler(() => performance.now()) : null;
	const plan = await hydratePlan(
		yard,
		zones,
		{ ...rest, ...(profiler ? { profiler } : {}) },
		hooks
	);
	return { plan, solvedIn: 'inline', tree: profiler ? profiler.tree() : null };
}
