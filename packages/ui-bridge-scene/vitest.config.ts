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
