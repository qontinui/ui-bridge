/**
 * Builds `@qontinui/ui-bridge` and then this package before any worker starts,
 * as `vitest.global-setup.ts` does. A mutant run (`UI_BRIDGE_SCENE_MUTANT_RUN=1`)
 * builds core only: rebuilding this package would write the mutant into `dist/`.
 */
import { UI_BRIDGE, buildIfStale } from '../../../../test-support/build-if-stale.mjs';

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

export default async function setup(): Promise<void> {
  const mutantRun = process.env.UI_BRIDGE_SCENE_MUTANT_RUN === '1';
  await buildIfStale(mutantRun ? [UI_BRIDGE] : [UI_BRIDGE, SCENE]);
}
