#!/usr/bin/env node
/**
 * Self-test of the density vendoring gate (scripts/sync-density.mjs).
 *
 * The gate is an oracle: when its check passes, CI believes the headless copy
 * IS the canonical core. A check that cannot fail would pass exactly the drift
 * it exists to catch, so each way it must fail is pinned here, on temporary
 * fixture trees, before the gate itself runs in CI:
 *
 *   - a copy that differs by one byte          -> drifted
 *   - a copy that is not there                 -> missing
 *   - a copy whose source no longer exists     -> stale
 *   - each forbidden import form               -> refused (bare specifier, a
 *     relative path outside the set, `node:fs`, a dynamic `import()`, a
 *     `require()`, and any import at all in the envelope)
 *
 * and the shapes that must NOT be refused (a sibling `./x` with no extension,
 * the envelope import, `import type`, a multi-line import, `export … from`,
 * `require(` / `import(` inside a comment, a string or a regex, and a property
 * that is merely named `require` or `module`).
 *
 * Usage:  node scripts/sync-density.test.mjs
 * Exit:   0 all passed / 1 one or more failed
 *
 * Plan: 2026-11-23-ui-bridge-measures-information-density-as-reach-per-role-and-plans-the-change, Phase 2.
 */

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  DENSITY_SOURCE_DIR,
  DENSITY_TARGET_DIR,
  OBSERVATION_SOURCE,
  OBSERVATION_TARGET_DIR,
  checkDensityCopies,
  expectedDensityCopies,
  forbiddenImports,
  main,
  moduleEdges,
  syncDensityCopies,
} from './sync-density.mjs';

let failed = 0;
let passed = 0;
function test(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`  ok   ${name}`);
  } catch (e) {
    failed += 1;
    console.error(`  FAIL ${name}\n       ${e.message.split('\n').slice(0, 8).join('\n       ')}`);
  }
}

const made = [];
function put(root, rel, text) {
  const abs = join(root, rel);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, text);
}

/** A fixture tree with a two-file core and an envelope, already synced. */
function fixture({ extraSource } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'sync-density-'));
  made.push(root);
  put(root, `${DENSITY_SOURCE_DIR}/a.ts`, "import { b } from './b';\nexport const a = b + 1;\n");
  put(
    root,
    `${DENSITY_SOURCE_DIR}/b.ts`,
    "import { Observation } from '../observation/observation';\nexport const b = typeof Observation === 'object' ? 1 : 0;\n"
  );
  put(root, `${DENSITY_SOURCE_DIR}/__tests__/a.test.ts`, "import { a } from '../a';\n");
  put(root, OBSERVATION_SOURCE, 'export const Observation = {};\n');
  if (extraSource) put(root, `${DENSITY_SOURCE_DIR}/${extraSource.name}`, extraSource.text);
  return root;
}

const silent = { log() {}, error() {} };
const clean = () => ({ drifted: [], missing: [], stale: [] });

const refusalsOf = (text, { envelope = false } = {}) =>
  forbiddenImports('x.ts', text, ['a', 'b', 'schema'], envelope);

console.log('sync-density: the check fails on drift');

test('a synced fixture checks clean (the control every failure below departs from)', () => {
  const root = fixture();
  syncDensityCopies(root);
  assert.deepEqual(checkDensityCopies(root), clean());
  assert.equal(main(['--check'], root, silent), 0);
});

test('a copy that differs by one byte is drifted, and --check exits 1', () => {
  const root = fixture();
  syncDensityCopies(root);
  const target = join(root, `${DENSITY_TARGET_DIR}/a.ts`);
  writeFileSync(target, readFileSync(target, 'utf8').replace('b + 1', 'b + 2'));
  assert.deepEqual(checkDensityCopies(root), {
    drifted: [`${DENSITY_TARGET_DIR}/a.ts`],
    missing: [],
    stale: [],
  });
  assert.equal(main(['--check'], root, silent), 1);
});

test('an edited canonical source drifts its copy too', () => {
  const root = fixture();
  syncDensityCopies(root);
  put(root, OBSERVATION_SOURCE, 'export const Observation = { v: 2 };\n');
  assert.deepEqual(checkDensityCopies(root).drifted, [`${OBSERVATION_TARGET_DIR}/observation.ts`]);
  assert.equal(main(['--check'], root, silent), 1);
});

