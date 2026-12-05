#!/usr/bin/env node
/**
 * The raycast mutation check: proves the visibility suite can FAIL when the
 * occluder filter is broken.
 *
 *   1. Find exactly one `MUTATION-SITE: occluder-filter` line in
 *      src/geometry/visibility.ts. Exit 2 when there is none, more than one,
 *      or when the line already holds the mutant (left by an interrupted run).
 *   2. Swap in the mutant: a nearer hit by another object no longer blocks the
 *      point (the nearer-hit test becomes `false`).
 *   3. Run `vitest run --reporter=json` on the package, writing the report to
 *      a fresh temp directory (never inside the package).
 *   4. Restore the file in a `finally` block and check the restored file's
 *      sha256 against the original. Exit 4 if they differ.
 *   5. Pass (exit 0) only when at least one test in
 *      src/geometry/visibility.test.tsx failed (scripts/mutation-verdict.mjs),
 *      naming the tests it counted and, separately, failures elsewhere, which
 *      do not count. Exit 1 when the mutant survived there. Exit 3, UNKNOWN,
 *      when no report was written or it lacks the counter.
 *
 * Before mutating, this package and core are built from the UNMUTATED source
 * (test-support/build-if-stale.mjs), and the vitest run is told
 * (`UI_BRIDGE_SCENE_MUTANT_RUN=1`) not to rebuild this package, so the mutant
 * never reaches `dist/`.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { UI_BRIDGE, buildIfStale } from '../../../test-support/build-if-stale.mjs';
import { REQUIRED_FILE, mutationVerdict } from './mutation-verdict.mjs';

const PACKAGE_DIR = dirname(dirname(fileURLToPath(import.meta.url)));
const TARGET = join(PACKAGE_DIR, 'src', 'geometry', 'visibility.ts');
const MARKER = 'MUTATION-SITE: occluder-filter';
const ORIGINAL = 'otherHit !== undefined && otherHit.distance < ownHit.distance';
const MUTANT = 'false /* MUTANT: occluder-filter */';
const LOG = '[mutation-check]';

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

function fail(code, message) {
  console.error(`${LOG} ${message}`);
  process.exit(code);
}

// 1. The site.
const original = readFileSync(TARGET, 'utf8');
const originalSha = sha256(original);
const lines = original.split('\n');
const sites = lines.flatMap((line, i) => (line.includes(MARKER) ? [i] : []));
if (sites.length !== 1) {
  fail(2, `expected exactly one "${MARKER}" line in ${TARGET}, found ${sites.length}`);
}
const site = sites[0];
if (lines[site].includes('MUTANT')) {
  fail(2, `line ${site + 1} already holds the mutant (an interrupted run?); restore it first`);
}
if (lines[site].split(ORIGINAL).length !== 2) {
  fail(2, `line ${site + 1} does not hold the original expression "${ORIGINAL}" exactly once`);
}

// Build from the unmutated source before anything changes.
await buildIfStale([UI_BRIDGE, SCENE]);

// 2-4. Mutate, run, restore.
const reportDir = mkdtempSync(join(tmpdir(), 'ui-bridge-scene-mutation-'));
const reportPath = join(reportDir, 'report.json');
let run;
try {
  const mutated = [...lines];
  mutated[site] = lines[site].replace(ORIGINAL, MUTANT);
  writeFileSync(TARGET, mutated.join('\n'));
  console.log(`${LOG} mutant at ${TARGET}:${site + 1}: ${mutated[site].trim()}`);
  run = spawnSync('npx', ['vitest', 'run', '--reporter=json', `--outputFile.json=${reportPath}`], {
    cwd: PACKAGE_DIR,
    stdio: ['ignore', 'ignore', 'inherit'],
    env: { ...process.env, UI_BRIDGE_SCENE_MUTANT_RUN: '1' },
    shell: process.platform === 'win32',
  });
} finally {
  writeFileSync(TARGET, original);
  const restoredSha = sha256(readFileSync(TARGET, 'utf8'));
  if (restoredSha !== originalSha) {
    console.error(
      `${LOG} RESTORE FAILED: ${TARGET} sha256 ${restoredSha} != original ${originalSha}`
    );
    process.exitCode = 4;
  } else {
    console.log(`${LOG} restored ${TARGET} (sha256 ${originalSha})`);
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
const verdict = mutationVerdict(report, PACKAGE_DIR);
console.log(`${LOG} ${verdict.message}`);
for (const name of verdict.counted) console.log(`  - counted: ${name}`);
for (const name of verdict.other)
  console.log(`  - not counted (outside ${REQUIRED_FILE}): ${name}`);
process.exit(verdict.code);
