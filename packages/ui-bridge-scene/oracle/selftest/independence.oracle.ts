/** `truth/` imports nothing from three, React Three Fiber or the code under test. */
import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ORACLE_DIR } from '../harness/bank';
import { passed } from './control';
import { forbiddenImports } from './forbidden-imports';

function scanWith(dir: 'truth' | 'case', line: string): string[] {
  const root = mkdtempSync(join(tmpdir(), 'scene-oracle-plant-'));
  try {
    for (const d of ['truth', 'case']) {
      cpSync(resolve(ORACLE_DIR, d), join(root, d), { recursive: true });
    }
    writeFileSync(join(root, dir, 'planted.ts'), `${line}\n`);
    return forbiddenImports(root).map((f) => f.file);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

describe('independence', () => {
  it('truth/ and case/ import only what is allowed', () => {
    expect(forbiddenImports(ORACLE_DIR)).toEqual([]);
    passed('independence', '*', 'truth/ and case/ import only what is allowed');
  });

  it.each([
    "import { Vector3 } from 'three';",
    "import { useThree } from '@react-three/fiber';",
    "import { projectBounds } from '../../src/projection';",
    "import { projectBounds } from '../../dist/index.js';",
    "import { World } from '../harness/scene';",
    "const m = await import('../harness/scene');",
    'const m = await import(`three`);',
    'const name = "three"; const m = await import(name);',
    "const t = require('three');",
    "import t = require('three');",
    "type T = import('three').Vector3;",
    "export * from '@qontinui/ui-bridge-scene';",
    "import 'three/examples/jsm/loaders/GLTFLoader.js';",
    "const all = import.meta.glob('../../src/*.ts');",
    "import { readFileSync } from 'node:fs';",
    "import { x } from './../harness/scene';",
  ])('refuses a planted %s', (line) => {
    expect(scanWith('truth', line)).toContain('truth/planted.ts');
  });

  it('refuses an import carried in through case/', () => {
    expect(scanWith('case', "export * from '../harness/scene';")).toEqual(['case/planted.ts']);
  });

  it('allows a sibling and a case/ import', () => {
    expect(
      scanWith('truth', "import './math';\nimport type { Vec3 } from '../case/schema';")
    ).toEqual([]);
  });
});
