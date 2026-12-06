import { defineConfig } from 'vitest/config';

/**
 * The real-browser smokes (`npm run test:smoke`): each `*.smoke.test.ts` opens
 * the fixture app in Playwright's Chromium under the render lanes of
 * `test-support/render-lane.json`. They run in node; the page is bundled from
 * source by the test itself (`src/test-support/smoke/fixture-server.ts`), so
 * nothing here needs a built dist. `vitest.config.ts` excludes every smoke
 * file, so the unit floor never collects one.
 */
export default defineConfig({
  test: {
    environment: 'node',
    globals: false,
    include: ['src/**/*.smoke.test.{ts,tsx}'],
    exclude: ['node_modules', 'dist'],
    // Each file launches a software-rendered Chromium per lane: one file at a
    // time keeps two of them from competing for the same cores.
    fileParallelism: false,
    testTimeout: 120_000,
    hookTimeout: 240_000,
  },
});
