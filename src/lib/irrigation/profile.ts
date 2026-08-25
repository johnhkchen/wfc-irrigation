/**
 * Where the planner's time goes.
 *
 * The pipeline used to cost whatever it cost; nobody could say which stage.
 * This module is the measuring tape — and it is the ONLY place in
 * `src/lib/irrigation/` that is even allowed to say the words. The engine
 * never reads a clock for itself: a caller that wants timings hands in a
 * `now` function (in a browser that is `performance.now`, in a test it is a
 * counter, and either way it arrives from outside), and a caller that does not
 * gets {@link NOOP_PROFILER}, which measures nothing and allocates nothing.
 *
 * A purity test greps this directory for those words and expects to find them
 * only in this comment. See `profile.test.ts`.
 *
 * How it is used: `const end = profiler.start('route: fence bed')`, do the
 * work, `end()`. Spans nest by call order — a span started while another is
 * open is that one's child — so the tree falls out of the ordinary shape of
 * the code without anything having to be threaded but the profiler itself.
 *
 * Siblings sharing a name are ONE node with their time added up. That is what
 * makes a span inside a loop (the taut pass, run after run) readable instead of
 * four hundred rows, and it is why every span name here is stable and unique
 * per zone: two different things must never answer to the same name under the
 * same parent.
 *
 * Pure and framework-free TS: no DOM, no `Math.random`, no clock of its own.
 */

/**
 * Something that can time a stretch of work.
 *
 * `start` returns the thunk that ends the span. Calling it twice is harmless
 * and the second call does nothing — a stage that ends in a `finally` next to
 * an early return should not have to keep track.
 */
export interface Profiler {
	start(name: string): () => void;
}

/** One stage's time, and the stages it contains. */
export interface SpanNode {
	/** The stage's name, in plain English — `route: fence bed`. */
	name: string;
	/** Wall time inside this stage, its children included, milliseconds. */
	totalMs: number;
	/** Wall time this stage spent on its own work: `totalMs` less its children. */
	selfMs: number;
	/** The stages started while this one was open, in the order they started. */
	children: SpanNode[];
}

/** One step of a {@link ProfileReport.longestPath}. */
export interface ProfileStep {
	name: string;
	totalMs: number;
}

/** What a collected span tree adds up to. */
export interface ProfileReport {
	/** The tree as collected, root included. */
	root: SpanNode;
	/** Everything the root covers, milliseconds. */
	totalMs: number;
	/**
	 * The root-to-leaf chain whose names cost the most time added together —
	 * the stages to look at first. The root itself is the first step.
	 */
	longestPath: ProfileStep[];
}

/**
 * A profiler that also holds the tree it collected.
 *
 * Reading {@link tree} is a snapshot: spans still open are reported with the
 * time they have run so far, and reading again later reports more.
 */
export interface CollectingProfiler extends Profiler {
	tree(): SpanNode;
}

/** What the root of a collected tree is called. */
export const ROOT_SPAN = 'everything';

/** The one thunk {@link NOOP_PROFILER} ever hands back. */
const NOOP_END = (): void => {};

/**
 * The profiler that measures nothing — the default everywhere.
 *
 * Frozen, and `start` returns the same thunk every time, so a stage that is
 * not being profiled costs one property read and no allocation at all.
 */
export const NOOP_PROFILER: Profiler = Object.freeze({
	start: (): (() => void) => NOOP_END
});

/** A node while it is still being filled in. */
interface OpenNode {
	name: string;
	totalMs: number;
	children: OpenNode[];
	/** The children by name, so a repeated sibling lands back on its own node. */
	byName: Map<string, OpenNode>;
	parent: OpenNode | null;
	/** When the currently-open run of this span started; null when closed. */
	openedAt: number | null;
	/** How many opens are stacked on this node (a stage that recurses). */
	depth: number;
}

const openNode = (name: string, parent: OpenNode | null): OpenNode => ({
	name,
	totalMs: 0,
	children: [],
	byName: new Map(),
	parent,
	openedAt: null,
	depth: 0
});

/**
 * A profiler that collects a span tree, timed by the `now` you hand it.
 *
 * `now` is the whole injection: `() => performance.now()` in an app, and in a
 * test something like `let t = 0; () => (t += 7)`. It is called twice per
 * span and never anywhere else, which is what makes a profiled run and an
 * unprofiled run the same run.
 */
export function makeProfiler(now: () => number): CollectingProfiler {
	const root = openNode(ROOT_SPAN, null);
	root.openedAt = now();
	let at: OpenNode = root;

	const start = (name: string): (() => void) => {
		const parent = at;
		let node = parent.byName.get(name);
		if (!node) {
			node = openNode(name, parent);
			parent.byName.set(name, node);
			parent.children.push(node);
		}
		if (node.depth === 0) node.openedAt = now();
		node.depth++;
		at = node;

		let ended = false;
		return (): void => {
			if (ended) return;
			ended = true;
			node.depth--;
			if (node.depth === 0 && node.openedAt !== null) {
				node.totalMs += now() - node.openedAt;
				node.openedAt = null;
			}
			// Unwind to this span's parent. A caller that ends spans out of order
			// still leaves the cursor somewhere real rather than adrift.
			at = node.parent ?? root;
		};
	};

	const freeze = (node: OpenNode, endedAt: number): SpanNode => {
		const children = node.children.map((c) => freeze(c, endedAt));
		const running = node.openedAt !== null ? endedAt - node.openedAt : 0;
		const totalMs = node.totalMs + running;
		let inChildren = 0;
		for (const c of children) inChildren += c.totalMs;
		return { name: node.name, totalMs, selfMs: totalMs - inChildren, children };
	};

	return { start, tree: (): SpanNode => freeze(root, now()) };
}

/** Every root-to-leaf chain in a tree, each as the nodes along it. */
function chains(node: SpanNode, above: SpanNode[] = []): SpanNode[][] {
	const here = [...above, node];
	if (node.children.length === 0) return [here];
	const out: SpanNode[][] = [];
	for (const child of node.children) out.push(...chains(child, here));
	return out;
}

/**
 * Read a collected tree: what it came to, and the chain worth looking at.
 *
 * `longestPath` is the root-to-leaf chain whose `totalMs` add up highest. Ties
 * go to the chain that started first, which is the one the code ran first.
 */
export function report(root: SpanNode): ProfileReport {
	let best: SpanNode[] = [root];
	let bestMs = -Infinity;
	for (const chain of chains(root)) {
		let sum = 0;
		for (const node of chain) sum += node.totalMs;
		if (sum > bestMs + 1e-9) {
			best = chain;
			bestMs = sum;
		}
	}
	return {
		root,
		totalMs: root.totalMs,
		longestPath: best.map((node) => ({ name: node.name, totalMs: node.totalMs }))
	};
}
