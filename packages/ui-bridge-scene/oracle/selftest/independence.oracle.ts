/** `truth/` imports nothing from three, React Three Fiber or the code under test. */
import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ORACLE_DIR } from '../harness/bank';
import { forbiddenImports } from './forbidden-imports';

const truth = resolve(ORACLE_DIR, 'truth');

describe('independence', () => {
  it('truth/ has no forbidden import', () => {
    expect(forbiddenImports(truth)).toEqual([]);
  });

  it.each([
    "import { Vector3 } from 'three';",
    "import { useThree } from '@react-three/fiber';",
    "import { projectBounds } from '../../src/projection';",
    "const m = await import('../../src');",
    "export * from '@qontinui/ui-bridge-scene';",
    "import 'three/examples/jsm/loaders/GLTFLoader.js';",
  ])('refuses a planted %s', (line) => {
    const root = mkdtempSync(join(tmpdir(), 'scene-oracle-plant-'));
    try {
      const planted = join(root, 'oracle', 'truth');
      cpSync(truth, planted, { recursive: true });
      writeFileSync(join(planted, 'planted.ts'), `${line}\n`);
      expect(forbiddenImports(planted).map((f) => f.file)).toEqual(['planted.ts']);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
