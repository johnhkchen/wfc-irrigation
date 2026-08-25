/**
 * What the page and the solving worker say to each other.
 *
 * The engine (`src/lib/irrigation/`) is pure TS over plain data, which is
 * exactly what `postMessage` wants: the yard goes across, the stages come
 * back, and nothing on either side has to know which thread it is on. This
 * module is BOTH ends of that conversation and nothing else — the far end
 * ({@link runSolve}) drains the same {@link planSteps} generator the page
 * drains inline, and the near end ({@link readSolve}) turns the messages back
 * into that same generator's shape, so `hydrate.ts` above it cannot tell the
 * difference.
 *
 * One implementation of the stage logic, wrapped twice. Nothing here forks it.
 *
 * Everything crossing is structured-clone-safe by construction: plain objects,
 * arrays and numbers, no functions and no class instances. That is why the
 * profiler cannot cross — a `Profiler` is a pair of closures — so the request
 * carries a `profile` FLAG and the far side builds its own clock and sends the
 * finished span tree home with the plan (a {@link SpanNode} is plain data).
 *
 * Framework-free: no DOM types, no Svelte, no `Worker`. A test in node hands
 * {@link readSolve} a port that calls {@link runSolve} on the same thread, and
 * the whole protocol runs with no worker anywhere near it.
 */
import { planSteps } from './irrigation/plan.ts';
import type { PlanStep } from './irrigation/plan.ts';
import type { SupplyRouter } from './irrigation/steiner.ts';
import { makeProfiler } from './irrigation/profile.ts';
import type { SpanNode } from './irrigation/profile.ts';
import type { Hydrozone, IrrigationPlan, Yard } from './irrigation/types.ts';

/**
 * The clone-safe half of `PlanOptions` — everything the solver reads that is
 * plain data. `profiler` is deliberately absent; `profile` stands in for it.
 */
export interface WirePlanOptions {
	/** Seed for the drip solver; new seed = new layout ("reshuffle"). */
	seed?: number;
	/** Which router lays the supply runs. Only a control test sets this. */
	router?: SupplyRouter;
	/** Plan supply runs in the open before validating on the grid. */
	openRoute?: boolean;
	/** Hold every supply run to one way into each piece of ground. */
	portals?: boolean;
	/** Choose each station's feed point for the pressure it saves. */
	feedPoint?: boolean;
	/**
	 * Time the run on the far side and send the span tree back with the plan.
	 * The clock is the far side's own: a profiler cannot cross a postMessage.
	 */
	profile?: boolean;
}

/** The one thing the page ever asks for: lay this yard. */
export interface SolveRequest {
	kind: 'solve';
	yard: Yard;
	zones: Hydrozone[];
	options: WirePlanOptions;
}

/**
 * Everything the solving side ever says back.
 *
 * `step` is one seam of {@link planSteps}, verbatim — the same span name and
 * the same whole-snapshot commit the inline path yields. `done` is the
 * finished plan, plus the span tree when the request asked to be timed.
 */
export type SolveMessage =
	| { kind: 'step'; step: PlanStep }
	| { kind: 'done'; plan: IrrigationPlan; tree: SpanNode | null }
	| { kind: 'failed'; reason: string };

/**
 * One end of the conversation, seen from the page.
 *
 * A real worker is one of these (see `solve.ts`); so is a stub in a test, and
 * so is the deliberately broken one the fallback is proved against. Nothing
 * here mentions `Worker`, which is what lets the protocol be tested in node.
 */
export interface SolvePort {
	/** Send the request across. */
	post(request: SolveRequest): void;
	/** Every message the far side posts, in order. */
	onMessage(handler: (message: SolveMessage) => void): void;
	/** The far side died outright — a bad module, a thrown top-level error. */
	onError(handler: (reason: string) => void): void;
	/** Nothing more is wanted: stand the far side down. */
	close(): void;
}

/**
 * A source of plan stages, drained the way `hydrate.ts` drains one.
 *
 * A plain `planSteps` generator satisfies this, and so does {@link readSolve}'s
 * async reader — which is the whole trick: the orchestrator awaits `next()` and
 * never learns which one it has.
 */
export interface PlanSteps {
	next():
		IteratorResult<PlanStep, IrrigationPlan> | Promise<IteratorResult<PlanStep, IrrigationPlan>>;
	/** Give up on the rest — the run was overtaken, or it failed. */
	stop?(): void;
}

