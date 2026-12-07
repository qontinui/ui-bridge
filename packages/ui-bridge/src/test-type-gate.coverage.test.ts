/**
 * Every test file is type-checked — the web half of the coverage pin.
 *
 * `tsconfig.json` excludes every `*.test.ts(x)` and vitest strips types without
 * checking them, so a test file is type-checked only if one of the two test
 * programs `npm run typecheck` builds roots it:
 *
 * - `tsconfig.test.json` — every web test (everything outside `src/native`);
 * - `tsconfig.native.json` — every native test (`src/native/**`), whose
 *   coverage `native/native-type-gate.bites.test.ts` already pins by walking
 *   `src/native` against that program.
 *
 * A web test cannot go in the native program or vice versa: React Native's
 * `globals.d.ts` is program-wide and would re-type the DOM's `fetch` /
 * `XMLHttpRequest` under web code (`native/native-type-gate.followup.test.ts`).
 *
 * This file walks `src/` for every test file and parses both configs exactly as
 * `tsc -p` does (`ts.readConfigFile` + `ts.parseJsonConfigFileContent`), so it
 * pins the real programs, not a copy of their globs. Plan
 * `2026-12-06-ui-bridge-every-test-file-type-checks` Phase 1.
 */

import { describe, it, expect } from 'vitest';
import ts from 'typescript';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// This file sits in `src/`, so the package directory is its parent. Anchored on
// the file rather than the cwd, so the sentinel reads the same configs however
// vitest is launched.
const PACKAGE_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const TEST_CONFIG = 'tsconfig.test.json';
const NATIVE_CONFIG = 'tsconfig.native.json';

/**
 * PENDING_TYPECHECK — web test files that do NOT type-check yet, and are
 * therefore excluded from `tsconfig.test.json` one file at a time.
 *
 * THIS LIST ONLY SHRINKS. It is the set of web test files that failed to
 * type-check when the test program was widened to every test file (Phase 1 of
 * the plan above, measured at ui-bridge c4d413bb: 347 errors in these 85
 * files). Phases 2-5 fix them directory by directory and delete each entry as
 * they go; Phase 5 deletes the list. Never add a file here to get a red
 * typecheck green — fix the test's types. A new test file is type-checked the
 * day it lands.
 */
