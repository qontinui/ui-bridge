/**
 * The test type-escape census — a ratchet that only shrinks.
 *
 * Every test file in this package is type-checked (`test-type-gate.coverage.test.ts`
 * pins that), but a test that type-checks THROUGH an escape pins nothing about
 * the type it escapes: when the production type drifts, the cast keeps
 * compiling and the drift is invisible. This file counts those escapes in every
 * `src/**\/*.test.ts(x)` and `src/**\/*.test-d.ts` file — and every helper
 * module under a `__tests__/` or `__fixtures__/` directory — with the TypeScript
 * compiler API rather than a regex (so prose and string literals never count,
 * and an `any` written as `Array<any>` always does). Three categories:
 *
 * - `doubleCast` — an assertion whose operand is an assertion to `unknown`, in
 *   either spelling (`x as unknown as T`, `<T><unknown>x`), with parentheses,
 *   `!` and `satisfies` between them allowed;
 * - `any` — every `any` keyword node, in any type position;
 * - `directive` — a `@ts-expect-error` / `@ts-ignore` / `@ts-nocheck`
 *   directive comment, read the way tsc reads one: a `//` comment that BEGINS
 *   with the directive, or a block comment whose LAST line does (a directive on
 *   an earlier line of a multi-line block suppresses nothing, so it does not
 *   count); `@ts-nocheck` matches in any letter case, as tsc's pragma does, and
 *   is counted conservatively in a block comment too. Prose that mentions a
 *   directive does not count, and neither does JSX text that looks like a
 *   comment. `@ts-expect-error` in a `*.test-d.ts` file is
 *   EXEMPT: such a file exists to assert what does not compile, so each one
 *   there is the type assertion by construction (and an unused one fails
 *   `npm run typecheck` with TS2578). `@ts-ignore` and `@ts-nocheck` carry no
 *   such guarantee and count there too, as do double casts and `any`.
 *
 * Each site is either UNMARKED (debt) or MARKED (a kept boundary). A site is
 * marked when a comment carrying `type-boundary: <reason>` (the reason must be
 * non-empty) sits on the site's first or last line, or anywhere in the
 * contiguous block of comment-only lines directly above the site's first line
 * — which includes the `-- <description>` of an `eslint-disable-next-line`
 * directive. A boundary is legitimate only where the test's SUBJECT is a value
 * the type forbids (a runtime-tolerance input, a deliberately forged brand, a
 * directive that is itself the type assertion). Convenience — "the fake is
 * missing members" — is never a boundary: write a typed builder instead
 * (`core/__fixtures__/`, `control/__fixtures__/`, `server/__fixtures__/`).
 *
 * The assertions:
 * - no file holds an unmarked escape — every escape is removed or is a marked
 *   boundary, so a new unmarked escape is a red test;
 * - the marked count per category EXACTLY equals `BOUNDARY_CEILING`, so a new
 *   boundary is a reviewed edit there and a removed one must be recorded;
 * - no comment in a test file carries a `type-boundary:` with an empty reason.
 *
 * Plan `2026-12-07-ui-bridge-test-escape-census-to-zero` (Phase 1 armed it
 * with a per-file budget; Phases 2-5 drove that budget to zero and deleted it).
 */

import { describe, it, expect } from 'vitest';
import ts from 'typescript';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Anchored on this file (which sits in `src/`), not on the cwd.
const PACKAGE_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const CATEGORIES = ['doubleCast', 'any', 'directive'] as const;
type Category = (typeof CATEGORIES)[number];
type Counts = Partial<Record<Category, number>>;

/**
 * Marked (kept) boundaries per category, package-wide, EXACTLY. A new boundary
 * is a reviewed edit here; removing one lowers its count here.
 */
const BOUNDARY_CEILING: Record<Category, number> = {
  doubleCast: 41,
  any: 0,
  directive: 5,
};