test('a copy that is not there is missing, and --check exits 1', () => {
  const root = fixture();
  syncDensityCopies(root);
  rmSync(join(root, `${DENSITY_TARGET_DIR}/b.ts`));
  assert.deepEqual(checkDensityCopies(root), {
    drifted: [],
    missing: [`${DENSITY_TARGET_DIR}/b.ts`],
    stale: [],
  });
  assert.equal(main(['--check'], root, silent), 1);
});

test('a never-synced tree reports every copy missing', () => {
  const root = fixture();
  assert.deepEqual(checkDensityCopies(root).missing, [
    `${DENSITY_TARGET_DIR}/a.ts`,
    `${DENSITY_TARGET_DIR}/b.ts`,
    `${OBSERVATION_TARGET_DIR}/observation.ts`,
  ]);
});

test('a copy whose source no longer exists is stale, and --check exits 1', () => {
  const root = fixture({ extraSource: { name: 'c.ts', text: 'export const c = 3;\n' } });
  syncDensityCopies(root);
  rmSync(join(root, `${DENSITY_SOURCE_DIR}/c.ts`));
  assert.deepEqual(checkDensityCopies(root), {
    drifted: [],
    missing: [],
    stale: [`${DENSITY_TARGET_DIR}/c.ts`],
  });
  assert.equal(main(['--check'], root, silent), 1);
});

test('any extra file under a target directory is stale, and sync deletes a generated one', () => {
  const root = fixture();
  syncDensityCopies(root);
  const generated = '// @generated by scripts/sync-density.mjs from gone.ts — do not edit.\n';
  put(root, `${OBSERVATION_TARGET_DIR}/extra.ts`, generated);
  put(root, `${DENSITY_TARGET_DIR}/__tests__/x.test.ts`, generated);
  assert.deepEqual(checkDensityCopies(root).stale, [
    `${DENSITY_TARGET_DIR}/__tests__/x.test.ts`,
    `${OBSERVATION_TARGET_DIR}/extra.ts`,
  ]);
  syncDensityCopies(root);
  assert.deepEqual(checkDensityCopies(root), clean());
});

test('a hand-written file under a target directory is stale, and sync refuses to delete it', () => {
  const root = fixture();
  syncDensityCopies(root);
  put(root, `${DENSITY_TARGET_DIR}/mine.ts`, 'export const mine = 1;\n');
  assert.deepEqual(checkDensityCopies(root).stale, [`${DENSITY_TARGET_DIR}/mine.ts`]);
  assert.throws(
    () => syncDensityCopies(root),
    /did not write:\n {2}packages\/ui-bridge-headless\/src\/density\/mine\.ts/
  );
  assert.equal(main([], root, silent), 1);
  assert.equal(
    readFileSync(join(root, `${DENSITY_TARGET_DIR}/mine.ts`), 'utf8'),
    'export const mine = 1;\n'
  );
});

test('tests under __tests__/ are not sources and are not copied', () => {
  const root = fixture();
  assert.deepEqual([...expectedDensityCopies(root).keys()].sort(), [
    `${DENSITY_TARGET_DIR}/a.ts`,
    `${DENSITY_TARGET_DIR}/b.ts`,
    `${OBSERVATION_TARGET_DIR}/observation.ts`,
  ]);
});

test('a *.test.ts beside the sources is not a source and is not copied', () => {
  const root = fixture({ extraSource: { name: 'c.test.ts', text: "import { a } from './a';\n" } });
  assert.deepEqual([...expectedDensityCopies(root).keys()].sort(), [
    `${DENSITY_TARGET_DIR}/a.ts`,
    `${DENSITY_TARGET_DIR}/b.ts`,
    `${OBSERVATION_TARGET_DIR}/observation.ts`,
  ]);
});

test('a source file that is not .ts is refused, never skipped', () => {
  const root = fixture({ extraSource: { name: 'c.tsx', text: 'export const c = 1;\n' } });
  assert.throws(() => expectedDensityCopies(root), /may hold only \.ts sources .*found: c\.tsx/);
  assert.equal(main(['--check'], root, silent), 1);
});

