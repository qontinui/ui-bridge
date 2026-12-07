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
  return {
    extends: config.extends,
    include: config.include,
    exclude: config.exclude,
    compilerOptions,
  };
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

  it('every web test is in the test program: no web test file goes unchecked', () => {
    const webProgram = new Set(parseConfig(TEST_CONFIG).fileNames.map(packageRelative));
    // A web test outside the program is one nothing type-checks. There is no
    // pending list: fix the file's types, never exclude it.
    expect(webTests.filter((f) => !webProgram.has(f))).toEqual([]);
  });

  it('tsconfig.test.json includes every test file and excludes only build output and the native tree', () => {
    const raw = readRawConfig(join(PACKAGE_DIR, TEST_CONFIG));
    expect(raw.include).toEqual(['src/**/*.d.ts', 'src/**/*.test.ts', 'src/**/*.test.tsx']);
    expect(raw.exclude).toEqual(['node_modules', 'dist', 'src/native/**']);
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