interface FileCensus {
  unmarked: Counts;
  marked: Counts;
  /** 1-based lines of comments whose `type-boundary:` carries no reason. */
  emptyMarkers: number[];
}

// The suppression patterns are tsc's own (`commentDirectiveRegExSingleLine` /
// `commentDirectiveRegExMultiLine` in the scanner): no trailing word boundary,
// because tsc honours `// @ts-ignorefoo` too.
const LINE_DIRECTIVE = /^\/\/\/?\s*@ts-(?:expect-error|ignore)/;
const BLOCK_LAST_LINE_DIRECTIVE = /^(?:\/|\*)*\s*@ts-(?:expect-error|ignore)/;
/**
 * `@ts-nocheck` is a pragma: tsc reads its name up to whitespace or a colon
 * (`[^\s:]+`) and compares it case-insensitively, so the name must end there.
 * tsc honours it only in a `//` comment; the block form is counted too, conservatively.
 */
const NOCHECK = /^(?:\/\/\/?|\/\*+)[ \t]*@ts-nocheck(?=[\s:]|\*\/|$)/i;
/** The one directive a type test needs: TS2578 makes an unused one a compile error. */
const EXPECT_ERROR = /@ts-expect-error/;

/**
 * The suppression directive a comment carries, if any. A `//` comment counts
 * when it begins with one; a block comment counts only when its LAST line does
 * (after trimming leading whitespace), which is the only line tsc reads.
 */
function directiveOf(commentText: string): string | undefined {
  const nocheck = NOCHECK.exec(commentText);
  if (nocheck) return nocheck[0];
  if (!commentText.startsWith('/*')) return LINE_DIRECTIVE.exec(commentText)?.[0];
  const lines = commentText.split(/\r\n|\n|\r|\u2028|\u2029/);
  return BLOCK_LAST_LINE_DIRECTIVE.exec(lines[lines.length - 1].trimStart())?.[0];
}
const MARKER = /type-boundary:(.*)/g;

/** Whether a comment's text carries a marker, and whether any marker in it is empty. */
function readMarkers(commentText: string): { valid: boolean; empty: boolean } {
  let valid = false;
  let empty = false;
  for (const match of commentText.matchAll(MARKER)) {
    const reason = (match[1] ?? '').replace(/\*+\/\s*$/, '').trim();
    if (reason.length > 0) valid = true;
    else empty = true;
  }
  return { valid, empty };
}

function bump(counts: Counts, category: Category): void {
  counts[category] = (counts[category] ?? 0) + 1;
}

