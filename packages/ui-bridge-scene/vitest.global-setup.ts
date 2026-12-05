import { UI_BRIDGE, buildIfStale } from '../../test-support/build-if-stale.mjs';

/** This package's dist, which the production-exclusion test bundles. */
const SCENE = {
  dir: 'packages/ui-bridge-scene',
  outputs: [
    'dist/index.js',
    'dist/index.cjs',
    'dist/index.d.ts',
    'dist/dev/index.js',
    'dist/dev/index.cjs',
    'dist/dev/index.d.ts',
  ],
  inlines: [],
};

/**
 * Runs once, in vitest's main process, before any test worker starts: builds
 * `@qontinui/ui-bridge` (every test reads its dist) and then this package
 * (the production-exclusion test bundles `dist/`), each when its dist is
 * missing or stale (test-support/build-if-stale.mjs).
 *
 * `scripts/mutation-check.mjs` sets `UI_BRIDGE_SCENE_MUTANT_RUN=1`: it has
 * already built this package from the UNMUTATED source, and rebuilding here
 * would write the mutant into `dist/`, which outlives the run. Core is still
 * built, because the mutant does not touch it.
 */
export default async function setup(): Promise<void> {
  const mutantRun = process.env.UI_BRIDGE_SCENE_MUTANT_RUN === '1';
  await buildIfStale(mutantRun ? [UI_BRIDGE] : [UI_BRIDGE, SCENE]);
}
