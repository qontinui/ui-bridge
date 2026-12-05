#!/usr/bin/env node
/**
 * Table-driven tests for test-support/assert-no-skipped-tests.mjs: its
 * --min-passed floor, and the flag-less behaviour every `test:smoke` relies on.
 *
 * WHY THIS FILE EXISTS
 * --------------------
 * A floor's misses are silent. One that stopped reading a counter, or read a
 * missing counter as 0, would pass a run that skipped half its tests, and a
 * green Scene Bridge run would then vouch for a suite that never ran. So each
 * case below writes a report shaped like vitest's JSON reporter output into a
 * temp dir, runs the script on it, and compares the exit code with a literal:
 * 0 passed, 1 a rule failed, 2 UNKNOWN or a usage error. The flag-less cases
 * pin that adding the floor changed nothing for the `test:smoke` scripts,
 * which pass no flag.
 *
 * Plain node, no vitest: scene-bridge.yml runs it before the floor it tests.
 *
 * Usage:  node test-support/assert-no-skipped-tests.test.mjs
 * Exit:   0 all passed / 1 one or more failed
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  'assert-no-skipped-tests.mjs'
);
const FLOOR = '--min-passed=30';
const COUNTERS = ['numPassedTests', 'numPendingTests', 'numTodoTests', 'numFailedTests'];

const dir = mkdtempSync(path.join(tmpdir(), 'assert-no-skipped-tests-'));
process.on('exit', () => rmSync(dir, { recursive: true, force: true }));

/**
 * A report shaped like the one vitest 4's JSON reporter writes: the top-level
 * counters, and one test file whose tests carry the status it writes for them.
 * A skipped test's status is `skipped`, and it counts in numPendingTests.
 * `omit` drops top-level keys; `set` overrides them.
 */
function report({ passed = 0, pending = 0, todo = 0, failed = 0, omit = [], set = {} } = {}) {
  const tests = [
    ...Array.from({ length: passed }, (_, i) => ({ title: `passes ${i}`, status: 'passed' })),
    ...Array.from({ length: pending }, (_, i) => ({ title: `is skipped ${i}`, status: 'skipped' })),
    ...Array.from({ length: todo }, (_, i) => ({ title: `is todo ${i}`, status: 'todo' })),
    ...Array.from({ length: failed }, (_, i) => ({ title: `fails ${i}`, status: 'failed' })),
  ];
  const body = {
    numTotalTestSuites: 1,
    numPassedTestSuites: failed > 0 ? 0 : 1,
    numFailedTestSuites: failed > 0 ? 1 : 0,
    numPendingTestSuites: 0,
    numTotalTests: tests.length,
    numPassedTests: passed,
    numFailedTests: failed,
    numPendingTests: pending,
    numTodoTests: todo,
    startTime: 0,
    success: failed === 0,
    testResults: [
      {
        name: '/fixture/scene.test.ts',
        status: failed > 0 ? 'failed' : 'passed',
        assertionResults: tests.map((t) => ({
          ancestorTitles: ['fixture'],
          fullName: `fixture ${t.title}`,
          title: t.title,
          status: t.status,
        })),
      },
    ],
    ...set,
  };
  for (const key of omit) delete body[key];
  return body;
}

let reports = 0;
/** Write a report (an object, or raw text) into the temp dir; returns its path. */
function write(content) {
  reports += 1;
  const file = path.join(dir, `report-${reports}.json`);
  writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content));
  return file;
}

/**
 * Run the script on `args`, with UI_BRIDGE_REQUIRE_CHROMIUM set to `chromium`,
 * or unset when that is undefined, whatever the calling shell exports.
 */
function run(args, chromium) {
  const env = { ...process.env };
  delete env.UI_BRIDGE_REQUIRE_CHROMIUM;
  if (chromium !== undefined) env.UI_BRIDGE_REQUIRE_CHROMIUM = chromium;
  const result = spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8', env });
  if (result.error) throw result.error;
  return result;
}