/** Censuses one file's source text. `isTypeTest` exempts `@ts-expect-error` directives only. */
function censusOf(fileName: string, text: string, isTypeTest: boolean): FileCensus {
  const kind = fileName.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const source = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, kind);
  const lineOf = (pos: number) => source.getLineAndCharacterOfPosition(pos).line;

  // Every comment in the file, found as the leading/trailing trivia of every
  // token (so comment-like text inside strings and templates is never mistaken
  // for one). JSX text is not trivia, but the trivia scanner reads it as if it
  // were, so any range starting inside a JsxText node is dropped below.
  const comments = new Map<number, { pos: number; end: number; text: string }>();
  const jsxText: { pos: number; end: number }[] = [];
  const collect = (ranges: ts.CommentRange[] | undefined) => {
    for (const r of ranges ?? []) {
      if (!comments.has(r.pos)) {
        comments.set(r.pos, { pos: r.pos, end: r.end, text: text.slice(r.pos, r.end) });
      }
    }
  };
  const visitTokens = (node: ts.Node) => {
    if (node.kind === ts.SyntaxKind.JsxText) {
      jsxText.push({ pos: node.getFullStart(), end: node.getEnd() });
      return;
    }
    const children = node.getChildren(source);
    if (children.length === 0) {
      collect(ts.getLeadingCommentRanges(text, node.getFullStart()));
      collect(ts.getTrailingCommentRanges(text, node.getEnd()));
      return;
    }
    for (const child of children) visitTokens(child);
  };
  visitTokens(source);
  collect(ts.getLeadingCommentRanges(text, source.endOfFileToken.getFullStart()));
  for (const [pos] of comments) {
    if (jsxText.some((j) => pos >= j.pos && pos < j.end)) comments.delete(pos);
  }

  // Per line: the comments touching it, and whether it holds nothing but comment.
  const lineStarts = source.getLineStarts();
  const commentsOnLine: { text: string }[][] = lineStarts.map(() => []);
  const covered = new Uint8Array(text.length);
  for (const c of comments.values()) {
    covered.fill(1, c.pos, c.end);
    for (let line = lineOf(c.pos); line <= lineOf(Math.max(c.pos, c.end - 1)); line++) {
      commentsOnLine[line].push(c);
    }
  }
  const commentOnly = lineStarts.map((start, line) => {
    const end = line + 1 < lineStarts.length ? lineStarts[line + 1] : text.length;
    let sawComment = false;
    for (let i = start; i < end; i++) {
      if (covered[i]) sawComment = true;
      else if (!/\s/.test(text[i])) return false;
    }
    return sawComment;
  });
  const lineMarked = (line: number) => commentsOnLine[line].some((c) => readMarkers(c.text).valid);

  const isMarked = (firstLine: number, lastLine: number): boolean => {
    if (lineMarked(firstLine) || lineMarked(lastLine)) return true;
    for (let line = firstLine - 1; line >= 0 && commentOnly[line]; line--) {
      if (lineMarked(line)) return true;
    }
    return false;
  };

  const census: FileCensus = { unmarked: {}, marked: {}, emptyMarkers: [] };
  const record = (category: Category, firstLine: number, lastLine: number) =>
    bump(isMarked(firstLine, lastLine) ? census.marked : census.unmarked, category);

  // Wrappers that leave the value's static type as written: parentheses, `!`
  // and `satisfies` between the two assertions do not stop it being a double cast.
  const unwrap = (e: ts.Expression): ts.Expression =>
    ts.isParenthesizedExpression(e) || ts.isNonNullExpression(e) || ts.isSatisfiesExpression(e)
      ? unwrap(e.expression)
      : e;
  // Both assertion spellings: `x as T` and `<T>x`.
  const isAssertion = (e: ts.Node): e is ts.AsExpression | ts.TypeAssertion =>
    ts.isAsExpression(e) || ts.isTypeAssertionExpression(e);

  const visit = (node: ts.Node) => {
    if (isAssertion(node)) {
      const inner = unwrap(node.expression);
      if (isAssertion(inner) && inner.type.kind === ts.SyntaxKind.UnknownKeyword) {
        record('doubleCast', lineOf(node.getStart(source)), lineOf(node.getEnd()));
      }
    } else if (node.kind === ts.SyntaxKind.AnyKeyword) {
      const line = lineOf(node.getStart(source));
      record('any', line, line);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);

  for (const c of comments.values()) {
    const markers = readMarkers(c.text);
    if (markers.empty) census.emptyMarkers.push(lineOf(c.pos) + 1);
    const directive = directiveOf(c.text);
    if (directive && !(isTypeTest && EXPECT_ERROR.test(directive))) {
      const line = lineOf(c.pos);
      record('directive', line, line);
    }
  }
  census.emptyMarkers.sort((a, b) => a - b);
  return census;
}

/**
 * Every test-only TypeScript file under `dir`, package-relative with `/`: each
 * `*.test.ts(x)` / `*.test-d.ts`, every `.ts(x)` helper module inside a
 * `__tests__/` or `__fixtures__/` directory, the vitest setup file
 * (`test-setup.ts`) and any `*-test-fixture.ts(x)` beside the code (shared
 * builders and seams are test code too, and an escape moved into one is still
 * an escape).
 */
