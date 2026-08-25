/**
 * `pnpm run profile` — and `pnpm run profile --budget`.
 *
 * The readout itself is a vitest file (`src/lib/irrigation/profile-run.test.ts`)
 * for the reason T-017-02 gives: the engine is TypeScript with extensionless
 * imports, vitest already resolves that tree, and the ticket allows no new
 * dependencies. This wrapper exists only to carry ONE flag across that gap.
 *
 * Vitest runs tests in a child process, so a flag typed on the command line
 * never reaches the file that has to act on it — but the environment does. So
 * `--budget` is turned into `SOAK_PROFILE_BUDGET=1` here, and the test file
 * reads that. Every other argument is passed straight through to vitest.
 *
 * Node with no dependencies at all, which is what "no new npm dependencies"
 * means when a script needs to exist.
 */
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const args = process.argv.slice(2);
const budget = args.includes('--budget');
const passthrough = args.filter((arg) => arg !== '--budget');

const child = spawn(
	process.execPath,
	[
		join(root, 'node_modules', 'vitest', 'vitest.mjs'),
		'--project=server',
		'--run',
		'--disableConsoleIntercept',
		'src/lib/irrigation/profile-run.test.ts',
		...passthrough
	],
	{
		cwd: root,
		stdio: 'inherit',
		env: { ...process.env, ...(budget ? { SOAK_PROFILE_BUDGET: '1' } : {}) }
	}
);

child.on('exit', (code, signal) => {
	// A run killed by a signal is not a run that said no about the budget, so it
	// exits non-zero without pretending to be a verdict.
	process.exit(signal ? 1 : (code ?? 1));
});
