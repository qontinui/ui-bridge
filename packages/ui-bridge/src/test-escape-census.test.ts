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
 * everything under a package's `tests/`, root `__tests__/` or `oracle/`. What counts as an
 * escape (five categories), what marks one as a kept boundary, and which files
 * are test code are the shared rule in `__fixtures__/escape-census.ts`;
 * `production-escape-census.test.ts` walks the exact complement with the same
 * rule. A boundary is legitimate in a test only where the test's SUBJECT is a
 * value the type forbids (a runtime-tolerance input, a deliberately forged
 * brand, a directive that is itself the type assertion). Convenience — "the
 * fake is missing members" — is never a boundary: write a typed builder instead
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
 * `ESCAPE_BUDGET`. Plan `2026-12-11-ui-bridge-production-as-never-casts-have-no-census`
 * Phase 2 moved the rule into `__fixtures__/escape-census.ts` so the production
 * census shares it.
 */

import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { join, relative } from 'node:path';
import {
  CATEGORIES,
  REPO_ROOT,
  TEST_ROOT_NAMES,
  censusOf,
  discoverRoots,
  pick,
  testFiles,
  tsFilePaths,
  tsFilesUnder,
  type Counts,
} from './__fixtures__/escape-census';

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
  'packages/ui-bridge-scene/oracle': { minFiles: 45 },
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
  'packages/ui-bridge-scene/oracle/selftest/planted.oracle.ts': { doubleCast: 1 },
  'packages/ui-bridge-scene/src/loaders/gltf-entities.test.tsx': { doubleCast: 2 },
  'packages/ui-bridge-scene/src/registry/scene-digest-transform.test.tsx': { doubleCast: 2 },
  'packages/ui-bridge-server/src/__fixtures__/registry-like.ts': { doubleCast: 1 },
  'packages/ui-bridge-server/src/component-action-request.test.ts': { asNever: 1 },
  'packages/ui-bridge-server/src/page-health.observation.test.ts': { doubleCast: 1 },
  'packages/ui-bridge-server/src/repeated-query-key.transports.test.ts': { asNever: 1 },
  'packages/ui-bridge-server/src/semantic-search.role.test.ts': { asNever: 1 },
  'packages/ui-bridge-server/src/standalone.robustness.test.ts': { doubleCast: 1 },
  'packages/ui-bridge-wrapper/tests/live-transport-screenshot.test.ts': { partialCast: 1 },
  'packages/ui-bridge/src/ai/__tests__/design-inspector.contrast-oklch.test.ts': { doubleCast: 2 },
  'packages/ui-bridge/src/ai/assertion-failure-code.phase1.test.ts': { asNever: 1 },
  'packages/ui-bridge/src/ai/assertions.test.ts': { asNever: 1 },
  'packages/ui-bridge/src/ai/semantic-contributions.facts.test.ts': { partialCast: 1 },
  'packages/ui-bridge/src/control/action-executor.unknown-action-hint.test.ts': { asNever: 1 },
  'packages/ui-bridge/src/control/action-invocation.remediation.test.ts': { doubleCast: 7 },
  'packages/ui-bridge/src/control/component-action-wait-after.doors.test.ts': { asNever: 2 },
  'packages/ui-bridge/src/control/component-effect-verification.phase5.test.ts': { doubleCast: 1 },
  'packages/ui-bridge/src/control/control-batch.test.ts': { directive: 1 },
  'packages/ui-bridge/src/control/element-action-door-parity.doors.test.ts': { asNever: 6 },
  'packages/ui-bridge/src/control/element-action-params.doors.test.ts': { asNever: 3 },
  'packages/ui-bridge/src/control/failure-details.phase1.test.ts': { doubleCast: 1 },
  'packages/ui-bridge/src/core/composed-tree.effective-opacity.test.ts': { directive: 1 },
  'packages/ui-bridge/src/core/find-filter.entity-kind-pruning.test.ts': { asNever: 1 },
  'packages/ui-bridge/src/core/find-filter.row-families.test.ts': { asNever: 1 },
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
    doubleCast: 2,
  },
  'packages/ui-bridge/src/react/commandHandlers.customActionPrecedence.test.ts': { asNever: 1 },
  'packages/ui-bridge/src/react/commandHandlers.designEvaluate.test.ts': { doubleCast: 1 },
  'packages/ui-bridge/src/react/commandHandlers.designInspect.test.ts': { asNever: 4 },
  'packages/ui-bridge/src/react/commandHandlers.pageHealth.test.ts': { asNever: 1 },
  'packages/ui-bridge/src/react/commandHandlers.semanticSearch.relay.test.ts': { doubleCast: 1 },
  'packages/ui-bridge/src/server/__fixtures__/redis-relay-bus.ts': { doubleCast: 1 },
  'packages/ui-bridge/src/server/effects-recent-route.test.ts': { doubleCast: 1 },
  'packages/ui-bridge/src/server/handlers.console-errors-query.test.ts': { doubleCast: 1 },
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
      'packages/ui-bridge-scene/src/test-support/mount.tsx',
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