function testFiles(dir: string, inTestDir = false): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules') continue;
      out.push(
        ...testFiles(full, inTestDir || entry.name === '__tests__' || entry.name === '__fixtures__')
      );
    } else if (
      /\.test\.tsx?$|\.test-d\.ts$|^test-setup\.tsx?$|-test-fixture\.tsx?$/.test(entry.name) ||
      (inTestDir && /\.tsx?$/.test(entry.name) && !entry.name.endsWith('.d.ts'))
    ) {
      out.push(relative(PACKAGE_DIR, full).replace(/\\/g, '/'));
    }
  }
  return out;
}

const sum = (counts: Counts) => CATEGORIES.reduce((n, c) => n + (counts[c] ?? 0), 0);

describe('the census walker counts what it names', () => {
  it('counts a double cast, an any and a directive, and none of their prose', () => {
    const text = [
      "// prose: 'as unknown as' and @ts-ignore and any are words here",
      "const s = 'x as unknown as T; any';",
      'const a = (1 as unknown) as string;',
      'const b: Array<any> = [];',
      '// @ts-expect-error a real directive',
      'const c: number = "no";',
      '/* @ts-ignore */',
      '/* @ts-ignore on the first line of a multi-line block suppresses nothing',
      ' */',
      'const n = 0;',
      '/*',
      ' * @ts-expect-error on a middle line suppresses nothing either',
      ' */',
      'const m = 0;',
      '// @ts-ignorefoo tsc honours this spelling too',
      '/*',
      ' * explanation first',
      ' * @ts-expect-error tsc honours a directive on the last line */',
      'const d: number = "no";',
    ].join('\n');
    expect(censusOf('probe.test.ts', text, false)).toEqual({
      unmarked: { doubleCast: 1, any: 1, directive: 4 },
      marked: {},
      emptyMarkers: [],
    });
  });

  it('counts the other assertion spellings and wrappers as double casts', () => {
    const text = [
      'const a = <string>(<unknown>1);',
      'const b = <string>(1 as unknown);',
      'const c = (1 as unknown)! as string;',
      'const d = (1 as unknown satisfies unknown) as string;',
      'const e = 1 as unknown;',
    ].join('\n');
    expect(censusOf('probe.test.ts', text, false)).toEqual({
      unmarked: { doubleCast: 4 },
      marked: {},
      emptyMarkers: [],
    });
  });

  it('does not read JSX text as a comment, but still reads comments inside JSX', () => {
    const text = [
      'const a = <div>// @ts-ignore is text here</div>;',
      'const b = <p>/* type-boundary: text, not a marker */ {1 as unknown as string}</p>;',
      'const c = <div>{/* @ts-ignore a real comment in an expression container */}</div>;',
      'const d = <div /* @ts-ignore a real comment between attributes */ id="x" />;',
    ].join('\n');
    expect(censusOf('probe.test.tsx', text, false)).toEqual({
      unmarked: { doubleCast: 1, directive: 2 },
      marked: {},
      emptyMarkers: [],
    });
  });

  it('exempts only @ts-expect-error in a *.test-d.ts file; casts, any and other directives count', () => {
    const text = [
      '// @ts-nocheck',
      '// @ts-expect-error assertion',
      'const a = 1 as unknown as any;',
      '// @ts-ignore',
      'const b: number = "no";',
    ].join('\n');
    expect(censusOf('probe.test-d.ts', text, true)).toEqual({
      unmarked: { doubleCast: 1, any: 1, directive: 2 },
      marked: {},
      emptyMarkers: [],
    });
  });

  it('counts @ts-nocheck whole and in any letter case, in either comment form', () => {
    const text = [
      '// @TS-NOCHECK',
      '/* @ts-nocheck */',
      '// @ts-nocheckfoo is another pragma name',
      '// @ts-nocheck-x is another pragma name',
      '// @ts-nocheck. is another pragma name too (tsc reads the name up to whitespace or a colon)',
      '// @TS-IGNORE suppresses nothing: tsc reads suppressions case-sensitively',
    ].join('\n');
    expect(censusOf('probe.test.ts', text, false)).toEqual({
      unmarked: { directive: 2 },
      marked: {},
      emptyMarkers: [],
    });
  });

  it('honours a same-line marker, a marker in the comment block above, and an eslint description', () => {
    const text = [
      'const a = 1 as unknown as string; // type-boundary: the subject is a wrong-typed input',
      '// first line of the block',
      '// type-boundary: a forged brand is the subject',
      '// last line of the block',
      'const b = 2 as unknown as string;',
      '// eslint-disable-next-line @typescript-eslint/no-explicit-any -- type-boundary: untyped bundle',
      'const c: any = 3;',
      '// type-boundary: a blank line breaks the block',
      '',
      'const d = 4 as unknown as string;',
    ].join('\n');
    expect(censusOf('probe.test.ts', text, false)).toEqual({
      unmarked: { doubleCast: 1 },
      marked: { doubleCast: 2, any: 1 },
      emptyMarkers: [],
    });
  });

  it('treats an empty reason as no marker and reports it', () => {
    const text = ['// type-boundary:', 'const a = 1 as unknown as string;'].join('\n');
    expect(censusOf('probe.test.ts', text, false)).toEqual({
      unmarked: { doubleCast: 1 },
      marked: {},
      emptyMarkers: [1],
    });
  });
});