const PENDING_TYPECHECK: readonly string[] = [
  'src/ai/__tests__/background-observer.test.ts',
  'src/ai/__tests__/bookmarks.test.ts',
  'src/ai/__tests__/design-inspector.test.ts',
  'src/ai/__tests__/design-structure.test.ts',
  'src/ai/__tests__/form-discovery.redaction.test.ts',
  'src/ai/__tests__/form-integration.test.ts',
  'src/ai/__tests__/wait-for-element.test.ts',
  'src/ai/assertion-failure-code.phase1.test.ts',
  'src/ai/assertions.test.ts',
  'src/ai/change-tracker.test.ts',
  'src/ai/find.alignment-gate.test.ts',
  'src/ai/find.test.ts',
  'src/ai/focus-visible.smoke.test.ts',
  'src/ai/integration.test.ts',
  'src/ai/search-engine.redaction.test.ts',
  'src/ai/search-engine.test.ts',
  'src/ai/semantic-snapshot.page-context.test.ts',
  'src/ai/timeline.phase4.test.ts',
  'src/contracts/executor.test.ts',
  'src/control/__tests__/effect-composition.test.ts',
  'src/control/__tests__/effect-containment.test.ts',
  'src/control/__tests__/effect-covered-by.test.ts',
  'src/control/__tests__/effect-may-change.test.ts',
  'src/control/__tests__/effect-scope.test.ts',
  'src/control/__tests__/workflow-composition.test.ts',
  'src/control/action-executor.redaction.test.ts',
  'src/control/action-executor.registry-refresh.test.ts',
  'src/control/effect-uncapped-containment.integration.test.ts',
  'src/control/effect-verification.integration.test.ts',
  'src/control/find-payload-custom-actions.test.ts',
  'src/core/component-action-signature.phase5.test.ts',
  'src/core/element-kind.naming.test.ts',
  'src/core/find-filter.test.ts',
  'src/core/find-filter.text-oracle.redaction.test.ts',
  'src/core/geometry-element.test.ts',
  'src/core/registry-enrichers.test.ts',
  'src/core/registry.redaction.projection.test.ts',
  'src/core/registry.test.ts',
  'src/debug/captures/console.test.ts',
  'src/debug/captures/resource-status.test.ts',
  'src/debug/error-impact.test.ts',
  'src/density/__tests__/core-followups.test.ts',
  'src/density/__tests__/measure.metamorphic.test.ts',
  'src/density/__tests__/repeats.test.ts',
  'src/idle/__tests__/idle-detection.test.ts',
  'src/injected/content-dropped.arming.test.ts',
  'src/injected/navigation-verbs.arming.test.tsx',
  'src/network/__tests__/tracker.test.ts',
  'src/react/__tests__/route-change.host-path.test.tsx',
  'src/react/__tests__/useAutoRegister.explicit-role.test.tsx',
  'src/react/__tests__/useAutoRegister.test.tsx',
  'src/react/__tests__/useBuildIdWatcher.test.tsx',
  'src/react/__tests__/useUIElement.slot-id-ownership.test.tsx',
  'src/react/__tests__/useUIElement.unregister-at-commit.test.tsx',
  'src/react/__tests__/useUIRelationship.test.tsx',
  'src/react/commandHandlers.clickInteractionGuard.test.ts',
  'src/react/commandHandlers.designEvaluate.test.ts',
  'src/react/commandHandlers.inlineRedaction.test.ts',
  'src/react/media-capture.test.ts',
  'src/react/useCommandRelay.passiveCapture.entry.test.ts',
  'src/recording/passive-capture.test.ts',
  'src/scout-integration.test.ts',
  'src/server/command-relay.destroy.test.ts',
  'src/server/handlers.geometry.test.ts',
  'src/server/handlers.inner-failure-envelope.test.ts',
  'src/server/handlers.redaction.materialize.test.ts',
  'src/server/handlers.style-inference-audit.test.ts',
  'src/server/nextjs.context-arg-scoping.test.ts',
  'src/server/nextjs.per-user-scoping.test.ts',
  'src/server/nextjs.visibility-body.test.ts',
  'src/server/page-keyboard-and-batch-read.test.ts',
  'src/server/per-user-tab-scoping.test.ts',
  'src/server/redaction-surface.additive-guard.test.ts',
  'src/server/redaction-surface.guard-reach.test.ts',
  'src/server/redaction-surface.lint-coverage.test.ts',
  'src/server/relay-bus.redaction.test.ts',
  'src/server/relay-handlers.context-arg-scoping.test.ts',
  'src/server/relay-handlers.inner-failure-envelope.test.ts',
  'src/server/relay-handlers.malformed-snapshot.test.ts',
  'src/server/relay-scoping.ratchet.test.ts',
  'src/server/relay-threshold-naming.test.ts',
  'src/server/relay-transport-scoping.test.ts',
  'src/server/route-argument-alignment.test.ts',
  'src/server/scoped-tab-not-found.test.ts',
  'src/vision/dom-assertions.smoke.test.ts',
];

/**
 * The exact number of entries PENDING_TYPECHECK holds. Each phase that empties
 * a directory LOWERS this to the list's new length (the sentinel asserts
 * equality, so forgetting to lower it is red), and a change that appends to the
 * list to get green must also visibly raise this number.
 */
const PENDING_TYPECHECK_CEILING = 85;

/** The only `compilerOptions` keys tsconfig.test.json may set itself. */
const TEST_CONFIG_OWN_OPTIONS = ['declaration', 'declarationMap', 'noEmit'];

interface RawConfig {
  extends?: unknown;
  compilerOptions?: Record<string, unknown>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readRawConfig(configPath: string): RawConfig {
  const read = ts.readConfigFile(configPath, ts.sys.readFile);
  if (read.error) {
    throw new Error(ts.flattenDiagnosticMessageText(read.error.messageText, '\n'));
  }
  // `ts.readConfigFile` types its result as `any`: narrow it at runtime so the
  // shape this file reads (`extends`, `compilerOptions`) is checked, not assumed.
  const config: unknown = read.config;
  if (!isRecord(config)) {
    throw new Error(`${configPath} is not a JSON object`);
  }
  const { compilerOptions } = config;
  if (compilerOptions !== undefined && !isRecord(compilerOptions)) {
    throw new Error(`${configPath} compilerOptions is not an object`);
  }
  return { extends: config.extends, compilerOptions };
}

function parseConfig(configName: string): ts.ParsedCommandLine {
  const configPath = join(PACKAGE_DIR, configName);
  const read = ts.readConfigFile(configPath, ts.sys.readFile);
  if (read.error) {
    throw new Error(ts.flattenDiagnosticMessageText(read.error.messageText, '\n'));
  }
  const parsed = ts.parseJsonConfigFileContent(
    read.config,
    ts.sys,
    resolve(configPath, '..'),
    undefined,
    configPath
  );
  expect(parsed.errors.map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n'))).toEqual(
    []
  );
  return parsed;
}

/** A path relative to the package, with forward slashes (`src/ai/find.test.ts`). */
function packageRelative(p: string): string {
  return relative(PACKAGE_DIR, resolve(p)).replace(/\\/g, '/');
}

/** Every `*.test.ts` / `*.test.tsx` under `dir`, package-relative. */
function testFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules') continue;
      out.push(...testFiles(full));
    } else if (/\.test\.tsx?$/.test(entry.name)) {
      out.push(packageRelative(full));
    }
  }
  return out;
}

