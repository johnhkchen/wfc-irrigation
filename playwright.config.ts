import { defineConfig } from '@playwright/test';

export default defineConfig({
	/*
	 * The dev server, not the built preview.
	 *
	 * `npm run preview` runs the build inside workerd, where the unused
	 * drizzle/libsql scaffolding (`src/lib/server/db`) throws on its own
	 * `file:` DATABASE_URL before a route is ever reached, and every page of
	 * the app comes back 500. Soak itself has no server side at all — the page
	 * is `ssr = false` and every solver runs in the browser — so `vite dev`
	 * serves exactly the app these tests are about, and serves it.
	 */
	webServer: { command: 'npm run dev', port: 5173 },
	testMatch: '**/*.e2e.{ts,js}'
});