describe('the test type-escape census', () => {
  const files = testFiles(join(PACKAGE_DIR, 'src')).sort();
  const census = new Map(
    files.map((file) => [
      file,
      censusOf(file, readFileSync(join(PACKAGE_DIR, file), 'utf8'), file.endsWith('.test-d.ts')),
    ])
  );

  // A floor just under the population at the time of writing (671), so a walk
  // regression that drops a directory of escape-free files is caught too; and
  // one file from each arm of the walk beyond `*.test.*`, so dropping an arm
  // is caught even when the floor still holds.
  it('walks the whole population', () => {
    expect(files.length).toBeGreaterThan(660);
    for (const helper of [
      'src/server/__fixtures__/server-handlers.ts',
      'src/react/__tests__/scan-wait.ts',
      'src/test-setup.ts',
      'src/control/scroll-test-fixture.ts',
    ]) {
      expect(files).toContain(helper);
    }
  });

  it('no file holds an unmarked escape', () => {
    const unmarked: Record<string, Counts> = {};
    for (const [file, c] of census) {
      if (sum(c.unmarked) > 0) unmarked[file] = c.unmarked;
    }
    // A failure names each file and category. Remove the escape — or, when the
    // test's subject is a value the type forbids, mark it with
    // "type-boundary: <reason>" and raise BOUNDARY_CEILING in the same edit.
    expect(unmarked).toEqual({});
  });

  it('marked boundaries per category equal BOUNDARY_CEILING', () => {
    const marked: Record<Category, number> = { doubleCast: 0, any: 0, directive: 0 };
    for (const c of census.values()) {
      for (const category of CATEGORIES) marked[category] += c.marked[category] ?? 0;
    }
    const drift = CATEGORIES.filter((c) => marked[c] !== BOUNDARY_CEILING[c]).map((c) =>
      marked[c] > BOUNDARY_CEILING[c]
        ? `${c}: ${marked[c]} marked, ceiling ${BOUNDARY_CEILING[c]} — a new boundary needs a reviewed raise here`
        : `${c}: ${marked[c]} marked, ceiling ${BOUNDARY_CEILING[c]} — lower BOUNDARY_CEILING to record the removal`
    );
    expect(drift).toEqual([]);
  });

  it('no type-boundary marker has an empty reason', () => {
    const empty = [...census].flatMap(([file, c]) =>
      c.emptyMarkers.map((line) => `${file}:${line}: "type-boundary:" with no reason`)
    );
    expect(empty).toEqual([]);
  });
});