test('a subdirectory of the source dir other than __tests__/ is refused, never skipped', () => {
  const root = fixture({ extraSource: { name: 'nested/d.ts', text: 'export const d = 1;\n' } });
  assert.throws(() => expectedDensityCopies(root), /found: nested\//);
});

test('OS and editor junk in a source or target dir is neither a source nor stale', () => {
  const root = fixture();
  syncDensityCopies(root);
  put(root, `${DENSITY_SOURCE_DIR}/.DS_Store`, 'x');
  put(root, `${DENSITY_SOURCE_DIR}/.a.ts.swp`, 'x');
  put(root, `${DENSITY_TARGET_DIR}/a.ts~`, 'x');
  put(root, `${OBSERVATION_TARGET_DIR}/.DS_Store`, 'x');
  assert.deepEqual(checkDensityCopies(root), clean());
  assert.equal(main(['--check'], root, silent), 0);
});

test('a dot-prefixed .ts source is a source, not junk', () => {
  const root = fixture({ extraSource: { name: '.hidden.ts', text: 'export const h = 1;\n' } });
  assert.ok(expectedDensityCopies(root).has(`${DENSITY_TARGET_DIR}/.hidden.ts`));
});

test('an unknown argument exits 2 and writes nothing (a typo never runs the writing sync)', () => {
  const root = fixture();
  assert.equal(main(['--chek'], root, silent), 2);
  assert.equal(checkDensityCopies(root).missing.length, 3);
});

test('each copy is the @generated header followed by the source, byte for byte', () => {
  const root = fixture();
  const text = expectedDensityCopies(root).get(`${DENSITY_TARGET_DIR}/a.ts`);
  assert.equal(
    text,
    `// @generated by scripts/sync-density.mjs from ${DENSITY_SOURCE_DIR}/a.ts — do not edit.\n` +
      '// Edit the canonical file, then run `npm run density:sync`; CI runs\n' +
      '// `npm run density:check` and fails on any drift.\n\n' +
      "import { b } from './b';\nexport const a = b + 1;\n"
  );
});

console.log('sync-density: a source importing outside the allowed set is refused');

const FORBIDDEN = [
  ['a bare specifier', "import { x } from 'lodash';\n", "'lodash' is a bare specifier"],
  [
    'a bare specifier naming the SDK',
    "import { y } from '@qontinui/ui-bridge';\n",
    "'@qontinui/ui-bridge' is a bare specifier",
  ],
  [
    'a relative path outside the set',
    "import { z } from '../core/registry';\n",
    "'../core/registry' is outside the allowed set",
  ],
  [
    'a sibling that is not a source',
    "import { q } from './nope';\n",
    "'./nope' is outside the allowed set",
  ],
  ['a node builtin', "import { readFileSync } from 'node:fs';\n", "'node:fs' is a Node builtin"],
  [
    'a dynamic import()',
    "export const m = () => import('./a');\n",
    'a dynamic import() is not allowed',
  ],
  ['a require()', "const fs = require('fs');\n", 'require() is not allowed'],
  [
    'a re-export from a bare specifier',
    "export { thing } from 'some-pkg';\n",
    "'some-pkg' is a bare specifier",
  ],
  ['a side-effect import', "import './polyfill';\n", "'./polyfill' is outside the allowed set"],
  [
    'a multi-line import from a builtin',
    "import {\n  readFileSync,\n  writeFileSync,\n} from 'node:fs';\n",
    "x.ts:4: 'node:fs' is a Node builtin",
  ],
  [
    'a require() inside a template substitution',
    "export const s = `${require('fs').x}`;\n",
    'require() is not allowed',
  ],
  [
    'a dynamic import() inside a template substitution',
    "export const s = async () => `${await import('node:fs')}`;\n",
    'a dynamic import() is not allowed',
  ],
  [
    'a require() after a template nested in a substitution',
    "export const s = `a${`b${1}`}c`;\nconst fs = require('fs');\n",
    'x.ts:2: require() is not allowed',
  ],
  [
    'a require() after a postfix increment divided',
    "let i = 0;\nexport const r = i++ / 2; const fs = require('fs'); const z = 1 / 3;\n",
    'x.ts:2: require() is not allowed',
  ],
  [
    'a require() after a postfix decrement on an index divided',
    "const a = [4];\nexport const r = a[0]-- / 2; const fs = require('fs'); const z = 1 / 3;\n",
    'x.ts:2: require() is not allowed',
  ],
  [
    'a require() after a regex holding a backtick, following a condition',
    "if (a) /`/.test(s);\nconst fs = require('fs');\nconst t = `q`;\n",
    'x.ts:2: require() is not allowed',
  ],
  [
    'an import after a closing brace on the same line',
    "{} import { x } from 'lodash';\n",
    "'lodash' is a bare specifier",
  ],
  [
    'a dynamic import() after a property named like a keyword, divided',
    "const r = { in: 4 };\nexport const x = r.in / 2; const m = import('node:fs'); const y = 3 / 4;\n",
    'x.ts:2: a dynamic import() is not allowed',
  ],
  [
    'a require() after an object literal divided',
    "export const o = ({} as unknown as number) / 2; const fs = require('fs'); const z = 1 / 3;\n",
    'x.ts:1: require() is not allowed',
  ],
  [
    'a type-level import()',
    "export type T = import('node:fs').Stats;\n",
    "'node:fs' is a Node builtin",
  ],
  [
    'an import = require()',
    "import fs = require('node:fs');\nexport {};\n",
    "'node:fs' is a Node builtin",
  ],
  ['require.resolve()', "export const p = require.resolve('fs');\n", 'require() is not allowed'],
  ['module.require()', "export const fs = module.require('fs');\n", 'require() is not allowed'],
  [
    'globalThis.require()',
    "export const fs = globalThis.require('fs');\n",
    'require() is not allowed',
  ],
  [
    "global['module'] through an element access",
    "export const m = global['module'];\n",
    'require() is not allowed',
  ],
  [
    'the loader through a cast global object',
    "export const n = (globalThis as any).require('fs');\n",
    'require() is not allowed',
  ],
  [
    'an aliased require',
    "const r = require;\nexport const fs = r('fs');\n",
    'x.ts:1: require() is not allowed',
  ],
  [
    'a sibling with a .js extension',
    "import { a } from './a.js';\n",
    "'./a.js' is outside the allowed set",
  ],
  [
    'a triple-slash reference directive',
    '/// <reference types="node" />\nexport {};\n',
    'x.ts:1: a triple-slash reference directive is not allowed',
  ],
  [
    'an ambient declare module block naming a package',
    "declare module 'lodash' {\n  export const x: number;\n}\nexport {};\n",
    "x.ts:1: an ambient declare module 'lodash' is not allowed",
  ],
  [
    'a body-less ambient declare module shorthand',
    "export const a = 1;\ndeclare module 'node:fs';\n",
    "x.ts:2: an ambient declare module 'node:fs' is not allowed",
  ],
  [
    'an ambient declare module augmenting a sibling',
    "export const b = 1;\ndeclare module './a' {\n  interface A { z: 1 }\n}\n",
    "x.ts:2: an ambient declare module './a' is not allowed",
  ],
  [
    'a file that does not parse (an unterminated template)',
    "export const t = `open;\nconst fs = require('fs');\n",
    'the file does not parse (Unterminated template literal.)',
  ],
];

for (const [what, text, expected] of FORBIDDEN) {
  test(`refuses ${what}`, () => {
    const problems = refusalsOf(text);
    assert.equal(problems.length, 1, `expected one refusal, got ${JSON.stringify(problems)}`);
    assert.ok(problems[0].includes(expected), `${problems[0]} does not say "${expected}"`);
  });
}

test('the envelope may import nothing, not even a sibling', () => {
  assert.deepEqual(refusalsOf("import { a } from './a';\n", { envelope: true }), [
    "x.ts:1: the Observation envelope must have zero imports (found './a')",
  ]);
});

test('a forbidden import makes both sync and --check refuse, and nothing is written', () => {
  const root = fixture({
    extraSource: { name: 'bad.ts', text: "import { readFileSync } from 'node:fs';\nexport {};\n" },
  });
  assert.throws(() => syncDensityCopies(root), /'node:fs' is a Node builtin/);
  assert.throws(() => checkDensityCopies(root), /density:sync refused/);
  assert.equal(main([], root, silent), 1);
  assert.equal(main(['--check'], root, silent), 1);
  assert.throws(() => readFileSync(join(root, `${DENSITY_TARGET_DIR}/a.ts`)), /ENOENT/);
});

console.log('sync-density: allowed shapes are not refused');

const ALLOWED = [
  ['a sibling', "import { a } from './a';\n"],
  [
    'properties and members merely named require or module',
    'interface L { require(): void; module: string }\n' +
      'export const o = { require: 1, module: 2 };\n' +
      'export const f = (l: L) => l.require() + l.module;\n' +
      'export const { require: q } = o;\n',
  ],
  [
    'a regex after a negated keyword',
    'export const f = (s: string) => {\n  return !/[\'"]/.test(s);\n};\n',
  ],
  ['the envelope', "import { Observation } from '../observation/observation';\n"],
  ['import type', "import type { S } from './schema';\n"],
  ['a multi-line import', "import {\n  a,\n  type A,\n} from './a';\n"],
  ['export * from a sibling', "export * from './b';\n"],
  ['export { … } from a sibling', "export {\n  a,\n  type A,\n} from './a';\n"],
  ['require( in a line comment', "// never require('fs') here\nexport {};\n"],
  ['import( in a block comment', "/* a dynamic import('x') would be refused */\nexport {};\n"],
  ['require( in a string', "export const msg = 'do not require(x)';\n"],
  ['import( in a template', 'export const msg = `no import("x")`;\n'],
  ['from in a regex', "export const re = /from 'node:fs'|require\\(/;\n"],
  ['import.meta is not an import()', 'export const u = typeof import.meta;\n'],
  [
    'a substitution holding an object literal',
    "export const s = `${JSON.stringify({ a: 'require(x)' })}`;\n",
  ],
  [
    'a division after a non-null assertion',
    'export const r = (w: number | undefined) => w! / 2 / 3;\n',
  ],
  ['a division after a call', 'export const r = Math.max(1, 2) / 2 / 3;\n'],
  ['a regex after a prefix increment', 'let i = 0;\nexport const r = [++i, /require\\(/];\n'],
];

for (const [what, text] of ALLOWED) {
  test(`allows ${what}`, () => assert.deepEqual(refusalsOf(text), []));
}

test('moduleEdges reports the line of each edge', () => {
  assert.deepEqual(
    moduleEdges(
      "// c\nimport { a } from './a';\n\nexport * from './b';\nconst x = require('y');\n"
    ),
    [
      { kind: 'static', specifier: './a', line: 2 },
      { kind: 'static', specifier: './b', line: 4 },
      { kind: 'require', specifier: null, line: 5 },
    ]
  );
});

test('forbiddenImports refuses an ambient declare module in a core file', () => {
  assert.deepEqual(
    forbiddenImports('src/density/x.ts', "export {};\ndeclare module 'lodash';\n", ['a'], false),
    [
      "src/density/x.ts:2: an ambient declare module 'lodash' is not allowed in a vendored file (it declares or augments a module outside the copy)",
    ]
  );
});

test('forbiddenImports words an ambient declare module of a relative sibling without "outside the copy"', () => {
  assert.deepEqual(
    forbiddenImports('src/density/x.ts', "export {};\ndeclare module './a' {}\n", ['a'], false),
    [
      "src/density/x.ts:2: an ambient declare module './a' is not allowed in a vendored file (it augments a relative module by an ambient declaration rather than an import)",
    ]
  );
});

test('moduleEdges reports an ambient declare module as an edge naming the module', () => {
  assert.deepEqual(moduleEdges("export {};\n\ndeclare module 'react' {\n  const v: 1;\n}\n"), [
    { kind: 'ambient', specifier: 'react', line: 3 },
  ]);
});

test('a namespace and declare global are not module edges', () => {
  assert.deepEqual(
    moduleEdges(
      'export namespace N {\n  export const a = 1;\n}\ndeclare global {\n  interface W { q: 1 }\n}\n'
    ),
    []
  );
});

for (const root of made) rmSync(root, { recursive: true, force: true });

console.log(`\nsync-density self-test: ${passed} passed, ${failed} failed`);
if (passed === 0) {
  console.error('ERROR: no test ran');
  process.exit(1);
}
process.exit(failed === 0 ? 0 : 1);
