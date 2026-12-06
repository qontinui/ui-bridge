#!/usr/bin/env node
/**
 * The mutation checks: each proves that a suite can FAIL when the code it
 * guards is broken. `node scripts/mutation-check.mjs [mutant]`, where the
 * mutant is one of {@link MUTANTS} and defaults to `occluder-filter`:
 *
 * - `occluder-filter` (Scene Bridge `unit`): a nearer hit by another object no
 *   longer blocks the point. Must fail src/geometry/visibility.test.tsx.
 * - `readback-ablation` (Scene Bridge `smoke`): the readback's ablation render
 *   no longer hides the entity. Must fail src/readback.smoke.test.ts.
 * - `readback-loss` (by hand): the readback no longer asks whether the context
 *   or device is lost, before its renders or after its reads. Must fail
 *   src/readback.smoke.test.ts.
 * - `readback-stability` (by hand): the readback's stability control always
 *   passes. Must fail src/readback.smoke.test.ts.
 *
 *   1. Find exactly one `MUTATION-SITE: <site>` line for each of the mutant's
 *      sites. Exit 2 when there is none, more than one, or when the line
 *      already holds a mutant (left by an interrupted run).
 *   2. Swap in the mutant at every site.
 *   3. Run the mutant's suite with `--reporter=json`, writing the report to a
 *      fresh temp directory (never inside the package): the unit suite, or the
 *      real-Chromium smokes (vitest.smoke.config.ts) under
 *      `UI_BRIDGE_REQUIRE_CHROMIUM=1`, so a missing browser fails, never skips.
 *   4. Restore every file in a `finally` block and check each restored file's
 *      sha256 against its original. Exit 4 if one differs.
 *   5. Pass (exit 0) only when at least one test in the mutant's required file
 *      failed (scripts/mutation-verdict.mjs), naming the tests it counted and,
 *      separately, failures elsewhere, which do not count. Exit 1 when the
 *      mutant survived there. Exit 3, UNKNOWN, when no report was written, it
 *      lacks the counter, or no test in the required file ran.
 *
 * Before mutating, this package and core are built from the UNMUTATED source
 * (test-support/build-if-stale.mjs), and the unit run is told
 * (`UI_BRIDGE_SCENE_MUTANT_RUN=1`) not to rebuild this package, so the mutant
 * never reaches `dist/`. The smokes bundle their page from source, so there
 * the mutant reaches the page under test and nothing else.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { UI_BRIDGE, buildIfStale } from '../../../test-support/build-if-stale.mjs';
import { mutationVerdict } from './mutation-verdict.mjs';

const PACKAGE_DIR = dirname(dirname(fileURLToPath(import.meta.url)));
const LOG = '[mutation-check]';

/**
 * Each mutant: the sites it swaps (a file, its `MUTATION-SITE` name, and the
 * original and mutant expressions on that line), the suite it runs, and the
 * test file a failure must come from.
 */
const MUTANTS = {
  'occluder-filter': {
    sites: [
      {
        file: 'src/geometry/visibility.ts',
        site: 'occluder-filter',
        original: 'otherHit !== undefined && otherHit.distance < ownHit.distance',
        mutant: 'false /* MUTANT: occluder-filter */',
      },
    ],
    suite: 'unit',
    requiredFile: 'src/geometry/visibility.test.tsx',
  },
  'readback-ablation': {
    sites: [
      {
        file: 'src/readback/gpu.ts',
        site: 'readback-ablation',
        original: 'entity.visible = false;',
        mutant: 'entity.visible = wasVisible; /* MUTANT: readback-ablation */',
      },
    ],
    suite: 'smoke',
    requiredFile: 'src/readback.smoke.test.ts',
  },
  'readback-loss': {
    sites: [
      {
        file: 'src/readback/readback.ts',
        site: 'readback-loss-before',
        original: 'driver.unreadable()',
        mutant: 'null /* MUTANT: readback-loss */',
      },
      {
        file: 'src/readback/readback.ts',
        site: 'readback-loss-after',
        original: 'await driver.settledLoss()',
        mutant: 'null /* MUTANT: readback-loss */',
      },
    ],
    suite: 'smoke',
    requiredFile: 'src/readback.smoke.test.ts',
  },
  'readback-stability': {
    sites: [
      {
        file: 'src/readback/readback.ts',
        site: 'readback-stability',
        original: 'withEntity === repeat',
        mutant: 'true /* MUTANT: readback-stability */',
      },
    ],
    suite: 'smoke',
    requiredFile: 'src/readback.smoke.test.ts',
  },
};

/** The vitest arguments and environment of each suite. */
const SUITES = {
  unit: { args: [], env: { UI_BRIDGE_SCENE_MUTANT_RUN: '1' } },
  smoke: {
    args: ['--config=vitest.smoke.config.ts', 'smoke'],
    env: { UI_BRIDGE_REQUIRE_CHROMIUM: '1' },
  },
};

