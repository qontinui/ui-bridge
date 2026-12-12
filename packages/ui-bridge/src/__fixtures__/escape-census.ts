/**
 * The type-escape census rule, shared by the two census sentinels:
 * `test-escape-census.test.ts` (test code) and
 * `production-escape-census.test.ts` (everything else under `packages/<name>/src`).
 * One classifier decides which files are test code, so the two walks are exact
 * complements and cannot drift apart.
 *
 * Escapes are counted with the TypeScript compiler API rather than a regex (so
 * prose and string literals never count, and an `any` written as `Array<any>`
 * always does). Five categories:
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
 *   such guarantee and count there too, as do double casts and `any`;
 * - `asNever` — an assertion to the `never` keyword (`x as never`, `<never>x`,
 *   `x as (never)`). `never` is assignable to every type, so it hides drift
 *   exactly as a double cast does; a double cast that ends in `never` counts
 *   once, as `doubleCast`;
 * - `partialCast` — a single assertion to a type REFERENCE (not `const`,
 *   `unknown` or `never`, and not a double cast) — or to a member of one
 *   (`X['styles']`) or a union naming one (`X | null`) — whose operand, parentheses
 *   unwrapped, is an object literal (`{ … } as DOMRect`) or an identifier whose
 *   nearest declaration in the same file — a parameter or variable — is
 *   annotated `Partial<…>`, `Pick<…>`, or an intersection holding one
 *   (`bridgeOf(parts: Pick<X, 'a'> & Partial<X>) { return parts as X; }`).
 *   An array literal holding an object literal, asserted to a list of such a
 *   type (`[{ … }] as X[]`, `as ReadonlyArray<X>`), counts the same way.
 *   Such a cast fakes a value that is missing required members (parentheses,
 *   `!` and `satisfies` around the operand are seen through). The rule is
 *   syntactic on purpose: a checker-backed "not assignable" rule would also
 *   count every legitimate DOM narrowing and need a `ts.Program` in a test.
 *
 * Each site counts ONCE. An assertion chain — an assertion plus every assertion
 * its operand reaches through parentheses, `!` and `satisfies`
 * (`(1 as never) as unknown as T`, `({ … } as Foo) as never`, `1 as any as never`)
 * — is one site, counted at its outermost assertion in its most severe
 * category: `doubleCast`, then `any` (an `any` that is a chain member's whole
 * target type), then `asNever`, then `partialCast`. An `any` nested inside a
 * target type (`x as Array<any>`) is its own `any` site.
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
 * Test-only module: it imports `typescript` (a devDependency), so it lives in
 * `__fixtures__/`, which no build entry reaches and both censuses classify as
 * test code. Its own walker tests are `escape-census.test.ts` beside it.
 */

