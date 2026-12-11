import { defineConfig } from 'vitest/config';
import { SMOKE_TEST_TIMEOUT_MS } from './src/test-support/loss-report-wait';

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
    // Shared with the health smoke's H-2, whose loss-report wait spends what
    // is left of it (`src/test-support/loss-report-wait.ts`).
    testTimeout: SMOKE_TEST_TIMEOUT_MS,
    hookTimeout: 240_000,
  },
});
