/**
 * The solving worker: a yard in, the plan's stages out.
 *
 * Deliberately three lines of its own. Everything the worker actually DOES
 * lives in `solve-protocol.ts`, which is plain TS a node test can drive on one
 * thread — this file is only the shell that bolts it to `self`, and there is
 * nothing in it worth testing that testing it would reach.
 *
 * Vite bundles it from the `new Worker(new URL('./plan.worker.ts', ...))` in
 * `solve.ts`; nothing else imports it, and nothing here runs unless it is
 * actually a worker scope — `self` with no `document` beside it — so an
 * accidental import in node or on the page does nothing at all.
 */
import { runSolve } from './solve-protocol.ts';
import type { SolveRequest } from './solve-protocol.ts';

declare const self: {
	onmessage: ((event: { data: SolveRequest }) => void) | null;
	postMessage: (message: unknown) => void;
};

if (typeof self !== 'undefined' && typeof document === 'undefined') {
	self.onmessage = (event): void => {
		// The clock arrives from out here, outside the engine, exactly as it does
		// on the page — the worker is just where "out here" is this time.
		runSolve(
			event.data,
			(message) => self.postMessage(message),
			() => performance.now()
		);
	};
}