const isNative = (file: string) => file.startsWith('src/native/');

describe('every test file is rooted by exactly one type-checked program', () => {
  const allTests = testFiles(join(PACKAGE_DIR, 'src')).sort();
  const webTests = allTests.filter((f) => !isNative(f));
  const nativeTests = allTests.filter(isNative);

  it('the package typecheck script runs the web test program', () => {
    // The assertions below prove what tsconfig.test.json roots; this one proves
    // `npm run typecheck` (what CI runs) actually checks that program.
    const pkg: unknown = JSON.parse(readFileSync(join(PACKAGE_DIR, 'package.json'), 'utf8'));
    const scripts = isRecord(pkg) && isRecord(pkg.scripts) ? pkg.scripts : {};
    expect(scripts.typecheck).toMatch(/(^|&& )tsc -p tsconfig\.test\.json --noEmit( &&|$)/);
  });

  it('found the test population at all (no vacuous pass)', () => {
    expect(webTests.length).toBeGreaterThan(400);
    expect(nativeTests.length).toBeGreaterThan(10);
  });

  it('no native test is in the web test program, and no web test is in the native one', () => {
    const webProgram = parseConfig(TEST_CONFIG).fileNames.map(packageRelative);
    const nativeProgram = parseConfig(NATIVE_CONFIG).fileNames.map(packageRelative);

    expect(webProgram.filter((f) => isNative(f) && /\.test\.tsx?$/.test(f))).toEqual([]);
    expect(nativeProgram.filter((f) => !isNative(f) && /\.test\.tsx?$/.test(f))).toEqual([]);
  });

  it('every web test is in the test program except exactly the PENDING_TYPECHECK files', () => {
    const webProgram = new Set(parseConfig(TEST_CONFIG).fileNames.map(packageRelative));
    const missing = webTests.filter((f) => !webProgram.has(f));

    // Excluded and not pending: a test file nothing type-checks.
    expect(missing.filter((f) => !PENDING_TYPECHECK.includes(f))).toEqual([]);
    // Pending but checked: the entry is stale — delete it (the list only shrinks).
    expect(PENDING_TYPECHECK.filter((f) => webProgram.has(f))).toEqual([]);
    // Pending but no such file: a renamed or deleted test — delete the entry.
    expect(PENDING_TYPECHECK.filter((f) => !webTests.includes(f))).toEqual([]);
    expect(missing).toEqual([...PENDING_TYPECHECK].sort());
  });

  it('PENDING_TYPECHECK only shrinks: its length equals the ceiling and it has no duplicates', () => {
    // Equality, not at-most: a phase that fixes files must lower the ceiling with them,
    // so the number only ever moves down and a re-added file needs a visible raise.
    expect(PENDING_TYPECHECK.length).toBe(PENDING_TYPECHECK_CEILING);
    expect(new Set(PENDING_TYPECHECK).size).toBe(PENDING_TYPECHECK.length);
  });
});

describe('the web test program is as strict as the production program', () => {
  it('resolves strict: true', () => {
    expect(parseConfig(TEST_CONFIG).options.strict).toBe(true);
  });

  it(`sets only ${TEST_CONFIG_OWN_OPTIONS.join(', ')} in its own compilerOptions`, () => {
    const raw = readRawConfig(join(PACKAGE_DIR, TEST_CONFIG));
    expect(Object.keys(raw.compilerOptions ?? {}).sort()).toEqual(TEST_CONFIG_OWN_OPTIONS);
  });

  it('extends the production tsconfig.json, so it inherits every production check', () => {
    expect(readRawConfig(join(PACKAGE_DIR, TEST_CONFIG)).extends).toBe('./tsconfig.json');
  });
});