/**
 * THE FAR SIDE. Lay the yard the request names, posting every seam as it goes.
 *
 * Synchronous from end to end: this runs on a thread of its own, so there is
 * nobody to hand it back to and nothing to breathe for. It drains exactly the
 * generator the inline path drains, which is why the two agree byte for byte.
 *
 * `now` is the far side's clock, injected the way `profile.ts` always takes
 * one — `() => performance.now()` in a worker, a counter in a test — and only
 * consulted when the request asked to be timed.
 */
export function runSolve(
	request: SolveRequest,
	post: (message: SolveMessage) => void,
	now?: () => number
): void {
	try {
		const profiler = request.options.profile && now ? makeProfiler(now) : null;
		const steps = planSteps(request.yard, request.zones, {
			...toPlanOptions(request.options),
			...(profiler ? { profiler } : {})
		});
		for (;;) {
			const next = steps.next();
			if (next.done) {
				post({ kind: 'done', plan: next.value, tree: profiler ? profiler.tree() : null });
				return;
			}
			post({ kind: 'step', step: next.value });
		}
	} catch (err) {
		post({ kind: 'failed', reason: reasonOf(err) });
	}
}

/** The wire options as the engine's own, minus the flag it does not know. */
function toPlanOptions(options: WirePlanOptions): {
	seed?: number;
	router?: SupplyRouter;
	openRoute?: boolean;
	portals?: boolean;
	feedPoint?: boolean;
} {
	return {
		...(options.seed === undefined ? {} : { seed: options.seed }),
		...(options.router === undefined ? {} : { router: options.router }),
		...(options.openRoute === undefined ? {} : { openRoute: options.openRoute }),
		...(options.portals === undefined ? {} : { portals: options.portals }),
		...(options.feedPoint === undefined ? {} : { feedPoint: options.feedPoint })
	};
}

/** Whatever was thrown, said in a sentence a person could read. */
export function reasonOf(err: unknown): string {
	if (err instanceof Error) return err.message || err.name;
	return typeof err === 'string' && err.length > 0 ? err : 'the solver failed without saying why';
}

/**
 * THE NEAR SIDE. Ask a port to lay the yard, and read its answers back as
 * plan stages.
 *
 * The request goes out at once and the stages queue up as they land, so a
 * caller that is slow to ask for the next one loses nothing: the far side is
 * never waiting on the page. A `failed` message, a dead port, or a port that
 * closes before the plan lands all come back out of `next()` as a rejection,
 * which is what the caller falls back on (see `solve.ts`).
 *
 * `onTree` is handed the span tree that arrived with the plan, or null when
 * the request was not timed.
 */
export function readSolve(
	port: SolvePort,
	request: SolveRequest,
	onTree?: (tree: SpanNode | null) => void
): PlanSteps {
	type Result = IteratorResult<PlanStep, IrrigationPlan>;
	// What has landed and nobody has asked for yet, and who is asking with
	// nothing to hand them. Only one of the two is ever non-empty.
	const landed: Result[] = [];
	const waiting: { resolve: (r: Result) => void; reject: (e: Error) => void }[] = [];
	let failure: Error | null = null;
	let finished = false;

	const settle = (result: Result): void => {
		const next = waiting.shift();
		if (next) next.resolve(result);
		else landed.push(result);
	};

	const fail = (reason: string): void => {
		if (finished) return;
		finished = true;
		failure = new Error(reason);
		port.close();
		for (const waiter of waiting.splice(0)) waiter.reject(failure);
	};

	port.onMessage((message) => {
		if (finished) return;
		switch (message.kind) {
			case 'step':
				settle({ done: false, value: message.step });
				break;
			case 'done':
				finished = true;
				onTree?.(message.tree);
				settle({ done: true, value: message.plan });
				break;
			case 'failed':
				fail(message.reason);
				break;
		}
	});
	port.onError((reason) => fail(reason));

	try {
		port.post(request);
	} catch (err) {
		fail(reasonOf(err));
	}

	return {
		next(): Result | Promise<Result> {
			const ready = landed.shift();
			if (ready) return ready;
			if (failure) return Promise.reject(failure);
			return new Promise<Result>((resolve, reject) => waiting.push({ resolve, reject }));
		},
		stop(): void {
			// Always, even when the plan already landed: a worker nobody closes
			// is a thread still sitting there, and this one is never reused.
			finished = true;
			port.close();
		}
	};
}
