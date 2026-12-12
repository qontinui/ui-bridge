/**
 * The test type-escape census — a ratchet that only shrinks.
 *
 * Test code is type-checked by each package's `typecheck` script (this
 * package's `test-type-gate.coverage.test.ts` pins that here), but a test that
 * type-checks THROUGH an escape pins nothing about the type it escapes: when
 * the production type drifts, the cast keeps compiling and the drift is
 * invisible. This file counts those escapes in every package's test code — each
 * `*.test.ts(x)` / `*.test-d.ts` file, every helper module under a
 * `__tests__/`, `__fixtures__/`, `test-support/` or `fixtures/` directory, and
 * everything under a package's `tests/` or root `__tests__/` — with the TypeScript
 * compiler API rather than a regex (so prose and string literals never count,
 * and an `any` written as `Array<any>` always does). Five categories:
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
 * The assertions:
 * - no file holds an unmarked escape in ANY category — each is removed or is
 *   a marked boundary, so a new one anywhere is a red test;
 * - the marked counts per file EXACTLY equal `BOUNDARY_PINS`, so a new or moved
 *   boundary is a reviewed edit there and a removed one must be recorded;
 * - every file `BOUNDARY_PINS` names exists; the walked roots are exactly
 *   every package's discovered test roots, each holding its minimum population
 *   (and, for the largest, its named helper); a package with no TypeScript
 *   test file is listed by name;
 * - no comment in a test file carries a `type-boundary:` with an empty reason;
 * - inside a walked root, every module that imports `vitest` or
 *   `@testing-library/*` is walked, so a test helper outside the four directory
 *   names above (say `src/mocks/`) is a red test rather than an unread file.
 *
 * The census walks every workspace package (`packages/ui-bridge-wrapper/tests`
 * and the rest, not only this one). Keys are repo-relative
 * (`packages/ui-bridge/src/…`).
 *
 * Plan `2026-12-07-ui-bridge-test-escape-census-to-zero` (Phase 1 armed it
 * with a per-file budget; Phases 2-5 drove that budget to zero and deleted it).
 * Plan `2026-12-10-ui-bridge-test-escape-census-counts-as-never-and-pins-boundaries-per-file`
 * Phase 1 added `asNever` / `partialCast` with a per-file `ESCAPE_BUDGET` and
 * replaced the package-wide boundary ceiling with per-file `BOUNDARY_PINS`;
 * Phases 3-6 drove this package's budget to zero, Phase 7 widened the walk to
 * every package, and Phases 8-11 drove the siblings to zero and deleted
 * `ESCAPE_BUDGET`.
 */

import { describe, it, expect } from 'vitest';
import ts from 'typescript';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Anchored on this file (which sits in `packages/ui-bridge/src/`), not on the cwd.
const PACKAGE_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const REPO_ROOT = resolve(PACKAGE_DIR, '..', '..');

const CATEGORIES = ['doubleCast', 'any', 'directive', 'asNever', 'partialCast'] as const;
type Category = (typeof CATEGORIES)[number];
type Counts = Partial<Record<Category, number>>;

/**
 * The test roots of every workspace package: each `packages/<name>/` directory's
 * `src/`, `tests/` and root `__tests__/`, discovered from the directory listing
 * rather than a hand list, so a new package is censused by default.
 */
