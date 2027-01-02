import { availableParallelism } from 'node:os';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  // See `server.deps.inline` below: prefer the ES module builds.
  resolve: { mainFields: ['module', 'jsnext:main', 'jsnext', 'main'] },
  test: {
    environment: 'jsdom',
    globals: false,
    include: ['src/**/*.test.ts', 'src/**/*.test.tsx'],
    // Real-browser smoke files run under their own config (Phase 2). This
    // config's floor requires 0 skipped, so it must never collect one.
    exclude: ['node_modules', 'dist', '**/*smoke*'],
    // Under CI, at most 3 workers, the count vitest picks on the hosted 4-core
    // VM. Its default is one per CPU but one, 127 on nawa, whatever memory the
    // job's `ram-*` class allows. Set here and not through VITEST_MAX_WORKERS,
    // which would also replace the lower limits in packages/ui-bridge and
    // ui-bridge-scene's smoke config.
    // Outside CI at most 8, because several sessions run tests on one machine at
    // once: 9.2 instead of 12.4 GiB on 128 CPUs, in the same 29 s. Under 16 CPUs
    // vitest's default stands.
    maxWorkers: process.env.CI ? 3 : availableParallelism() >= 16 ? 8 : undefined,
    // Builds @qontinui/ui-bridge and this package once, before any worker
    // starts: the tests read core's dist, and the production-exclusion test
    // bundles this package's dist.
    globalSetup: ['./vitest.global-setup.ts'],
    testTimeout: 30_000,
    // React Three Fiber and its test renderer publish no `exports` map, so Node
    // would load their CommonJS builds, which `require('three')` — a second
    // copy of three beside the ES module this package imports. Inlining them
    // lets Vite take their `module` builds, so the whole suite shares one three.
    server: { deps: { inline: [/@react-three\//] } },
    setupFiles: ['./src/test-support/setup.ts'],
  },
});