function expectExit(result, status) {
  assert.equal(
    result.status,
    status,
    `exit ${result.status}, expected ${status}\n` +
      `stdout: ${result.stdout.trim()}\nstderr: ${result.stderr.trim()}`
  );
}

let failedCases = 0;
let passedCases = 0;
function test(name, fn) {
  try {
    fn();
    passedCases += 1;
    console.log(`  ok   ${name}`);
  } catch (e) {
    failedCases += 1;
    console.error(`  FAIL ${name}\n       ${e.message.split('\n').slice(0, 8).join('\n       ')}`);
  }
}

// ---------------------------------------------------------------------------
// The floor: the plan's matrix. UI_BRIDGE_REQUIRE_CHROMIUM is unset in each,
// so the old rule only reports, and every non-zero exit is the floor's own.
// ---------------------------------------------------------------------------

test('30 passed: the floor is met (exit 0)', () => {
  const r = run([write(report({ passed: 30 })), FLOOR]);
  expectExit(r, 0);
  assert.match(r.stdout, /^floor: 30 passed, 0 pending, 0 todo, 0 failed \(/m);
  assert.match(r.stdout, /^--min-passed=30: the floor is met\.$/m);
});

test('29 passed: below the floor (exit 1)', () => {
  const r = run([write(report({ passed: 29 })), FLOOR]);
  expectExit(r, 1);
  assert.match(r.stderr, /the floor is not met: 29 passed, fewer than 30\.$/m);
});

test('30 passed and 1 pending: fails (exit 1)', () => {
  const r = run([write(report({ passed: 30, pending: 1 })), FLOOR]);
  expectExit(r, 1);
  assert.match(
    r.stderr,
    /the floor is not met: 1 pending; 1 skipped by their own status, listed above\.$/m
  );
});

test('30 passed and 1 todo: fails (exit 1)', () => {
  const r = run([write(report({ passed: 30, todo: 1 })), FLOOR]);
  expectExit(r, 1);
  assert.match(
    r.stderr,
    /the floor is not met: 1 todo; 1 skipped by their own status, listed above\.$/m
  );
});

test('30 passed and 1 failed: fails (exit 1)', () => {
  const r = run([write(report({ passed: 30, failed: 1 })), FLOOR]);
  expectExit(r, 1);
  assert.match(r.stderr, /the floor is not met: 1 failed\.$/m);
});

test('a report missing numTodoTests: UNKNOWN (exit 2)', () => {
  const file = write(report({ passed: 30, omit: ['numTodoTests'] }));
  const r = run([file, FLOOR]);
  expectExit(r, 2);
  assert.ok(
    r.stderr.startsWith(
      `UNKNOWN: the --min-passed=30 floor cannot be read from ${file}: numTodoTests is missing.`
    ),
    r.stderr
  );
});

// ---------------------------------------------------------------------------
// The floor, further: it holds whatever UI_BRIDGE_REQUIRE_CHROMIUM says, it
// reads the per-test statuses as well as the counters, and every unreadable
// input is UNKNOWN rather than a pass.
// ---------------------------------------------------------------------------

test('29 passed under UI_BRIDGE_REQUIRE_CHROMIUM=1 still fails the floor (exit 1)', () => {
  const r = run([write(report({ passed: 29 })), FLOOR], '1');
  expectExit(r, 1);
  assert.match(r.stderr, /the floor is not met: 29 passed, fewer than 30\.$/m);
});

test('29 passed under UI_BRIDGE_REQUIRE_CHROMIUM=0 still fails the floor (exit 1)', () => {
  const r = run([write(report({ passed: 29 })), FLOOR], '0');
  expectExit(r, 1);
  assert.match(r.stderr, /the floor is not met: 29 passed, fewer than 30\.$/m);
});

test('30 passed under UI_BRIDGE_REQUIRE_CHROMIUM=1: the floor is met (exit 0)', () => {
  const r = run([write(report({ passed: 30 })), FLOOR], '1');
  expectExit(r, 0);
  assert.match(r.stdout, /^--min-passed=30: the floor is met\.$/m);
});

test('a skip the counters do not show still fails the floor (exit 1)', () => {
  // The counters read 30 passed and nothing else; a 31st test is skipped.
  const body = report({ passed: 30 });
  body.testResults[0].assertionResults.push({
    ancestorTitles: ['fixture'],
    fullName: 'fixture hidden',
    title: 'hidden',
    status: 'skipped',
  });
  const r = run([write(body), FLOOR]);
  expectExit(r, 1);
  assert.match(
    r.stdout,
    /^ {2}skipped \[skipped\]: fixture hidden \(\/fixture\/scene\.test\.ts\)$/m
  );
  assert.match(r.stderr, /the floor is not met: 1 skipped by their own status, listed above\.$/m);
});

test('a counter that is not a count: UNKNOWN (exit 2)', () => {
  const r = run([write(report({ passed: 30, set: { numPassedTests: '30' } })), FLOOR]);
  expectExit(r, 2);
  assert.ok(r.stderr.includes(': numPassedTests is "30", not a count.'), r.stderr);
});

test('a report with none of the counters names all four: UNKNOWN (exit 2)', () => {
  const r = run([write(report({ passed: 30, omit: COUNTERS })), FLOOR]);
  expectExit(r, 2);
  assert.ok(
    r.stderr.includes(
      ': numPassedTests is missing; numPendingTests is missing; numTodoTests is missing; ' +
        'numFailedTests is missing.'
    ),
    r.stderr
  );
});

test('a report that does not exist: UNKNOWN (exit 2)', () => {
  const r = run([path.join(dir, 'no-such-report.json'), FLOOR]);
  expectExit(r, 2);
  assert.match(r.stderr, /^UNKNOWN: .*: the report is not readable JSON \(ENOENT/m);
});

test('a report cut off mid-write: UNKNOWN (exit 2)', () => {
  const r = run([write('{"numPassedTests": 30, "numPend'), FLOOR]);
  expectExit(r, 2);
  assert.match(r.stderr, /^UNKNOWN: .*: the report is not readable JSON \(/m);
});

test('a report that is JSON null: UNKNOWN (exit 2)', () => {
  const r = run([write('null'), FLOOR]);
  expectExit(r, 2);
  assert.match(r.stderr, /: the report is not a JSON object\. /);
});

// ---------------------------------------------------------------------------
// Usage. A floor argument the script cannot use is refused (exit 2), never
// dropped: a dropped floor passes every run.
// ---------------------------------------------------------------------------

test('a floor of 0, or one that is not a whole number, is refused (exit 2)', () => {
  for (const value of ['0', '', 'abc', '1.5', '-3']) {
    const r = run([write(report({ passed: 30 })), `--min-passed=${value}`]);
    expectExit(r, 2);
    assert.ok(
      r.stderr.startsWith(
        `--min-passed takes a whole number of at least 1, not ${JSON.stringify(value)}\n`
      ),
      r.stderr
    );
  }
});

test('a misspelt option is refused, not ignored (exit 2)', () => {
  const r = run([write(report({ passed: 1 })), '--min-pased=30']);
  expectExit(r, 2);
  assert.match(r.stderr, /^unknown option "--min-pased=30"; the only option is --min-passed=<n>$/m);
});

test('the space-separated form is refused (exit 2)', () => {
  const r = run([write(report({ passed: 30 })), '--min-passed', '30']);
  expectExit(r, 2);
  assert.match(r.stderr, /^unknown option "--min-passed"; /m);
});

test('--min-passed given twice is refused (exit 2)', () => {
  const r = run([write(report({ passed: 30 })), FLOOR, '--min-passed=31']);
  expectExit(r, 2);
  assert.match(r.stderr, /^--min-passed is given more than once$/m);
});

test('two reports are refused (exit 2)', () => {
  const r = run([write(report({ passed: 30 })), write(report({ passed: 30 })), FLOOR]);
  expectExit(r, 2);
  assert.match(r.stderr, /^one report per run, not both /m);
});

test('the option may come before the report (exit 0)', () => {
  const r = run([FLOOR, write(report({ passed: 30 }))]);
  expectExit(r, 0);
  assert.match(r.stdout, /^--min-passed=30: the floor is met\.$/m);
});

// ---------------------------------------------------------------------------
// No flag: the behaviour from before the floor existed, which every
// `test:smoke` script still gets. No counter is read and no floor applies.
// ---------------------------------------------------------------------------

test('no flag, REQUIRE_CHROMIUM unset: a skip is reported, not failed (exit 0)', () => {
  const file = write(report({ passed: 1, pending: 1 }));
  const r = run([file]);
  expectExit(r, 0);
  assert.equal(
    r.stdout,
    `smoke run: 1 executed, 1 skipped (${file})\n` +
      '  skipped [skipped]: fixture is skipped 0 (/fixture/scene.test.ts)\n'
  );
  assert.equal(r.stderr, '');
});

test('no flag, REQUIRE_CHROMIUM=1: a skipped test fails (exit 1)', () => {
  const r = run([write(report({ passed: 1, pending: 1 }))], '1');
  expectExit(r, 1);
  assert.equal(
    r.stderr,
    'UI_BRIDGE_REQUIRE_CHROMIUM=1: this smoke run must execute every test and skip none ' +
      '(1 executed, 1 skipped).\n'
  );
});

test('no flag, REQUIRE_CHROMIUM=1: a todo test fails (exit 1)', () => {
  const r = run([write(report({ passed: 1, todo: 1 }))], '1');
  expectExit(r, 1);
  assert.match(r.stdout, /^ {2}skipped \[todo\]: fixture is todo 0 /m);
});

test('no flag, REQUIRE_CHROMIUM=1: a run that executed nothing fails (exit 1)', () => {
  const r = run([write(report())], '1');
  expectExit(r, 1);
  assert.match(r.stderr, /skip none \(0 executed, 0 skipped\)\.$/m);
});

test('no flag, REQUIRE_CHROMIUM=1: 2 executed passes, since no floor applies (exit 0)', () => {
  const file = write(report({ passed: 2 }));
  const r = run([file], '1');
  expectExit(r, 0);
  assert.equal(r.stdout, `smoke run: 2 executed, 0 skipped (${file})\n`);
  assert.equal(r.stderr, '');
});

test('no flag: a failed test is left to vitest exit status (exit 0)', () => {
  const r = run([write(report({ passed: 1, failed: 1 }))], '1');
  expectExit(r, 0);
  assert.match(r.stdout, /^smoke run: 2 executed, 0 skipped /m);
});

test('no flag: no counter is read, so a report with none of them passes (exit 0)', () => {
  const r = run([write(report({ passed: 1, omit: COUNTERS }))], '1');
  expectExit(r, 0);
  assert.equal(r.stderr, '');
});

test('no flag: a report that does not exist throws, as it always did (exit 1)', () => {
  const r = run([path.join(dir, 'no-such-report.json')]);
  expectExit(r, 1);
  assert.match(r.stderr, /ENOENT/);
  assert.doesNotMatch(r.stderr, /UNKNOWN/);
});

test('no report at all: a usage error (exit 2)', () => {
  const r = run([]);
  expectExit(r, 2);
  assert.match(r.stderr, /^usage: assert-no-skipped-tests\.mjs <vitest JSON report>/m);
});

if (failedCases) {
  console.error(`\n${failedCases} of ${failedCases + passedCases} test(s) failed.`);
  process.exit(1);
}
console.log(`\nassert-no-skipped-tests.test.mjs OK (${passedCases} passed)`);
