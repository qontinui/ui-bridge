/**
 * The production type-escape census — a ratchet that only shrinks.
 *
 * `test-escape-census.test.ts` counts type escapes in test code. This file
 * counts them in everything else: every production TypeScript file under each
 * workspace package's `src/` (`packages/<name>/src`), which is exactly the
 * complement of the test census's classifier, because both read the one rule
 * in `__fixtures__/escape-census.ts` (the five categories, what marks a kept
 * boundary, and which files are test code). A production escape hides type
 * drift exactly as a test one does: the cast keeps compiling when the type it
 * escapes changes.
 *
 * The assertions:
 * - no production file holds an unmarked `asNever` or `directive` — both are at
 *   zero, so a new one anywhere is a red test;
 * - the unmarked `doubleCast`, `partialCast` and `any` counts per file EXACTLY
 *   equal `PRODUCTION_ESCAPE_BUDGET`, so a new one is a red test and a removed
 *   one must be recorded (the budget only shrinks; driving it down is a later
 *   plan's work);
 * - the marked counts per file EXACTLY equal `PRODUCTION_BOUNDARY_PINS`: a
 *   production boundary (a value from outside the type system, cast once with a
 *   `type-boundary: <reason>` comment) is a reviewed edit there;
 * - every file either map names exists, and no `type-boundary:` marker has an
 *   empty reason;
 * - the walk covers every `packages/*` directory: each one with a `src/` holds
 *   at least its population floor, and each one without (`ui-bridge-python`) is
 *   listed by name;
 * - every top-level tree outside `packages/` that holds TypeScript is named in
 *   `NOT_WALKED` (demo, docs, end-to-end harness and build-script code, none of
 *   it a published package), so a new one is a reviewed edit there.
 *
 * Scope: "complement" means within each package's `src/`. Files at a package's
 * root (`tsup.config.ts`, `vitest.config.ts`) and its `tests/` / `__tests__/` / `oracle/`
 * trees are build and test tooling, walked by neither census or (for the test
 * trees) by the test census alone.
 *
 * Plan `2026-12-11-ui-bridge-production-as-never-casts-have-no-census` (Phase 1
 * typed the 12 production `as never` casts; Phase 2 armed this census).
 */

import { describe, it, expect } from 'vitest';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  CATEGORIES,
  REPO_ROOT,
  censusOf,
  pick,
  productionFiles,
  tsFilesUnder,
  type Category,
  type Counts,
} from './__fixtures__/escape-census';

/** Categories held at zero unmarked in every production file. */
const ZERO_CATEGORIES: readonly Category[] = ['asNever', 'directive'];
/** Categories carried as a per-file budget until a later plan drives them down. */
const BUDGETED_CATEGORIES: readonly Category[] = ['doubleCast', 'partialCast', 'any'];

/**
 * Each package's production-file floor — just under its population at the time
 * of writing. The packages with a `src/` must EQUAL this map's keys: a new
 * package is a reviewed edit here, and one that stops being walked fails.
 */
const POPULATION_FLOORS: Record<string, number> = {
  'packages/create-ui-bridge-wrapper': 4,
  'packages/ui-bridge': 428,
  'packages/ui-bridge-cli-args': 1,
  'packages/ui-bridge-eslint-plugin': 2,
  'packages/ui-bridge-extension': 14,
  'packages/ui-bridge-headless': 34,
  'packages/ui-bridge-native': 57,
  'packages/ui-bridge-scene': 29,
  'packages/ui-bridge-server': 10,
  'packages/ui-bridge-wrapper': 32,
};

/** Packages with no `src/` directory, listed so one is never skipped silently. */
const PACKAGES_WITHOUT_SRC: readonly string[] = ['packages/ui-bridge-python'];

/**
 * Every top-level tree outside `packages/` that holds TypeScript, deliberately
 * not walked: demo apps, the docs site, the end-to-end harness, build scripts.
 */
const NOT_WALKED: readonly string[] = ['docs-site', 'e2e', 'examples', 'scripts'];

/**
 * Unmarked `doubleCast` / `partialCast` / `any` per production file, EXACTLY.
 * Removing an escape lowers (or deletes) its entry here; nothing may raise one.
 */
