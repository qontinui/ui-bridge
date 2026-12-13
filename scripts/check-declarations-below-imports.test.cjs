#!/usr/bin/env node
/**
 * Fixture tests for scripts/check-declarations-below-imports.cjs, the ratchet
 * that refuses a top-level statement above or between the imports of a
 * non-test `packages/<name>/src` file.
 *
 * WHY THIS FILE EXISTS
 * --------------------
 * A regression in that check need not turn it red. A rule that stops reading at
 * the first import passes every declaration written between two imports. A test-file
 * exclusion that disappears turns every vitest file that hoists `vi.mock` into
 * a failure, and a re-export read as a declaration does the same to every module
 * that groups one with its import. So each shape the check must judge is pinned here
 * against a fixture tree, both ways round, and it runs BEFORE the check in CI
 * (the same order as the repo's other ratchet self-tests).
 *
 * Every fixture is a throwaway tree under the OS temp dir, passed to the check
 * with --root, so this needs no build. Each tree carries an eslint.config.mjs
 * of its own, because the check asks ESLint which files it ignores.
 *
 * Usage:  node scripts/check-declarations-below-imports.test.cjs
 * Exit:   0 all passed / 1 one or more failed
 */

'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const CHECK = path.resolve(__dirname, 'check-declarations-below-imports.cjs');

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

/** Every .ts/.tsx file is matched by a config block, so ESLint ignores none of them. */
const LINT_EVERYTHING = "export default [{ files: ['**/*.ts', '**/*.tsx'] }];\n";

/**
 * Build a fixture tree and run the check on it. `files` maps a path under the
 * tree root to its contents; `eslint.config.mjs` is LINT_EVERYTHING unless the
 * map gives its own.
 */
function runOn(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'declarations-below-imports-'));
  try {
    const all = { 'eslint.config.mjs': LINT_EVERYTHING, ...files };
    for (const [rel, content] of Object.entries(all)) {
      const full = path.join(root, rel);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, content);
    }
    const run = spawnSync(process.execPath, [CHECK, '--root', root], { encoding: 'utf8' });
    return {
      status: run.status,
      stdout: run.stdout,
      stderr: run.stderr,
      out: run.stdout + run.stderr,
    };
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

const lines = (...l) => [...l, ''].join('\n');

const CLEAN = lines(
  "import { a } from './a';",
  "import { b } from './b';",
  '',
  '/** Every declaration below the imports. */',
  'const LIMIT = 3;',
  '',
  'export const total = a + b + LIMIT;'
);

const CONST_BETWEEN = lines(
  "import { a } from './a';",
  'const LIMIT = 3;',
  "import { b } from './b';",
  '',
  'export const total = a + b + LIMIT;'
);

// The shape vitest needs: vi.hoisted and vi.mock run before the imports, and
// are written there (packages/ui-bridge-headless/src/launcher.context-options.test.ts).
const VI_HOISTED = lines(
  "import { describe, it, expect, vi } from 'vitest';",
  '',
  'const recorded = vi.hoisted(() => ({ calls: [] as string[] }));',
  '',
  "vi.mock('playwright', () => ({ chromium: { launch: vi.fn() } }));",
  '',
  "import { launch } from './launcher';",
  '',
  "describe('launch', () => {",
  "  it('records nothing before a launch', () => {",
  '    expect(recorded.calls).toEqual([]);',
  '    expect(launch).toBeDefined();',
  '  });',
  '});'
);

test('a file with every declaration below its imports passes, and is counted', () => {
  const r = runOn({ 'packages/sdk/src/index.ts': CLEAN });
  assert.equal(r.status, 0, r.out);
  assert.match(r.stdout, /Declarations below imports ok/);
  assert.match(r.stdout, /1 file\(s\) read, 1 with an import/);
});

test('a const between two imports is refused, naming file, line and the last import', () => {
  const r = runOn({ 'packages/sdk/src/index.ts': CONST_BETWEEN });
  assert.equal(r.status, 1, r.out);
  assert.match(
    r.stderr,
    /packages\/sdk\/src\/index\.ts:2 {2}const LIMIT = 3; {2}\(the last import is at :3\)/
  );
  assert.match(
    r.stderr,
    /FAILED: 1 top-level statement\(s\) sit above or between the imports of 1 file\(s\)/
  );
});

test('a declare const above the first import is refused', () => {
  const r = runOn({
    'packages/sdk/src/version.ts': lines(
      "/** Injected by tsup's define. */",
      'declare const __SDK_VERSION__: string;',
      '',
      "import { a } from './a';",
      '',
      'export const version = `${__SDK_VERSION__}-${a}`;'
    ),
  });
  assert.equal(r.status, 1, r.out);
  assert.match(
    r.stderr,
    /packages\/sdk\/src\/version\.ts:2 {2}declare const __SDK_VERSION__: string; {2}\(the last import is at :4\)/
  );
});

