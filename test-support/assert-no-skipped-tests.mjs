#!/usr/bin/env node
/**
 * Judge a vitest JSON report: fail a smoke run that SKIPPED anything when
 * UI_BRIDGE_REQUIRE_CHROMIUM=1, and, given --min-passed=<n>, fail any run that
 * passed fewer than n tests or left one pending, todo or failed.
 *
 * Usage: node assert-no-skipped-tests.mjs <vitest JSON report> [--min-passed=<n>]
 *
 * Each package's `test:smoke` writes a vitest JSON report and then runs this.
 * chromium-gate.mjs makes a missing Chromium fail loudly, but a smoke that
 * skips on some OTHER condition would still pass silently. This closes that:
 * under UI_BRIDGE_REQUIRE_CHROMIUM=1 (which only ci.yml's browser-smokes job
 * and scene-bridge.yml's `smoke` job set), any skipped, pending or todo test
 * -- or a run that executed none -- fails the step, naming each test. Without
 * it this rule only reports, so a `test:smoke` with no floor (core's,
 * headless's, wrapper's) still passes a local run on a box without Chromium by
 * skipping. A package whose `test:smoke` carries a floor (--min-passed, below)
 * fails a run in which its smokes skipped. The scene package's does, so on such
 * a box its `test:smoke`, and the root `npm run test:smoke` that runs it, fail.
 *
 * --min-passed=<n> adds a FLOOR, enforced whatever UI_BRIDGE_REQUIRE_CHROMIUM
 * says: scene-bridge.yml's `unit` job holds the scene package's suite to
 * --min-passed=30 (plan 2026-12-05-ui-bridge-scene-adapter-for-webgl-worlds,
 * "Test layout"), and the scene package's own `test:smoke` holds its smokes to
 * --min-passed=140, wherever it runs. The floor reads the four counters vitest's JSON reporter
 * writes at the top level -- numPassedTests, numPendingTests (which counts the
 * skipped tests), numTodoTests and numFailedTests -- and passes only when at
 * least n passed and the other three are 0. It also refuses a test whose own
 * status is skipped, pending or todo, so a reporter that stopped counting a
 * skip as pending could not pass a skipping run. A counter that is missing or
 * is not a count makes the floor UNKNOWN, exit 2, never a pass: a floor that
 * cannot be read has not been met.
 *
 * Without --min-passed the script judges a report as it did before the flag
 * existed: no counter is read, and an unreadable report still throws. Only its
 * arguments are stricter: an unknown option or a second report is a usage
 * error, where both used to be ignored. Its self-test,
 * assert-no-skipped-tests.test.mjs beside it, pins both modes.
 *
 * Exit: 0 passed; 1 a rule failed (or, without --min-passed, the report could
 * not be read); 2 a usage error, or under --min-passed an UNKNOWN floor (the
 * report, or one of its four counters, could not be read).
 */
import { readFileSync } from 'node:fs';

const USAGE = 'usage: assert-no-skipped-tests.mjs <vitest JSON report> [--min-passed=<n>]';
const MIN_PASSED = '--min-passed=';
/** The top-level vitest counters the floor reads, in the order it reports them. */
const FLOOR_COUNTERS = ['numPassedTests', 'numPendingTests', 'numTodoTests', 'numFailedTests'];

function usageError(why) {
  console.error(`${why}\n${USAGE}`);
  process.exit(2);
}

let file;
let minPassed; // undefined: no floor, and the judgement from before the flag existed
for (const arg of process.argv.slice(2)) {
  if (arg.startsWith(MIN_PASSED)) {
    const value = arg.slice(MIN_PASSED.length);
    // A floor of 0 would pass a run that executed nothing: the one outcome a
    // floor exists to refuse.
    if (!/^[1-9][0-9]*$/.test(value)) {
      usageError(`--min-passed takes a whole number of at least 1, not ${JSON.stringify(value)}`);
    }
    if (minPassed !== undefined) usageError('--min-passed is given more than once');
    minPassed = Number(value);
  } else if (arg.startsWith('--')) {
    // Refused rather than ignored: a misspelt --min-passed would otherwise drop
    // the floor, and every run would pass it.
    usageError(`unknown option ${JSON.stringify(arg)}; the only option is --min-passed=<n>`);
  } else if (file === undefined) {
    file = arg;
  } else {
    usageError(`one report per run, not both ${JSON.stringify(file)} and ${JSON.stringify(arg)}`);
  }
}
if (!file) usageError('no report given');

/** The floor cannot be read: say so and exit 2, never report it met. */
function unknown(why) {
  console.error(
    `UNKNOWN: the --min-passed=${minPassed} floor cannot be read from ${file}: ${why}. ` +
      `An unreadable floor is not a met one.`
  );
  process.exit(2);
}

let report;
try {
  report = JSON.parse(readFileSync(file, 'utf8'));
} catch (error) {
  if (minPassed === undefined) throw error;
  unknown(`the report is not readable JSON (${error.message})`);
}
if (minPassed !== undefined && (typeof report !== 'object' || report === null)) {
  unknown('the report is not a JSON object');
}

const results = (report.testResults ?? []).flatMap((f) =>
  (f.assertionResults ?? []).map((a) => ({
    file: f.name,
    title: a.fullName ?? a.title,
    status: a.status,
  }))
);
const ran = results.filter((r) => r.status === 'passed' || r.status === 'failed');
const skipped = results.filter((r) => r.status !== 'passed' && r.status !== 'failed');
const required = process.env.UI_BRIDGE_REQUIRE_CHROMIUM === '1';
// Flag-less callers are all `test:smoke` scripts, and keep their label.
const label = minPassed === undefined ? 'smoke run' : 'run';
console.log(`${label}: ${ran.length} executed, ${skipped.length} skipped (${file})`);
for (const s of skipped) console.log(`  skipped [${s.status}]: ${s.title} (${s.file})`);
if (required && (skipped.length > 0 || ran.length === 0)) {
  console.error(
    `UI_BRIDGE_REQUIRE_CHROMIUM=1: this smoke run must execute every test and skip none ` +
      `(${ran.length} executed, ${skipped.length} skipped).`
  );
  process.exit(1);
}

if (minPassed !== undefined) {
  // The floor. Flag-less runs never reach it, and end here as they always did.
  const isCount = (value) => Number.isInteger(value) && value >= 0;
  const unreadable = FLOOR_COUNTERS.filter((name) => !isCount(report[name]));
  if (unreadable.length > 0) {
    unknown(
      unreadable
        .map((name) =>
          report[name] === undefined
            ? `${name} is missing`
            : `${name} is ${JSON.stringify(report[name])}, not a count`
        )
        .join('; ')
    );
  }
  const [passed, pending, todo, failed] = FLOOR_COUNTERS.map((name) => report[name]);
  console.log(
    `floor: ${passed} passed, ${pending} pending, ${todo} todo, ${failed} failed ` +
      `(needs at least ${minPassed} passed, and 0 pending, todo and failed)`
  );
  const breaches = [];
  if (passed < minPassed) breaches.push(`${passed} passed, fewer than ${minPassed}`);
  if (pending > 0) breaches.push(`${pending} pending`);
  if (todo > 0) breaches.push(`${todo} todo`);
  if (failed > 0) breaches.push(`${failed} failed`);
  if (skipped.length > 0) {
    breaches.push(`${skipped.length} skipped by their own status, listed above`);
  }
  if (breaches.length > 0) {
    console.error(`--min-passed=${minPassed}: the floor is not met: ${breaches.join('; ')}.`);
    process.exit(1);
  }
  console.log(`--min-passed=${minPassed}: the floor is met.`);
}