const TEST_ROOT_NAMES = ['src', 'tests', '__tests__'] as const;
function discoverRoots(): string[] {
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

/**
 * Each walked root's floor — just under its TypeScript test-file population at
 * the time of writing — and, for the largest, one named helper that must be
 * found. The discovered roots must EQUAL this map's keys: a new root is a
 * reviewed edit here, and a root that stops being walked fails its floor.
 */
const ROOT_FLOORS: Record<string, { minFiles: number; helper?: string }> = {
  'packages/create-ui-bridge-wrapper/src': { minFiles: 0 },
  'packages/create-ui-bridge-wrapper/tests': { minFiles: 4 },
  'packages/ui-bridge-cli-args/src': { minFiles: 1 },
  'packages/ui-bridge-eslint-plugin/__tests__': { minFiles: 2 },
  'packages/ui-bridge-eslint-plugin/src': { minFiles: 0 },
  'packages/ui-bridge-extension/src': { minFiles: 0 },
  'packages/ui-bridge-extension/tests': { minFiles: 3 },
  'packages/ui-bridge-headless/src': { minFiles: 15 },
  'packages/ui-bridge-native/src': { minFiles: 75 },
  'packages/ui-bridge-python/tests': { minFiles: 0 },
  'packages/ui-bridge-scene/src': { minFiles: 35 },
  'packages/ui-bridge-server/src': { minFiles: 20 },
  'packages/ui-bridge-wrapper/src': { minFiles: 0 },
  'packages/ui-bridge-wrapper/tests': { minFiles: 33 },
  'packages/ui-bridge/src': {
    minFiles: 660,
    helper: 'packages/ui-bridge/src/server/__fixtures__/server-handlers.ts',
  },
};

/**
 * Packages that hold no TypeScript test file, listed so one is never skipped
 * silently: a package here that gains one, or one missing from here that has
 * none, is a red test.
 */
const PACKAGES_WITHOUT_TS_TESTS: readonly string[] = ['packages/ui-bridge-python'];

/**
 * Marked (kept) boundaries per file, EXACTLY. A new or moved boundary is a
 * reviewed edit here; removing one lowers (or deletes) its entry here.
 */
const BOUNDARY_PINS: Record<string, Counts> = {
  'packages/ui-bridge-headless/src/launcher.emulation.test.ts': { doubleCast: 1 },
  'packages/ui-bridge-native/src/control/action-invocation.remediation.test.ts': { doubleCast: 1 },
  'packages/ui-bridge-native/src/control/actionVocabulary.test.ts': { doubleCast: 1 },
  'packages/ui-bridge-native/src/control/scroll-into-view.test.ts': { doubleCast: 1 },
  'packages/ui-bridge-native/src/core/registry.test.ts': { directive: 1 },
  'packages/ui-bridge-native/src/react/__tests__/routePattern.test.ts': { doubleCast: 1 },
  'packages/ui-bridge-native/src/react/__tests__/useUIElement-press-handler.test.tsx': {
    doubleCast: 1,
    directive: 2,
  },
  'packages/ui-bridge-native/src/server/__fixtures__/specs-modules.ts': { doubleCast: 1 },
  'packages/ui-bridge-native/src/server/__tests__/control-tap.test.ts': { partialCast: 1 },
  'packages/ui-bridge-native/src/server/__tests__/pairing.test.ts': { doubleCast: 3 },
  'packages/ui-bridge-scene/src/loaders/gltf-entities.test.tsx': { doubleCast: 2 },
  'packages/ui-bridge-server/src/__fixtures__/registry-like.ts': { doubleCast: 1 },
  'packages/ui-bridge-server/src/component-action-request.test.ts': { asNever: 1 },
  'packages/ui-bridge-server/src/page-health.observation.test.ts': { doubleCast: 1 },
  'packages/ui-bridge-server/src/semantic-search.role.test.ts': { asNever: 1 },
  'packages/ui-bridge-server/src/standalone.robustness.test.ts': { doubleCast: 1 },
  'packages/ui-bridge-wrapper/tests/live-transport-screenshot.test.ts': { partialCast: 1 },
  'packages/ui-bridge/src/ai/__tests__/design-inspector.contrast-oklch.test.ts': { doubleCast: 2 },
  'packages/ui-bridge/src/ai/assertion-failure-code.phase1.test.ts': { asNever: 1 },
  'packages/ui-bridge/src/ai/assertions.test.ts': { asNever: 1 },
  'packages/ui-bridge/src/control/action-executor.unknown-action-hint.test.ts': { asNever: 1 },
  'packages/ui-bridge/src/control/action-invocation.remediation.test.ts': { doubleCast: 7 },
  'packages/ui-bridge/src/control/component-effect-verification.phase5.test.ts': { doubleCast: 1 },
  'packages/ui-bridge/src/control/control-batch.test.ts': { directive: 1 },
  'packages/ui-bridge/src/control/element-action-door-parity.doors.test.ts': { asNever: 2 },
  'packages/ui-bridge/src/control/element-action-params.doors.test.ts': { asNever: 3 },
  'packages/ui-bridge/src/control/failure-details.phase1.test.ts': { doubleCast: 1 },
  'packages/ui-bridge/src/core/composed-tree.effective-opacity.test.ts': { directive: 1 },
  'packages/ui-bridge/src/core/find-filter.null-text.test.ts': { doubleCast: 2 },
  'packages/ui-bridge/src/core/geometry-element.readers.test.ts': { doubleCast: 1 },
  'packages/ui-bridge/src/core/geometry-element.test.ts': { asNever: 1 },
  'packages/ui-bridge/src/core/navigation-url.test.ts': { doubleCast: 1 },
  'packages/ui-bridge/src/core/registry-enrichers.test.ts': { doubleCast: 1 },
  'packages/ui-bridge/src/core/registry.snapshot-identity.test.ts': { doubleCast: 1 },
  'packages/ui-bridge/src/injected/control-batch.parity.test.ts': { asNever: 1 },
  'packages/ui-bridge/src/injected/element-action-history.parity.test.ts': { doubleCast: 1 },
  'packages/ui-bridge/src/injected/injected-case-fence.bootstrap.test.ts': { doubleCast: 1 },
  'packages/ui-bridge/src/injected/read-verbs.parity.test.ts': { asNever: 1 },
  'packages/ui-bridge/src/native/control/action-invocation.remediation.test.ts': { doubleCast: 1 },
  'packages/ui-bridge/src/native/react/__tests__/routePattern.test.ts': { doubleCast: 1 },
  'packages/ui-bridge/src/observation/observation.test.ts': { asNever: 6 },
  'packages/ui-bridge/src/react/commandHandlers.assert.relay.test.ts': { asNever: 3 },
  'packages/ui-bridge/src/react/commandHandlers.componentActionWhole.relay.test.ts': {
    doubleCast: 1,
  },
  'packages/ui-bridge/src/react/commandHandlers.customActionPrecedence.test.ts': { asNever: 1 },
  'packages/ui-bridge/src/react/commandHandlers.designEvaluate.test.ts': { doubleCast: 1 },
  'packages/ui-bridge/src/react/commandHandlers.designInspect.test.ts': { asNever: 4 },
  'packages/ui-bridge/src/react/commandHandlers.pageHealth.test.ts': { asNever: 1 },
  'packages/ui-bridge/src/react/commandHandlers.semanticSearch.relay.test.ts': { doubleCast: 1 },
  'packages/ui-bridge/src/server/__fixtures__/redis-relay-bus.ts': { doubleCast: 1 },
  'packages/ui-bridge/src/server/effects-recent-route.test.ts': { doubleCast: 1 },
  'packages/ui-bridge/src/server/element-projection.transports.test.ts': { doubleCast: 1 },
  'packages/ui-bridge/src/server/handlers.phase1-2.test.ts': { directive: 2 },
  'packages/ui-bridge/src/server/handlers.state-styles-validation.test.ts': { asNever: 2 },
  'packages/ui-bridge/src/server/handlers.waitForElementRegistered.test.ts': { asNever: 1 },
  'packages/ui-bridge/src/server/page-health.observation.test.ts': { doubleCast: 1 },
  'packages/ui-bridge/src/server/page-keyboard-and-batch-read.test.ts': { doubleCast: 1 },
  'packages/ui-bridge/src/server/recovery-attempt.verdict.test.ts': { doubleCast: 1, asNever: 3 },
  'packages/ui-bridge/src/server/redaction-surface.guard-reach.test.ts': { asNever: 1 },
  'packages/ui-bridge/src/server/relay-bus.redis.test.ts': { doubleCast: 2, directive: 1 },
  'packages/ui-bridge/src/server/relay-handlers.iter3.test.ts': { asNever: 1 },
  'packages/ui-bridge/src/server/spawn-headless.test.ts': { asNever: 1 },
  'packages/ui-bridge/src/server/standalone.robustness.test.ts': { doubleCast: 1 },
  'packages/ui-bridge/src/specs/__tests__/design-compare.review-fixes-2.test.ts': {
    doubleCast: 1,
    asNever: 1,
  },
  'packages/ui-bridge/src/specs/__tests__/design-compare.test.ts': { asNever: 1 },
  'packages/ui-bridge/src/specs/__tests__/quality-metrics.test.ts': { asNever: 2 },
  'packages/ui-bridge/src/specs/__tests__/quality/consistency-metrics.test.ts': { doubleCast: 1 },
  'packages/ui-bridge/src/specs/__tests__/quality/contrast.test.ts': { doubleCast: 1 },
  'packages/ui-bridge/src/specs/__tests__/request-parsers.test.ts': { asNever: 1 },
  'packages/ui-bridge/src/specs/__tests__/style-inference.review-fixes.test.ts': { doubleCast: 1 },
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
function tsFilePaths(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules') continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...tsFilePaths(full));
    else if (/\.tsx?$/.test(entry.name) && !entry.name.endsWith('.d.ts')) out.push(full);
  }
  return out;
}

function tsFilesUnder(dir: string): number {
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
const TEST_DIR_NAMES: readonly string[] = ['__tests__', '__fixtures__', 'test-support', 'fixtures'];
function testFiles(dir: string, inTestDir = false): string[] {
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

/** The counts of `categories` in `counts`, omitting zeros (so `{}` means none). */
function pick(counts: Counts, categories: readonly Category[]): Counts {
  const out: Counts = {};
  for (const c of categories) if (counts[c]) out[c] = counts[c];
  return out;
}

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
      'const a: any = 1 as unknown as string;',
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
  it('counts an assertion to never in every spelling, and a double cast to never once', () => {
    const text = [
      'const a = 1 as never;',
      'const b = <never>1;',
      'const c = (1 as never);',
      'const d = 1 as (never);',
      'const e = 1 as unknown as never;',
      'const f = 1 as never; // type-boundary: the subject is an impossible value',
    ].join('\n');
    expect(censusOf('probe.test.ts', text, false)).toEqual({
      unmarked: { asNever: 4, doubleCast: 1 },
      marked: { asNever: 1 },
      emptyMarkers: [],
    });
  });

  it('counts a partial fake: an object literal or a Partial/Pick-typed value cast to a type reference', () => {
    const text = [
      'interface X { registry: number; a: string; b: string }',
      "function bridgeOf(parts: Pick<X, 'registry'> & Partial<X>): X {",
      '  return parts as X;',
      '}',
      'const r = ({ x: 1 }) as Foo;',
      'const s = <Foo>{ x: 1 };',
      'const p: Partial<X> = {};',
      'const q = p as X;',
      "const m = {} as X['styles'];",
      'const l = [{ x: 1 }] as Foo[];',
      'const n = [{ x: 1 }] as ReadonlyArray<Foo>;',
      'const u = { x: 1 } as Foo | null;',
      'const v = [{ x: 1 }] as Array<Foo>;',
      'const o = [{ x: 1 }] as readonly Foo[];',
      'const t = [{ x: 1 }] as Foo[] | undefined;',
    ].join('\n');
    expect(censusOf('probe.test.ts', text, false)).toEqual({
      unmarked: { partialCast: 11 },
      marked: {},
      emptyMarkers: [],
    });
  });

  it('does not count a typed builder, `as const`, a full-typed value, or a non-reference target', () => {
    const text = [
      'const ctx = makeUIBridgeContextValue({ registry });',
      'const k = { a: 1 } as const;',
      'const full: X = make();',
      'const y = full as Y;',
      'const z = { a: 1 } as unknown;',
      'const w = { a: 1 } as { a: number };',
      "const el = document.querySelector('input') as HTMLInputElement;",
      'function f(parts: X) { return parts as Y; }',
      'function g(parts: Partial<X>) { const parts2 = parts; return parts2 as X; }',
      'const nums = [1, 2] as Foo[];',
    ].join('\n');
    expect(censusOf('probe.test.ts', text, false)).toEqual({
      unmarked: {},
      marked: {},
      emptyMarkers: [],
    });
  });

  it('sees through `!` and `satisfies` around a partial fake', () => {
    const text = [
      'const r = ({ x: 1 } satisfies Partial<X>) as X;',
      'const p: Partial<X> = {};',
      'const q = p! as X;',
      'const t = (p satisfies Partial<X>)! as X;',
    ].join('\n');
    expect(censusOf('probe.test.ts', text, false)).toEqual({
      unmarked: { partialCast: 3 },
      marked: {},
      emptyMarkers: [],
    });
  });

  it('a catch binding shadows an outer Partial one, and a switch CaseBlock is one scope', () => {
    const text = [
      'const p: Partial<X> = {};',
      'try { f(); } catch (p) { const y = p as Y; }',
      'switch (k) {',
      '  case 1:',
      '    const c: Partial<X> = {};',
      '    use(c as X);',
      '    break;',
      '  default:',
      '    const d: Pick<X, "a"> = { a: 1 };',
      '    use(d as X);',
      '}',
      'switch (j) {',
      '  case 1:',
      '    const s: Partial<X> = {};',
      '    break;',
      '  case 2:',
      '    use(s as X);',
      '}',
    ].join('\n');
    expect(censusOf('probe.test.ts', text, false)).toEqual({
      unmarked: { partialCast: 3 },
      marked: {},
      emptyMarkers: [],
    });
  });

  it('counts an assertion chain once, in its most severe category', () => {
    const text = [
      'const a = 1 as any as never;',
      'const b = ({ x: 1 } as Foo) as never;',
      'const c = (1 as never) as unknown as T;',
      'const d = ({ x: 1 } as Foo)! as Bar;',
      'const e = 1 as Array<any>;',
    ].join('\n');
    expect(censusOf('probe.test.ts', text, false)).toEqual({
      unmarked: { any: 2, asNever: 1, doubleCast: 1, partialCast: 1 },
      marked: {},
      emptyMarkers: [],
    });
  });

  it('reads the nearest declaration: an inner full-typed binding shadows an outer Partial one', () => {
    const text = [
      'const v: Partial<X> = {};',
      'function f() {',
      '  const v: X = make();',
      '  return v as Y;',
      '}',
      'const w = v as X;',
    ].join('\n');
    expect(censusOf('probe.test.ts', text, false)).toEqual({
      unmarked: { partialCast: 1 },
      marked: {},
      emptyMarkers: [],
    });
  });
});

describe('the test type-escape census', () => {
  const roots = discoverRoots();
  const files = roots
    .flatMap((root) => {
      const name = root.slice(root.lastIndexOf('/') + 1);
      return testFiles(join(REPO_ROOT, root), name !== 'src');
    })
    .sort();
  const census = new Map(
    files.map((file) => [
      file,
      censusOf(file, readFileSync(join(REPO_ROOT, file), 'utf8'), file.endsWith('.test-d.ts')),
    ])
  );

  // Per root: a floor just under its population, and its named helper. Beyond
  // that, one file from each arm of the walk beyond `*.test.*`, so dropping an
  // arm is caught even when the floor still holds.
  it('walks every package test root, each at its floor', () => {
    expect(roots).toEqual(Object.keys(ROOT_FLOORS).sort());
    for (const [root, { minFiles, helper }] of Object.entries(ROOT_FLOORS)) {
      const inRoot = files.filter((f) => f.startsWith(`${root}/`));
      expect(inRoot.length, root).toBeGreaterThanOrEqual(minFiles);
      if (helper) expect(inRoot, root).toContain(helper);
    }
    const packages = [...new Set(roots.map((r) => r.slice(0, r.lastIndexOf('/'))))];
    const withoutTests = packages
      .filter((pkg) => !files.some((f) => f.startsWith(`${pkg}/`)))
      .sort();
    expect(withoutTests).toEqual([...PACKAGES_WITHOUT_TS_TESTS].sort());
    const allPackages = readdirSync(join(REPO_ROOT, 'packages'), { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => `packages/${d.name}`)
      .sort();
    expect(packages.sort(), 'a package with no test root').toEqual(allPackages);
    // A TypeScript file in a package directory that is neither a walked root nor
    // build output would be test code the census never reads.
    const outsideRoots = allPackages.flatMap((pkg) =>
      readdirSync(join(REPO_ROOT, pkg), { withFileTypes: true })
        .filter(
          (d) =>
            d.isDirectory() &&
            !['node_modules', 'dist', ...TEST_ROOT_NAMES].includes(d.name) &&
            tsFilesUnder(join(REPO_ROOT, pkg, d.name)) > 0
        )
        .map((d) => `${pkg}/${d.name}`)
    );
    expect(outsideRoots).toEqual([]);
    // Inside a walked root, a module importing the test runner is test code
    // whatever its name or directory, so the walk must have reached it.
    const walked = new Set(files);
    const unwalkedTestCode = roots
      .flatMap((root) => tsFilePaths(join(REPO_ROOT, root)))
      .map((full) => relative(REPO_ROOT, full).replace(/\\/g, '/'))
      .filter(
        (f) =>
          !walked.has(f) &&
          /(?:\bfrom|\bimport)\s*\(?\s*['"](?:vitest|@testing-library\/[\w/-]+)['"]/.test(
            readFileSync(join(REPO_ROOT, f), 'utf8')
          )
      );
    expect(unwalkedTestCode, 'test code the census does not walk').toEqual([]);
    for (const helper of [
      'packages/ui-bridge/src/react/__tests__/scan-wait.ts',
      'packages/ui-bridge/src/test-setup.ts',
      'packages/ui-bridge/src/control/scroll-test-fixture.ts',
      'packages/ui-bridge-scene/src/test-support/smoke/app.tsx',
      'packages/ui-bridge-scene/src/fixtures/poses.ts',
    ]) {
      expect(files).toContain(helper);
    }
  });

  it('no file holds an unmarked escape in any category', () => {
    const unmarked: Record<string, Counts> = {};
    for (const [file, c] of census) {
      const found = pick(c.unmarked, CATEGORIES);
      if (Object.keys(found).length > 0) unmarked[file] = found;
    }
    // A failure names each file and category. Remove the escape with a typed
    // builder — or, when the test's subject is a value the type forbids, mark
    // it with "type-boundary: <reason>" and add it to BOUNDARY_PINS in the
    // same edit.
    expect(unmarked).toEqual({});
  });

  it('marked boundaries per file equal BOUNDARY_PINS', () => {
    const measured: Record<string, Counts> = {};
    for (const [file, c] of census) {
      const marked = pick(c.marked, CATEGORIES);
      if (Object.keys(marked).length > 0) measured[file] = marked;
    }
    expect(measured).toEqual(BOUNDARY_PINS);
  });

  it('every file BOUNDARY_PINS names exists', () => {
    const missing = Object.keys(BOUNDARY_PINS).filter((file) => !existsSync(join(REPO_ROOT, file)));
    expect(missing).toEqual([]);
  });

  it('no type-boundary marker has an empty reason', () => {
    const empty = [...census].flatMap(([file, c]) =>
      c.emptyMarkers.map((line) => `${file}:${line}: "type-boundary:" with no reason`)
    );
    expect(empty).toEqual([]);
  });
});
