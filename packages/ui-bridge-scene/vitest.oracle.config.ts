import { defineConfig } from 'vitest/config';

/**
 * The oracle's own config (plan 2026-12-07 Phase 2). It does not import
 * `vitest.config.ts`, so no file outside the oracle's TRUTH paths changes how
 * the oracle mounts a world, and the package's `npm test` never picks these
 * files up. `SCENE_ORACLE_CLI` selects the one-file runner behind
 * `scripts/scene-oracle.mjs`.
 */
export default defineConfig({
  resolve: { mainFields: ['module', 'jsnext:main', 'jsnext', 'main'] },
  test: {
    environment: 'jsdom',
    globals: false,
    include: process.env.SCENE_ORACLE_CLI
      ? ['oracle/harness/cli-entry.ts']
      : ['oracle/**/*.oracle.ts'],
    exclude: ['node_modules', 'dist', '**/*smoke*'],
    globalSetup: ['./oracle/harness/global-setup.ts'],
    setupFiles: ['./oracle/harness/setup.ts'],
    testTimeout: 600_000,
    maxWorkers: 4,
    server: { deps: { inline: [/@react-three\//] } },
  },
});