const SCENE = {
  dir: 'packages/ui-bridge-scene',
  outputs: [
    'dist/index.js',
    'dist/index.cjs',
    'dist/index.d.ts',
    'dist/dev/index.js',
    'dist/dev/index.cjs',
    'dist/dev/index.d.ts',
  ],
  inlines: [],
};

const sha256 = (text) => createHash('sha256').update(text).digest('hex');
const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function fail(code, message) {
  console.error(`${LOG} ${message}`);
  process.exit(code);
}

const name = process.argv[2] ?? 'occluder-filter';
const mutant = Object.hasOwn(MUTANTS, name) ? MUTANTS[name] : undefined;
if (!mutant) {
  fail(2, `no mutant "${name}"; one of: ${Object.keys(MUTANTS).join(', ')}`);
}
const suite = SUITES[mutant.suite];

// 1. The sites, all found before anything changes.
/** @type {Map<string, { original: string, sha: string, lines: string[] }>} */
const files = new Map();
for (const { file } of mutant.sites) {
  if (files.has(file)) continue;
  const original = readFileSync(join(PACKAGE_DIR, file), 'utf8');
  files.set(file, { original, sha: sha256(original), lines: original.split('\n') });
}
for (const { file, site, original, mutant: swap } of mutant.sites) {
  const { lines } = /** @type {{ lines: string[] }} */ (files.get(file));
  // The whole name: `readback-loss` must not find `readback-loss-before`.
  const marker = new RegExp(`MUTATION-SITE: ${escapeRegExp(site)}(?![\\w-])`);
  const found = lines.flatMap((line, i) => (marker.test(line) ? [i] : []));
  if (found.length !== 1) {
    fail(2, `expected exactly one "MUTATION-SITE: ${site}" line in ${file}, found ${found.length}`);
  }
  const at = found[0];
  if (lines[at].includes('MUTANT')) {
    fail(2, `${file}:${at + 1} already holds a mutant (an interrupted run?); restore it first`);
  }
  if (lines[at].split(original).length !== 2) {
    fail(2, `${file}:${at + 1} does not hold the original expression "${original}" exactly once`);
  }
  lines[at] = lines[at].replace(original, swap);
  console.log(`${LOG} mutant at ${file}:${at + 1}: ${lines[at].trim()}`);
}

// Build from the unmutated source before anything changes.
await buildIfStale([UI_BRIDGE, SCENE]);

// 2-4. Mutate, run, restore.
const reportDir = mkdtempSync(join(tmpdir(), 'ui-bridge-scene-mutation-'));
const reportPath = join(reportDir, 'report.json');
let run;
try {
  for (const [file, { lines }] of files) writeFileSync(join(PACKAGE_DIR, file), lines.join('\n'));
  console.log(`${LOG} running the ${mutant.suite} suite under the ${name} mutant`);
  run = spawnSync(
    'npx',
    ['vitest', 'run', ...suite.args, '--reporter=json', `--outputFile.json=${reportPath}`],
    {
      cwd: PACKAGE_DIR,
      stdio: ['ignore', 'ignore', 'inherit'],
      env: { ...process.env, ...suite.env },
      shell: process.platform === 'win32',
    }
  );
} finally {
  for (const [file, { original, sha }] of files) {
    const path = join(PACKAGE_DIR, file);
    writeFileSync(path, original);
    const restoredSha = sha256(readFileSync(path, 'utf8'));
    if (restoredSha !== sha) {
      console.error(`${LOG} RESTORE FAILED: ${path} sha256 ${restoredSha} != original ${sha}`);
      process.exitCode = 4;
    } else {
      console.log(`${LOG} restored ${path} (sha256 ${sha})`);
    }
  }
}
if (process.exitCode === 4) process.exit(4);

// 5. The verdict, from the report only.
if (!existsSync(reportPath)) {
  rmSync(reportDir, { recursive: true, force: true });
  fail(3, `UNKNOWN: vitest wrote no report (exit ${run?.status ?? 'none'}, ${run?.error ?? ''})`);
}
let report;
try {
  report = JSON.parse(readFileSync(reportPath, 'utf8'));
} catch (error) {
  rmSync(reportDir, { recursive: true, force: true });
  fail(3, `UNKNOWN: the report is not JSON (${error})`);
} finally {
  rmSync(reportDir, { recursive: true, force: true });
}
const verdict = mutationVerdict(report, PACKAGE_DIR, mutant.requiredFile);
console.log(`${LOG} ${name}: ${verdict.message}`);
for (const test of verdict.counted) console.log(`  - counted: ${test}`);
for (const test of verdict.other)
  console.log(`  - not counted (outside ${mutant.requiredFile}): ${test}`);
process.exit(verdict.code);
