/**
 * The native entry (`src/native/index.ts`) must not reach `core/a11y` through
 * a VALUE import, directly or transitively. `core/a11y` carries
 * `dom-accessibility-api` and the redaction machinery; the role rule the
 * native bundle needs (its under-registration counter, via `core/interactive`)
 * lives in the import-free `core/aria-role` for exactly this reason
 * (`core/aria-role.ts`'s header). A `type`-only import is erased at build and
 * does not count.
 *
 * A static walk over the source: every `import … from` / `export … from` /
 * side-effect `import '…'` / dynamic `import('…')` with a relative specifier,
 * skipping clauses that are wholly `type`.
 *
 * Plan: 2026-12-01-ui-bridge-semantic-role-reads-go-through-explicit-aria-role
 * (review round 1).
 */

import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';

const SRC = resolve(process.cwd(), 'src');

/** The relative specifiers `file` imports as values. */
function valueImports(source: string): string[] {
  const out: string[] = [];
  const fromRe = /\b(import|export)\s+([^'";]*?)\s*from\s*['"]([^'"]+)['"]/g;
  for (let m = fromRe.exec(source); m !== null; m = fromRe.exec(source)) {
    const clause = m[2].trim();
    if (/^type\b/.test(clause)) continue;
    const braces = /^\{([\s\S]*)\}$/.exec(clause);
    if (braces) {
      const members = braces[1]
        .split(',')
        .map((s) => s.trim())
        .filter((s) => s !== '');
      if (members.length > 0 && members.every((s) => /^type\s/.test(s))) continue;
    }
    out.push(m[3]);
  }
  const bareRe = /\bimport\s*\(?\s*['"]([^'"]+)['"]/g;
  for (let m = bareRe.exec(source); m !== null; m = bareRe.exec(source)) out.push(m[1]);
  return out.filter((s) => s.startsWith('.'));
}

/** `spec` imported from `fromFile`, resolved to a source file, else null. */
function resolveSpec(fromFile: string, spec: string): string | null {
  const base = resolve(dirname(fromFile), spec);
  const candidates = [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    resolve(base, 'index.ts'),
    resolve(base, 'index.tsx'),
  ];
  for (const c of candidates) {
    if (existsSync(c) && statSync(c).isFile() && /\.tsx?$/.test(c)) return c;
  }
  return null;
}

/** Every source file reachable from `entry` by value imports (paths relative to `src/`). */
function reachable(entry: string): { files: Set<string>; unresolved: string[] } {
  const files = new Set<string>();
  const unresolved: string[] = [];
  const queue = [resolve(SRC, entry)];
  while (queue.length > 0) {
    const file = queue.pop() as string;
    const rel = relative(SRC, file);
    if (files.has(rel)) continue;
    files.add(rel);
    for (const spec of valueImports(readFileSync(file, 'utf8'))) {
      const next = resolveSpec(file, spec);
      if (next === null) unresolved.push(`${rel} -> ${spec}`);
      else queue.push(next);
    }
  }
  return { files, unresolved };
}

describe('native entry import graph', () => {
  it('does not reach core/a11y through a value import', () => {
    const { files, unresolved } = reachable('native/index.ts');

    // Non-vacuous: the walk resolved every edge and reached the shared core.
    expect(unresolved).toEqual([]);
    expect(files.has('core/aria-role.ts')).toBe(true);
    expect(files.size).toBeGreaterThan(10);

    expect(files.has('core/a11y.ts')).toBe(false);
  });

  it('the walk does see core/a11y where a value import reaches it', () => {
    // The gate bites: a module that value-imports `core/a11y` is caught.
    expect(reachable('core/query-builder.ts').files.has('core/a11y.ts')).toBe(true);
  });

  it('a wholly type-only import clause is not a value edge', () => {
    expect(valueImports("import type { A } from './a';")).toEqual([]);
    expect(valueImports("import { type A, type B } from './a';")).toEqual([]);
    expect(valueImports("import { type A, b } from './a';")).toEqual(['./a']);
    expect(valueImports("export { x } from './b';\nimport './c';")).toEqual(['./b', './c']);
  });
});