const PRODUCTION_ESCAPE_BUDGET: Record<string, Counts> = {
  'packages/ui-bridge-eslint-plugin/src/rules/require-action-effect.ts': { doubleCast: 3 },
  'packages/ui-bridge-extension/src/background/capture-visible-tab.ts': { doubleCast: 1 },
  'packages/ui-bridge-extension/src/content/live-relay.ts': { doubleCast: 1 },
  'packages/ui-bridge-headless/src/density/classify.ts': { partialCast: 1 },
  'packages/ui-bridge-headless/src/density/quantities.ts': { doubleCast: 1 },
  'packages/ui-bridge-headless/src/density/schema.ts': { doubleCast: 3 },
  'packages/ui-bridge-native/src/control/action-executor.ts': { doubleCast: 6 },
  'packages/ui-bridge-native/src/core/types.ts': { any: 1 },
  'packages/ui-bridge-native/src/react/UIBridgeNativeProvider.tsx': { any: 1 },
  'packages/ui-bridge-native/src/react/useUIElement.ts': { doubleCast: 1, partialCast: 1, any: 2 },
  'packages/ui-bridge-native/src/server/design-handlers.ts': { doubleCast: 1 },
  'packages/ui-bridge-native/src/server/handlers.ts': { doubleCast: 1 },
  'packages/ui-bridge-native/src/server/http-server.ts': { doubleCast: 2, partialCast: 1 },
  'packages/ui-bridge-native/src/server/ws-connection.ts': { doubleCast: 1, any: 1 },
  'packages/ui-bridge-native/src/server/ws-protocol.ts': { any: 1 },
  'packages/ui-bridge-scene/src/geometry/projection.ts': { doubleCast: 1 },
  'packages/ui-bridge-scene/src/geometry/visibility.ts': { doubleCast: 1 },
  'packages/ui-bridge-scene/src/registry/runtimes.ts': { doubleCast: 1 },
  'packages/ui-bridge-server/src/express.ts': { doubleCast: 1 },
  'packages/ui-bridge-server/src/handlers.ts': { doubleCast: 6, partialCast: 3 },
  'packages/ui-bridge-server/src/nextjs.ts': { partialCast: 1 },
  'packages/ui-bridge-server/src/websocket-handler.ts': { doubleCast: 1, partialCast: 7 },
  'packages/ui-bridge-wrapper/src/timeline-capture.ts': { doubleCast: 1 },
  'packages/ui-bridge-wrapper/src/transports/injected.ts': { doubleCast: 7 },
  'packages/ui-bridge/src/ai/assertions.ts': { doubleCast: 1 },
  'packages/ui-bridge/src/ai/change-tracker.ts': { doubleCast: 2, partialCast: 1 },
  'packages/ui-bridge/src/ai/design-inspector.ts': { doubleCast: 3, partialCast: 1 },
  'packages/ui-bridge/src/ai/find.ts': { any: 1 },
  'packages/ui-bridge/src/ai/nl-assertion-parser.ts': { doubleCast: 1 },
  'packages/ui-bridge/src/ai/search-engine.ts': { doubleCast: 2 },
  'packages/ui-bridge/src/ai/semantic-search.ts': { doubleCast: 2 },
  'packages/ui-bridge/src/ai/stylesheet-walk.ts': { doubleCast: 1 },
  'packages/ui-bridge/src/control/action-executor.ts': { doubleCast: 2 },
  'packages/ui-bridge/src/control/component-capture.ts': { doubleCast: 1 },
  'packages/ui-bridge/src/control/effect-signatures.ts': { partialCast: 2 },
  'packages/ui-bridge/src/control/executor-element-action.ts': { doubleCast: 1 },
  'packages/ui-bridge/src/control/executor-element-verbs.ts': { doubleCast: 4 },
  'packages/ui-bridge/src/control/extract-react-state.ts': { doubleCast: 1 },
  'packages/ui-bridge/src/control/forced-hover.ts': { doubleCast: 3 },
  'packages/ui-bridge/src/control/media-override.ts': { doubleCast: 1 },
  'packages/ui-bridge/src/control/native-select.ts': { doubleCast: 2 },
  'packages/ui-bridge/src/control/react-fiber.ts': { doubleCast: 1 },
  'packages/ui-bridge/src/control/text-visibility.ts': { doubleCast: 1 },
  'packages/ui-bridge/src/control/value-mutation.ts': { doubleCast: 2 },
  'packages/ui-bridge/src/control/workflow-engine.ts': { doubleCast: 1, partialCast: 1 },
  'packages/ui-bridge/src/core/a11y.ts': { doubleCast: 1 },
  'packages/ui-bridge/src/core/dev-controls.ts': { doubleCast: 1 },
  'packages/ui-bridge/src/core/element-action-events.ts': { doubleCast: 1 },
  'packages/ui-bridge/src/core/redaction.ts': { partialCast: 3 },
  'packages/ui-bridge/src/core/registry-serialize.ts': { partialCast: 1 },
  'packages/ui-bridge/src/core/registry.ts': { partialCast: 1 },
  'packages/ui-bridge/src/core/root-width-lock.ts': { doubleCast: 1 },
  'packages/ui-bridge/src/core/sdk-diagnostics.ts': { doubleCast: 1 },
  'packages/ui-bridge/src/core/sdk-dispatch.ts': { doubleCast: 1 },
  'packages/ui-bridge/src/ctr/migrate-specs-to-ctr.ts': { partialCast: 1 },
  'packages/ui-bridge/src/debug/browser-capture.ts': { doubleCast: 1 },
  'packages/ui-bridge/src/debug/captures/hmr.ts': { doubleCast: 5 },
  'packages/ui-bridge/src/debug/captures/long-animation-frames.ts': { doubleCast: 2 },
  'packages/ui-bridge/src/debug/captures/network.ts': { doubleCast: 2 },
  'packages/ui-bridge/src/debug/captures/web-vitals.ts': { partialCast: 1 },
  'packages/ui-bridge/src/debug/injected-capture.ts': { doubleCast: 2 },
  'packages/ui-bridge/src/density/classify.ts': { partialCast: 1 },
  'packages/ui-bridge/src/density/quantities.ts': { doubleCast: 1 },
  'packages/ui-bridge/src/density/schema.ts': { doubleCast: 3 },
  'packages/ui-bridge/src/injected/bootstrap.ts': { doubleCast: 1 },
  'packages/ui-bridge/src/injected/bridge-access.ts': { doubleCast: 2 },
  'packages/ui-bridge/src/injected/injected-case-fence.ts': { partialCast: 1 },
  'packages/ui-bridge/src/native/control/action-executor.ts': { doubleCast: 3 },
  'packages/ui-bridge/src/native/core/types.ts': { any: 1 },
  'packages/ui-bridge/src/native/react/useUIElement.ts': { doubleCast: 1 },
  'packages/ui-bridge/src/perf/index.ts': { doubleCast: 1, partialCast: 1 },
  'packages/ui-bridge/src/react/UIBridgeProviderInit.ts': { doubleCast: 2 },
  'packages/ui-bridge/src/react/commandHandlers.ts': { doubleCast: 17, any: 1 },
  'packages/ui-bridge/src/react/navigation-commands.ts': { doubleCast: 1 },
  'packages/ui-bridge/src/react/useAutoRegister.ts': { doubleCast: 3 },
  'packages/ui-bridge/src/react/useCommandRelay.ts': { doubleCast: 1 },
  'packages/ui-bridge/src/react/useUIComponent.ts': { doubleCast: 1 },
  'packages/ui-bridge/src/recording/passive-capture.ts': { doubleCast: 1 },
  'packages/ui-bridge/src/relay/relay-client.ts': { doubleCast: 2 },
  'packages/ui-bridge/src/relay/relay-traffic.ts': { doubleCast: 1 },
  'packages/ui-bridge/src/server/command-relay.ts': { partialCast: 1, any: 5 },
  'packages/ui-bridge/src/server/component-action-invocation.ts': { partialCast: 1 },
  'packages/ui-bridge/src/server/express.ts': { doubleCast: 1 },
  'packages/ui-bridge/src/server/handlers.ts': { doubleCast: 38, partialCast: 1 },
  'packages/ui-bridge/src/server/materialize-elements.ts': { doubleCast: 1 },
  'packages/ui-bridge/src/server/nextjs.ts': { partialCast: 2 },
  'packages/ui-bridge/src/server/relay-handlers.ts': { doubleCast: 16, partialCast: 6 },
  'packages/ui-bridge/src/server/standalone.ts': { partialCast: 1 },
  'packages/ui-bridge/src/server/websocket-handler.ts': { doubleCast: 1, partialCast: 7 },
  'packages/ui-bridge/src/specs/design-audit-core.ts': { doubleCast: 1 },
  'packages/ui-bridge/src/specs/design-compare-body.ts': { doubleCast: 1, partialCast: 1 },
  'packages/ui-bridge/src/specs/design-snapshot.ts': { doubleCast: 2 },
  'packages/ui-bridge/src/specs/quality-request.ts': { doubleCast: 1 },
  'packages/ui-bridge/src/specs/store.ts': { any: 2 },
  'packages/ui-bridge/src/specs/style-inference-request.ts': { doubleCast: 4 },
  'packages/ui-bridge/src/specs/style-inference.ts': { partialCast: 1 },
  'packages/ui-bridge/src/specs/style-validator.ts': { doubleCast: 1 },
  'packages/ui-bridge/src/vision/assertion-eval.ts': { doubleCast: 1 },
  'packages/ui-bridge/src/vision/mutation.ts': { doubleCast: 1 },
};