test('vi.hoisted and vi.mock above the imports of a *.test.ts are allowed: test files are excluded', () => {
  const r = runOn({
    'packages/sdk/src/launcher.test.ts': VI_HOISTED,
    'packages/sdk/src/index.ts': CLEAN,
  });
  assert.equal(r.status, 0, r.out);
  assert.match(r.stdout, /1 file\(s\) read/);
  assert.match(r.stdout, /1 test file\(s\) excluded/);
});

test('the same vi.hoisted file under a non-test name is read, and refused (the exclusion is by name)', () => {
  const r = runOn({ 'packages/sdk/src/launcher-harness.ts': VI_HOISTED });
  assert.equal(r.status, 1, r.out);
  assert.match(r.stderr, /launcher-harness\.ts:3 {2}const recorded = vi\.hoisted/);
  assert.match(r.stderr, /launcher-harness\.ts:5 {2}vi\.mock\('playwright'/);
});

test('every test-file convention is excluded: .spec., __tests__/, tests/, *.test-d.ts', () => {
  const r = runOn({
    'packages/sdk/src/index.spec.ts': CONST_BETWEEN,
    'packages/sdk/src/__tests__/helper.ts': CONST_BETWEEN,
    'packages/sdk/src/tests/fixture.ts': CONST_BETWEEN,
    'packages/sdk/src/types.test-d.ts': CONST_BETWEEN,
    'packages/sdk/src/index.ts': CLEAN,
  });
  assert.equal(r.status, 0, r.out);
  assert.match(r.stdout, /4 test file\(s\) excluded/);
});

test('an export type {…} from between imports is allowed, and counted', () => {
  const r = runOn({
    'packages/sdk/src/index.ts': lines(
      "import { a } from './a';",
      "export type { Shape } from './shape';",
      "export * from './more';",
      "import { b } from './b';",
      '',
      'export const total = a + b;'
    ),
  });
  assert.equal(r.status, 0, r.out);
  assert.match(r.stdout, /2 export declaration\(s\) before a last import allowed/);
});

test('a local export { … } list between imports is allowed (it binds nothing either)', () => {
  const r = runOn({
    'packages/sdk/src/index.ts': lines(
      "import { a } from './a';",
      "import { b } from './b';",
      '',
      'export { a, b };',
      '',
      "import { c } from './c';",
      '',
      'export const total = a + b + c;'
    ),
  });
  assert.equal(r.status, 0, r.out);
  assert.match(r.stdout, /1 export declaration\(s\) before a last import allowed/);
});

test("a 'use client' directive above the imports is allowed", () => {
  const r = runOn({
    'packages/sdk/src/Counter.tsx': lines(
      "'use client';",
      '',
      "import { useState } from 'react';",
      '',
      'export function Counter() {',
      '  const [n] = useState(0);',
      '  return <span>{n}</span>;',
      '}'
    ),
  });
  assert.equal(r.status, 0, r.out);
});

test('a directive string after an import is not the prologue, so it is refused', () => {
  const r = runOn({
    'packages/sdk/src/index.ts': lines(
      "import { a } from './a';",
      "'use client';",
      "import { b } from './b';",
      'export const total = a + b;'
    ),
  });
  assert.equal(r.status, 1, r.out);
  assert.match(r.stderr, /index\.ts:2 {2}'use client'; {2}\(the last import is at :3\)/);
});

test('an exported declaration and an export default are declarations, not re-exports', () => {
  const r = runOn({
    'packages/sdk/src/index.ts': lines(
      "import { a } from './a';",
      'export const LIMIT = 3;',
      'export default a;',
      "import { b } from './b';",
      'export const total = a + b + LIMIT;'
    ),
  });
  assert.equal(r.status, 1, r.out);
  assert.match(r.stderr, /index\.ts:2 {2}export const LIMIT = 3;/);
  assert.match(r.stderr, /index\.ts:3 {2}export default a;/);
});

test('import x = require(…) is an import: a const above it is refused', () => {
  const r = runOn({
    'packages/sdk/src/read.ts': lines(
      "const encoding = 'utf8';",
      "import fs = require('node:fs');",
      'export const read = (p: string) => fs.readFileSync(p, encoding);'
    ),
  });
  assert.equal(r.status, 1, r.out);
  assert.match(r.stderr, /read\.ts:1 {2}const encoding = 'utf8'; {2}\(the last import is at :2\)/);
});

test('import x = A.B is an alias, not an import: between imports it is refused', () => {
  const r = runOn({
    'packages/sdk/src/alias.ts': lines(
      "import { a } from './a';",
      'import x = Foo.bar;',
      "import { b } from './b';",
      'export const t = [a, b, x];'
    ),
  });
  assert.equal(r.status, 1, r.out);
  assert.match(r.stderr, /alias\.ts:2 {2}import x = Foo\.bar; {2}\(the last import is at :3\)/);
});

test('a .tsx file is parsed as TSX: JSX between imports is refused, not unreadable', () => {
  const r = runOn({
    'packages/sdk/src/view.tsx': lines(
      "import { a } from './a';",
      'const badge = <b>{a}</b>;',
      "import { b } from './b';",
      'export const view = [badge, b];'
    ),
  });
  assert.equal(r.status, 1, r.out);
  assert.match(r.stderr, /view\.tsx:2 {2}const badge = <b>\{a\}<\/b>;/);
  assert.doesNotMatch(r.stderr, /does not parse/);
});

test('a .ts file is parsed as TS: a generic arrow and a type assertion read cleanly', () => {
  const r = runOn({
    'packages/sdk/src/id.ts': lines(
      "import { a } from './a';",
      '',
      'export const id = <T>(x: T): T => x;',
      'export const s = <string>(a as unknown);'
    ),
  });
  assert.equal(r.status, 0, r.out);
});

test('a file with no import has nothing to check, and passes', () => {
  const r = runOn({ 'packages/sdk/src/constants.ts': 'export const LIMIT = 3;\n' });
  assert.equal(r.status, 0, r.out);
  assert.match(r.stdout, /1 file\(s\) read, 0 with an import/);
});

test('an import inside a declare module block is not a statement of the file', () => {
  const r = runOn({
    'packages/sdk/src/ambient.d.ts': lines(
      "declare module 'peer' {",
      "  import type { Shape } from './shape';",
      '  export function make(): Shape;',
      '}'
    ),
  });
  assert.equal(r.status, 0, r.out);
  assert.match(r.stdout, /1 file\(s\) read, 0 with an import/);
});

test('a file the ESLint config ignores is excluded and counted; the same text elsewhere is read', () => {
  const config =
    "export default [{ ignores: ['packages/sdk/src/generated/**'] }, { files: ['**/*.ts'] }];\n";
  const ignored = runOn({
    'eslint.config.mjs': config,
    'packages/sdk/src/generated/codes.ts': CONST_BETWEEN,
    'packages/sdk/src/index.ts': CLEAN,
  });
  assert.equal(ignored.status, 0, ignored.out);
  assert.match(ignored.stdout, /1 file\(s\) the ESLint config ignores excluded/);

  const read = runOn({ 'eslint.config.mjs': config, 'packages/sdk/src/codes.ts': CONST_BETWEEN });
  assert.equal(read.status, 1, read.out);
  assert.match(read.stderr, /packages\/sdk\/src\/codes\.ts:2 {2}const LIMIT = 3;/);
});

test('only packages/*/src is read: a package root, scripts/, examples/ and node_modules/ are not', () => {
  const r = runOn({
    'packages/sdk/vitest.config.ts': CONST_BETWEEN,
    'packages/sdk/scripts/gen.ts': CONST_BETWEEN,
    'packages/sdk/src/node_modules/dep/index.ts': CONST_BETWEEN,
    'examples/app/src/main.ts': CONST_BETWEEN,
    'packages/sdk/src/index.ts': CLEAN,
  });
  assert.equal(r.status, 0, r.out);
  assert.match(r.stdout, /1 file\(s\) read/);
  // The walk itself skips node_modules/: ESLint's own default ignore must not be what excludes it.
  assert.match(r.stdout, /0 file\(s\) the ESLint config ignores excluded/);
});

test('an empty tree is UNKNOWN (exit 2), never a pass', () => {
  const r = runOn({});
  assert.equal(r.status, 2, r.out);
  assert.match(r.stderr, /UNKNOWN — not everything was checked/);
  assert.match(r.stderr, /no source file to read/);
  assert.equal(r.stdout, '');
});

test('a tree whose every file is excluded is UNKNOWN too', () => {
  const r = runOn({ 'packages/sdk/src/index.test.ts': VI_HOISTED });
  assert.equal(r.status, 2, r.out);
  assert.match(r.stderr, /no source file to read under packages\/\*\/src after the exclusions/);
});

test('a file that does not parse is UNKNOWN: its statements were never read', () => {
  const r = runOn({
    'packages/sdk/src/index.ts': CLEAN,
    'packages/sdk/src/broken.ts': "import { a } from './a';\nexport const b = (;\n",
  });
  assert.equal(r.status, 2, r.out);
  assert.match(
    r.stderr,
    /packages\/sdk\/src\/broken\.ts: does not parse \(line 2: .+\) — its statements were never read/
  );
});

test('an ESLint config that cannot load is UNKNOWN: no file was checked', () => {
  const r = runOn({
    'eslint.config.mjs': "throw new Error('fixture: this config does not load');\n",
    'packages/sdk/src/index.ts': CONST_BETWEEN,
  });
  assert.equal(r.status, 2, r.out);
  assert.match(
    r.stderr,
    /could not resolve which files the ESLint config ignores: .+ — no file was checked/
  );
});

test('a definite failure outranks UNKNOWN (exit 1), and still reports the UNKNOWN part', () => {
  const r = runOn({
    'packages/sdk/src/index.ts': CONST_BETWEEN,
    'packages/sdk/src/broken.ts': 'export const b = (;\n',
  });
  assert.equal(r.status, 1, r.out);
  assert.match(r.stderr, /also UNKNOWN: packages\/sdk\/src\/broken\.ts: does not parse/);
});

if (failed) {
  console.error(`\n${failed} of ${failed + passed} test(s) failed.`);
  process.exit(1);
}
console.log(`\ncheck-declarations-below-imports.test.cjs OK (${passed} passed)`);
