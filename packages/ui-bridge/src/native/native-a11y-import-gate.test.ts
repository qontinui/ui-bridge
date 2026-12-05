/**
 * The native entry (`src/native/index.ts`) must not reach `core/a11y` through
 * a VALUE import, directly or transitively. `core/a11y` carries
 * `dom-accessibility-api` and the redaction machinery; the role rule the
 * native bundle needs (its under-registration counter, via `core/interactive`)
 * lives in the import-free `core/aria-role` for exactly this reason
 * (`core/aria-role.ts`'s header). A `type`-only import is erased at build and
 * does not count.
 *
 * A static walk over the source, parsed with the `typescript` compiler (not a
 * regex: a comment holding `;` or a quote made the regex walk drop real
 * edges): every `import … from` / `export … from` / side-effect `import '…'` /
 * dynamic `import('…')` with a relative specifier, skipping declarations and
 * clauses that are wholly `type`.
 *
 * Plan: 2026-12-01-ui-bridge-semantic-role-reads-go-through-explicit-aria-role
 * (review rounds 1 and 2).
 */

import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, relative, resolve, sep } from 'node:path';
import ts from 'typescript';

const SRC = resolve(process.cwd(), 'src');

/** Whether an import clause is erased at build: `import type …`, or only `type` members. */
function importClauseIsTypeOnly(clause: ts.ImportClause | undefined): boolean {
  if (clause === undefined) return false; // `import './x'` — a side-effect edge
  if (clause.isTypeOnly) return true;
  if (clause.name !== undefined) return false; // a default import is a value
  const bindings = clause.namedBindings;
  if (bindings === undefined || ts.isNamespaceImport(bindings)) return false;
  return bindings.elements.length > 0 && bindings.elements.every((e) => e.isTypeOnly);
}

/** Whether an export-from is erased at build: `export type …`, or only `type` members. */
function exportIsTypeOnly(decl: ts.ExportDeclaration): boolean {
  if (decl.isTypeOnly) return true;
  const clause = decl.exportClause;
  if (clause === undefined || !ts.isNamedExports(clause)) return false; // `export * from`
  return clause.elements.length > 0 && clause.elements.every((e) => e.isTypeOnly);
}

/** The relative specifiers `source` imports as values. */
function valueImports(source: string, fileName = 'module.ts'): string[] {
  const sf = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true);
  const out: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      if (!importClauseIsTypeOnly(node.importClause)) out.push(node.moduleSpecifier.text);
    } else if (
      ts.isExportDeclaration(node) &&
      node.moduleSpecifier !== undefined &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      if (!exportIsTypeOnly(node)) out.push(node.moduleSpecifier.text);
    } else if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments.length > 0 &&
      ts.isStringLiteralLike(node.arguments[0])
    ) {
      out.push(node.arguments[0].text);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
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

/** Every source file reachable from `entry` by value imports (POSIX paths relative to `src/`). */
function reachable(entry: string): { files: Set<string>; unresolved: string[] } {
  const files = new Set<string>();
  const unresolved: string[] = [];
  const queue = [resolve(SRC, entry)];
  while (queue.length > 0) {
    const file = queue.pop() as string;
    // `src/`-relative with `/` separators on every platform: the assertions below
    // name files the POSIX way, and `relative` answers with `\` on Windows.
    const rel = relative(SRC, file).split(sep).join('/');
    if (files.has(rel)) continue;
    files.add(rel);
    for (const spec of valueImports(readFileSync(file, 'utf8'), file)) {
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
    // The edge the regex walk dropped (a comment holding `;` / a quote ahead of it).
    expect(files.has('core/action-effect.ts')).toBe(true);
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
    expect(valueImports("export type { X } from './d';\nexport * from './e';")).toEqual(['./e']);
    expect(valueImports("import * as ns from './f';\nconst g = import('./g');")).toEqual([
      './f',
      './g',
    ]);
  });

  it('a comment holding a quote or semicolon hides no edge', () => {
    const source = [
      "// don't; really",
      "import {\n  a, // it's here; ok\n  b,\n} from './a';",
      "/* 'x'; */ export { c } from './c';",
    ].join('\n');
    expect(valueImports(source)).toEqual(['./a', './c']);
  });
});