/**
 * Marked (kept) production boundaries per file, EXACTLY. Empty today: a new
 * boundary is a reviewed edit here.
 */
const PRODUCTION_BOUNDARY_PINS: Record<string, Counts> = {};

describe('the production type-escape census', () => {
  const packages = readdirSync(join(REPO_ROOT, 'packages'), { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => `packages/${d.name}`)
    .sort();
  const withSrc = packages.filter((pkg) => existsSync(join(REPO_ROOT, pkg, 'src')));
  const filesByPackage = new Map(
    withSrc.map((pkg) => [pkg, productionFiles(join(REPO_ROOT, pkg, 'src'))])
  );
  const files = [...filesByPackage.values()].flat().sort();
  const census = new Map(
    files.map((file) => [file, censusOf(file, readFileSync(join(REPO_ROOT, file), 'utf8'), false)])
  );

  it('walks every package src, each at its population floor', () => {
    expect(withSrc).toEqual(Object.keys(POPULATION_FLOORS).sort());
    expect(packages.filter((pkg) => !withSrc.includes(pkg))).toEqual(
      [...PACKAGES_WITHOUT_SRC].sort()
    );
    for (const [pkg, floor] of Object.entries(POPULATION_FLOORS)) {
      expect(filesByPackage.get(pkg)?.length ?? 0, pkg).toBeGreaterThanOrEqual(floor);
    }
    const treesWithTs = readdirSync(REPO_ROOT, { withFileTypes: true })
      .filter(
        (d) =>
          d.isDirectory() &&
          !d.name.startsWith('.') &&
          !['node_modules', 'packages'].includes(d.name) &&
          tsFilesUnder(join(REPO_ROOT, d.name)) > 0
      )
      .map((d) => d.name)
      .sort();
    expect(treesWithTs, 'a TypeScript tree outside packages/').toEqual([...NOT_WALKED].sort());
    // The two walks are complements: a test helper is never production, and a
    // production module is.
    expect(files).not.toContain('packages/ui-bridge-scene/src/test-support/mount.tsx');
    expect(files).not.toContain('packages/ui-bridge/src/__fixtures__/escape-census.ts');
    expect(files).toContain('packages/ui-bridge/src/core/element-action-events.ts');
  });

  it('no production file holds an unmarked as-never or directive', () => {
    const found: Record<string, Counts> = {};
    for (const [file, c] of census) {
      const counts = pick(c.unmarked, ZERO_CATEGORIES);
      if (Object.keys(counts).length > 0) found[file] = counts;
    }
    // Type the value instead. A value from outside the type system gets one
    // `as T` (or `as unknown as T`) with a "type-boundary: <reason>" comment,
    // pinned in PRODUCTION_BOUNDARY_PINS in the same edit.
    expect(found).toEqual({});
  });

  it('unmarked double casts, partial casts and any per file equal PRODUCTION_ESCAPE_BUDGET', () => {
    const measured: Record<string, Counts> = {};
    for (const [file, c] of census) {
      const counts = pick(c.unmarked, BUDGETED_CATEGORIES);
      if (Object.keys(counts).length > 0) measured[file] = counts;
    }
    expect(measured).toEqual(PRODUCTION_ESCAPE_BUDGET);
  });

  it('marked boundaries per file equal PRODUCTION_BOUNDARY_PINS', () => {
    const measured: Record<string, Counts> = {};
    for (const [file, c] of census) {
      const marked = pick(c.marked, CATEGORIES);
      if (Object.keys(marked).length > 0) measured[file] = marked;
    }
    expect(measured).toEqual(PRODUCTION_BOUNDARY_PINS);
  });

  it('every file the budget and the pins name exists', () => {
    const missing = [
      ...Object.keys(PRODUCTION_ESCAPE_BUDGET),
      ...Object.keys(PRODUCTION_BOUNDARY_PINS),
    ].filter((file) => !existsSync(join(REPO_ROOT, file)));
    expect(missing).toEqual([]);
  });

  it('no type-boundary marker has an empty reason', () => {
    const empty = [...census].flatMap(([file, c]) =>
      c.emptyMarkers.map((line) => `${file}:${line}: "type-boundary:" with no reason`)
    );
    expect(empty).toEqual([]);
  });
});
