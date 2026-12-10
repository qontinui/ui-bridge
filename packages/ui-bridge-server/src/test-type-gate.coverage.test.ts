/**
 * Every test file is type-checked — the coverage pin for `@qontinui/ui-bridge-server`.
 *
 * `tsconfig.json` excludes every `*.test.ts(x)` and vitest strips types without
 * checking them, so a test file is type-checked only because
 * `tsconfig.test.json` roots it and `npm run typecheck` builds that program.
 *
 * This file walks `src/` for every test file and parses the config exactly as
 * `tsc -p` does (`ts.readConfigFile` + `ts.parseJsonConfigFileContent`), so it
 * pins the real program, not a copy of its globs. It has the shape of
 * `packages/ui-bridge/src/test-type-gate.coverage.test.ts`. Plan
 * `2026-12-07-ui-bridge-sibling-packages-test-files-type-check` Phases 1–2.
 */

import { describe, it, expect } from 'vitest';
import ts from 'typescript';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// This file sits in `src/`, so the package directory is its parent. Anchored on
// the file rather than the cwd, so the sentinel reads the same config however
// vitest is launched.
const PACKAGE_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const TEST_CONFIG = 'tsconfig.test.json';

/** The only `compilerOptions` keys tsconfig.test.json may set itself. */
const TEST_CONFIG_OWN_OPTIONS = ['declaration', 'declarationMap', 'noEmit'];

interface RawConfig {
  extends?: unknown;
  include?: unknown;
  exclude?: unknown;
  compilerOptions?: Record<string, unknown>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readRawConfig(): RawConfig {
  const configPath = join(PACKAGE_DIR, TEST_CONFIG);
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
  return {
    extends: config.extends,
    include: config.include,
    exclude: config.exclude,
    compilerOptions,
  };
}

function parseConfig(): ts.ParsedCommandLine {
  const configPath = join(PACKAGE_DIR, TEST_CONFIG);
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

/** A path relative to the package, with forward slashes (`src/handlers.test.ts`). */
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

describe('every test file is rooted by the type-checked test program', () => {
  const allTests = testFiles(join(PACKAGE_DIR, 'src')).sort();

  it('the package typecheck script runs the test program', () => {
    // The assertions below prove what tsconfig.test.json roots; this one proves
    // `npm run typecheck` (what CI runs) actually checks that program.
    const pkg: unknown = JSON.parse(readFileSync(join(PACKAGE_DIR, 'package.json'), 'utf8'));
    const scripts = isRecord(pkg) && isRecord(pkg.scripts) ? pkg.scripts : {};
    expect(scripts.typecheck).toMatch(/(^|&& )tsc -p tsconfig\.test\.json --noEmit( &&|$)/);
  });

  it('found the test population at all (no vacuous pass)', () => {
    expect(allTests.length).toBeGreaterThan(19);
  });

  it('every test file is in the test program: none goes unchecked', () => {
    const program = new Set(parseConfig().fileNames.map(packageRelative));
    // A test outside the program is one nothing type-checks. There is no
    // pending list: fix the file's types, never exclude it.
    expect(allTests.filter((f) => !program.has(f))).toEqual([]);
  });

  it('tsconfig.test.json includes every test file and excludes only build output', () => {
    const raw = readRawConfig();
    expect(raw.include).toEqual(['src/**/*.d.ts', 'src/**/*.test.ts', 'src/**/*.test.tsx']);
    expect(raw.exclude).toEqual(['node_modules', 'dist']);
  });
});

describe('the test program is as strict as the production program', () => {
  it('resolves strict: true', () => {
    expect(parseConfig().options.strict).toBe(true);
  });

  it(`sets only ${TEST_CONFIG_OWN_OPTIONS.join(', ')} in its own compilerOptions`, () => {
    expect(Object.keys(readRawConfig().compilerOptions ?? {}).sort()).toEqual(
      TEST_CONFIG_OWN_OPTIONS
    );
  });

  it('extends the production tsconfig.json, so it inherits every production check', () => {
    expect(readRawConfig().extends).toBe('./tsconfig.json');
  });
});
