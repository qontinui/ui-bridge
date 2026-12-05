// @vitest-environment node
// esbuild checks that TextEncoder yields this realm's Uint8Array, which jsdom breaks.
/**
 * Production exclusion (3): plan D4's proof that the time control is absent
 * from production bundles.
 *
 * Three fixtures are bundled with the root's esbuild against this package's
 * BUILT `dist/` (vitest.global-setup.ts rebuilds it when stale), resolved
 * through the workspace link exactly as a consumer resolves the package. The
 * options are identical but for `process.env.NODE_ENV`:
 *   1. production, importing `/dev` and calling it unconditionally: 0 of 4;
 *   2. development, the same fixture: 4 of 4 (the positive control — it shows
 *      the search can find them);
 *   3. development, the main entry only: 0 of 4.
 */
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { describe, expect, it } from 'vitest';

const PACKAGE_DIR = dirname(dirname(dirname(fileURLToPath(import.meta.url))));

const TIME_ACTION_IDS = ['time.freeze', 'time.step', 'time.setWorldTime', 'time.resume'];

const DEV_FIXTURE = `
import { enableSceneTimeControl } from '@qontinui/ui-bridge-scene/dev';
const clock = {
  tick: () => 0,
  sunPosition: () => [0, 0, 0],
  freeze() {},
  resume() {},
  step() {},
  setTime() {},
};
export const result = enableSceneTimeControl('city', clock);
`;

const MAIN_FIXTURE = `
import { SceneBridge, useSceneEntity } from '@qontinui/ui-bridge-scene';
export const parts = [SceneBridge, useSceneEntity];
`;

async function bundle(contents: string, nodeEnv: 'production' | 'development'): Promise<string> {
  const result = await build({
    stdin: { contents, resolveDir: PACKAGE_DIR, sourcefile: 'fixture.js', loader: 'js' },
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'browser',
    minifySyntax: true,
    treeShaking: true,
    logLevel: 'silent',
    define: { 'process.env.NODE_ENV': JSON.stringify(nodeEnv) },
    external: [
      'react',
      'react/*',
      'react-dom',
      'three',
      'three/*',
      '@react-three/fiber',
      '@qontinui/ui-bridge',
      '@qontinui/ui-bridge/*',
    ],
  });
  return result.outputFiles.map((f) => f.text).join('\n');
}

function idsIn(code: string): string[] {
  return TIME_ACTION_IDS.filter((id) => code.includes(id));
}

describe('production exclusion', () => {
  it('a production bundle importing /dev and calling it carries 0 of the 4 action ids', async () => {
    const code = await bundle(DEV_FIXTURE, 'production');
    // The dev entry WAS bundled: its production answer is in the output.
    expect(code.includes('production_build')).toBe(true);
    expect(idsIn(code)).toEqual([]);
  });

  it('the same fixture bundled for development carries 4 of 4', async () => {
    const code = await bundle(DEV_FIXTURE, 'development');
    expect(idsIn(code)).toEqual(['time.freeze', 'time.step', 'time.setWorldTime', 'time.resume']);
  });

  it('a development bundle of the main entry only carries 0 of 4', async () => {
    const code = await bundle(MAIN_FIXTURE, 'development');
    expect(code.includes('scene:')).toBe(true);
    expect(idsIn(code)).toEqual([]);
  });
});
