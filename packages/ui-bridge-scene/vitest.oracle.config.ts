import { defineConfig } from 'vitest/config';
import { swapPlugin } from './oracle/harness/swap-plugin';

/**
 * The oracle's own config (plan 2026-12-07 Phase 2). It does not import
 * `vitest.config.ts`, so no file outside the oracle's TRUTH paths changes how
 * the oracle mounts a world, and the package's `npm test` never picks these
 * files up. `SCENE_ORACLE_CLI` selects the one-file runner behind
 * `scripts/scene-oracle.mjs`. Under `scripts/mutation-check.mjs` only the
 * tests that mount the real bridge run: the rest cannot see a bridge mutant.
 */
export default defineConfig({
  plugins: [swapPlugin()],
  resolve: { mainFields: ['module', 'jsnext:main', 'jsnext', 'main'] },
  test: {
    environment: 'jsdom',
    globals: false,
    include: process.env.SCENE_ORACLE_CLI
      ? ['oracle/harness/cli-entry.ts']
      : process.env.UI_BRIDGE_SCENE_MUTANT_RUN
        ? ['oracle/**/*.bridge.oracle.ts']
        : ['oracle/**/*.oracle.ts'],
    exclude: ['node_modules', 'dist', '**/*smoke*'],
    globalSetup: ['./oracle/harness/global-setup.ts'],
    setupFiles: ['./oracle/harness/setup.ts'],
    testTimeout: 600_000,
    // The sweeps run their cases in `beforeAll`: past its timeout every test of
    // the block is skipped, and a mutant's verdict reads UNKNOWN.
    hookTimeout: 600_000,
    maxWorkers: 4,
    server: { deps: { inline: [/@react-three\//] } },
  },
});