import ts from 'typescript';
import { existsSync, readdirSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Anchored on this file (which sits in `packages/ui-bridge/src/__fixtures__/`), not on the cwd.
export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');

export const CATEGORIES = ['doubleCast', 'any', 'directive', 'asNever', 'partialCast'] as const;
export type Category = (typeof CATEGORIES)[number];
export type Counts = Partial<Record<Category, number>>;

/**
 * The roots of every workspace package: each `packages/<name>/` directory's
 * `src/`, `tests/` and root `__tests__/`, discovered from the directory listing
 * rather than a hand list, so a new package is censused by default. Everything
 * under `tests/` and `__tests__/` is test code; under `src/`, `testFiles` decides.
 */
export const TEST_ROOT_NAMES = ['src', 'tests', '__tests__'] as const;
export function discoverRoots(): string[] {
  const roots: string[] = [];
  for (const pkg of readdirSync(join(REPO_ROOT, 'packages'), { withFileTypes: true })) {
    if (!pkg.isDirectory()) continue;
    for (const name of TEST_ROOT_NAMES) {
      const root = `packages/${pkg.name}/${name}`;
      if (existsSync(join(REPO_ROOT, root))) roots.push(root);
    }
  }
  return roots.sort();
}

export interface FileCensus {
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
export function censusOf(fileName: string, text: string, isTypeTest: boolean): FileCensus {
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

  const unwrapType = (t: ts.TypeNode): ts.TypeNode =>
    ts.isParenthesizedTypeNode(t) ? unwrapType(t.type) : t;

  // `Partial<…>`, `Pick<…>`, or an intersection holding one.
  const isPartialType = (t: ts.TypeNode): boolean => {
    const u = unwrapType(t);
    if (ts.isIntersectionTypeNode(u)) return u.types.some(isPartialType);
    return (
      ts.isTypeReferenceNode(u) &&
      ts.isIdentifier(u.typeName) &&
      (u.typeName.text === 'Partial' || u.typeName.text === 'Pick')
    );
  };
  // The type annotation of the nearest declaration of `name` in scope, read
  // syntactically: a parameter of an enclosing function, or a variable declared
  // in an enclosing block / the source file.
  const declaredTypeOf = (id: ts.Identifier): ts.TypeNode | undefined => {
    const name = id.text;
    for (let n: ts.Node | undefined = id.parent; n; n = n.parent) {
      if (ts.isFunctionLike(n)) {
        const param = n.parameters.find((p) => ts.isIdentifier(p.name) && p.name.text === name);
        if (param) return param.type;
      }
      // A `catch (name)` binding shadows every outer one.
      if (
        ts.isCatchClause(n) &&
        n.variableDeclaration &&
        ts.isIdentifier(n.variableDeclaration.name) &&
        n.variableDeclaration.name.text === name
      ) {
        return n.variableDeclaration.type;
      }
      // A switch's lexical scope is its whole CaseBlock: a binding declared in
      // one clause is visible (and shadows) in every sibling clause.
      const scopeStatements: readonly ts.Statement[] | undefined =
        ts.isBlock(n) || ts.isSourceFile(n) || ts.isModuleBlock(n)
          ? n.statements
          : ts.isCaseBlock(n)
            ? n.clauses.flatMap((c) => [...c.statements])
            : undefined;
      if (scopeStatements) {
        for (const statement of scopeStatements) {
          if (!ts.isVariableStatement(statement)) continue;
          const decl = statement.declarationList.declarations.find(
            (d) => ts.isIdentifier(d.name) && d.name.text === name
          );
          if (decl) return decl.type;
        }
      }
    }
    return undefined;
  };
  const isPartialFake = (node: ts.AsExpression | ts.TypeAssertion): boolean => {
    const target = unwrapType(node.type);
    // A named type, or a member of one (`X['styles']`) — both name a type the
    // literal claims to be.
    if (ts.isIndexedAccessTypeNode(target)) return isFakeOperand(node);
    // A list of them (`[{ … }] as X[]`, `as Array<X>`), or a union naming one
    // (`{ … } as X | null`).
    if (isArrayOfNamed(target)) return isFakeArrayLiteral(node);
    if (ts.isUnionTypeNode(target)) {
      const members = target.types.map(unwrapType);
      return (
        (members.some(isNamed) && isFakeOperand(node)) ||
        (members.some(isArrayOfNamed) && isFakeArrayLiteral(node))
      );
    }
    if (!isNamed(target)) return false;
    return isFakeOperand(node);
  };
  const isNamed = (t: ts.TypeNode): boolean =>
    ts.isIndexedAccessTypeNode(t) ||
    (ts.isTypeReferenceNode(t) && !(ts.isIdentifier(t.typeName) && t.typeName.text === 'const'));
  const isArrayOfNamed = (t: ts.TypeNode): boolean => {
    if (ts.isArrayTypeNode(t)) return isNamed(unwrapType(t.elementType));
    if (ts.isTypeOperatorNode(t)) return isArrayOfNamed(unwrapType(t.type));
    return (
      ts.isTypeReferenceNode(t) &&
      ts.isIdentifier(t.typeName) &&
      (t.typeName.text === 'Array' || t.typeName.text === 'ReadonlyArray') &&
      (t.typeArguments ?? []).some((a) => isNamed(unwrapType(a)))
    );
  };
  const isFakeArrayLiteral = (node: ts.AsExpression | ts.TypeAssertion): boolean => {
    const operand = unwrap(node.expression);
    return (
      ts.isArrayLiteralExpression(operand) &&
      operand.elements.some((e) => ts.isObjectLiteralExpression(unwrap(e)))
    );
  };
  const isFakeOperand = (node: ts.AsExpression | ts.TypeAssertion): boolean => {
    // The same wrappers a double cast sees through: parentheses, `!`, `satisfies`.
    const operand = unwrap(node.expression);
    if (ts.isObjectLiteralExpression(operand)) return true;
    if (!ts.isIdentifier(operand)) return false;
    const declared = declaredTypeOf(operand);
    return declared !== undefined && isPartialType(declared);
  };

  // An assertion CHAIN — an assertion and every assertion its operand reaches
  // through the wrappers (`(x as A)! as B`) — counts ONCE, in its most severe
  // category, at its outermost assertion. Pre-order visiting meets the head
  // first; its members (and an `any` that IS a member's target type) are then
  // skipped where the walk meets them again.
  const SEVERITY: readonly Category[] = ['doubleCast', 'any', 'asNever', 'partialCast'];
  const chained = new Set<ts.Node>();
  const categoryOf = (m: ts.AsExpression | ts.TypeAssertion): Category | undefined => {
    const inner = unwrap(m.expression);
    if (isAssertion(inner) && inner.type.kind === ts.SyntaxKind.UnknownKeyword) return 'doubleCast';
    const target = unwrapType(m.type).kind;
    if (target === ts.SyntaxKind.AnyKeyword) return 'any';
    if (target === ts.SyntaxKind.NeverKeyword) return 'asNever';
    return isPartialFake(m) ? 'partialCast' : undefined;
  };

  const visit = (node: ts.Node) => {
    if (isAssertion(node) && !chained.has(node)) {
      const found = new Set<Category>();
      for (let m: ts.Expression = node; isAssertion(m); m = unwrap(m.expression)) {
        chained.add(m);
        const target = unwrapType(m.type);
        if (target.kind === ts.SyntaxKind.AnyKeyword) chained.add(target);
        const category = categoryOf(m);
        if (category) found.add(category);
      }
      const category = SEVERITY.find((c) => found.has(c));
      if (category) record(category, lineOf(node.getStart(source)), lineOf(node.getEnd()));
    } else if (node.kind === ts.SyntaxKind.AnyKeyword && !chained.has(node)) {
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

/** Every `.ts(x)` file (declarations aside) anywhere under `dir`, as absolute paths. */
export function tsFilePaths(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules') continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...tsFilePaths(full));
    else if (/\.tsx?$/.test(entry.name) && !entry.name.endsWith('.d.ts')) out.push(full);
  }
  return out;
}

export function tsFilesUnder(dir: string): number {
  return tsFilePaths(dir).length;
}

/**
 * Every test-only TypeScript file under `dir`, repo-relative with `/`: each
 * `*.test.ts(x)` / `*.test-d.ts`, every `.ts(x)` helper module inside a
 * `__tests__/`, `__fixtures__/`, `test-support/` or `fixtures/` directory (or
 * anywhere under a `tests/` / `__tests__/` root, which the caller marks), the
 * vitest setup file (`test-setup.ts`) and any `*-test-fixture.ts(x)` beside the
 * code (shared builders and seams are test code too, and an escape moved into
 * one is still an escape).
 */
export const TEST_DIR_NAMES: readonly string[] = [
  '__tests__',
  '__fixtures__',
  'test-support',
  'fixtures',
];
export function testFiles(dir: string, inTestDir = false): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules') continue;
      out.push(...testFiles(full, inTestDir || TEST_DIR_NAMES.includes(entry.name)));
    } else if (
      /\.test\.tsx?$|\.test-d\.ts$|^test-setup\.tsx?$|-test-fixture\.tsx?$/.test(entry.name) ||
      (inTestDir && /\.tsx?$/.test(entry.name) && !entry.name.endsWith('.d.ts'))
    ) {
      out.push(relative(REPO_ROOT, full).replace(/\\/g, '/'));
    }
  }
  return out;
}

/**
 * Every production TypeScript file under a package's `src/` directory,
 * repo-relative with `/`: exactly the files `testFiles` does not classify as
 * test code (declarations aside).
 */
export function productionFiles(srcDir: string): string[] {
  const tests = new Set(testFiles(srcDir));
  return tsFilePaths(srcDir)
    .map((full) => relative(REPO_ROOT, full).replace(/\\/g, '/'))
    .filter((file) => !tests.has(file))
    .sort();
}

/** The counts of `categories` in `counts`, omitting zeros (so `{}` means none). */
export function pick(counts: Counts, categories: readonly Category[]): Counts {
  const out: Counts = {};
  for (const c of categories) if (counts[c]) out[c] = counts[c];
  return out;
}
