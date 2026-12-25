#!/usr/bin/env node
/**
 * The mutation checks: each proves that a suite can FAIL when the code it
 * guards is broken. `node scripts/mutation-check.mjs [mutant]`, where the
 * mutant is one of scripts/mutants.mjs's or oracle/mutants.json's and defaults
 * to `occluder-filter`:
 *
 * - `occluder-filter` (Scene Bridge `unit`): a nearer hit by another object no
 *   longer blocks the point. Must fail src/geometry/visibility.test.tsx's six
 *   occluder cases.
 * - `pointer-interceptor` (by hand): the pointer target reads every R3F
 *   receiver met through another object as outside the entity. Must fail
 *   src/geometry/pointer-target.test.tsx's case 18, whose first receiver is
 *   the entity's own group around a nested gpuDriven child.
 * - `pointer-interceptor-gpu-owned` (by hand): a receiver inside the entity
 *   counts as the entity's own even when it is drawn elsewhere. Must fail
 *   the same file's case 23, a nested gpuDriven child's own onClick.
 * - `pointer-interceptor-own-hit` (by hand): a hit on the entity's own object
 *   that R3F calls a handler for, in front of its surface, no longer ends the
 *   walk. Must fail the same file's case 22, an own handler-less hit-box
 *   whose chain reaches a shared handler.
 * - `readback-ablation` (Scene Bridge `smoke`): the readback's ablation render
 *   no longer hides the entity. Must fail src/readback.smoke.test.ts's S-2 and
 *   S-3 "drew in its region" cases, S-6's flicker case and S-7, on every leg.
 * - `readback-loss` (by hand): the readback no longer asks whether the context
 *   or device is lost, before its renders or after its reads (nor waits for a
 *   WebGPU device's loss after a failure). Must fail
 *   src/readback.smoke.test.ts's six `readback_unavailable` cases, two a leg.
 * - `readback-stability` (by hand): the readback's stability control always
 *   passes. Must fail src/readback.smoke.test.ts's S-6 flicker case, on every
 *   leg.
 * - `readback-read-order` (by hand): each read is issued a microtask after its
 *   render instead of right after it, so all three read the one target's last
 *   render. Must fail the same cases as `readback-ablation`, on every leg.
 *
 * Any other name is looked up in oracle/mutants.json, the scene oracle's bridge
 * mutants (`oracle-…`), each run against the oracle's own tests
 * (vitest.oracle.config.ts). A mutant there may declare in `survives` why no
 * oracle test can fail on it: this script still answers 1 for it.
 *
 * Each mutant's must-fail tests are listed by full name in scripts/mutants.mjs
 * (`kills`), exactly the tests it was measured to fail.
 *
 *   1. Find exactly one `MUTATION-SITE: <site>` line for each of the mutant's
 *      sites, holding the site's original expression exactly once and no
 *      mutant: no `MUTANT` marker, which every mutant's text carries (a
 *      mutant there was left by an interrupted run).
 *   2. Build (below); make the report directory, a fresh one under the OS
 *      temp directory (`os.tmpdir()`, so `TMPDIR` where set), never inside
 *      the package; then swap in the mutant at every site, and say so.
 *   3. Run the mutant's suite with `--reporter=json`, writing its report to
 *      that directory: the unit suite, or the real-Chromium smokes
 *      (vitest.smoke.config.ts) under `UI_BRIDGE_REQUIRE_CHROMIUM=1`, so a
 *      missing browser fails, never skips, or the scene oracle's tests
 *      (vitest.oracle.config.ts). A run still going after
 *      {@link RUN_TIMEOUT_MS} is ended (ENDING THE SUITE, below).
 *   4. Once the suite is over, in a `finally` block, check that every file
 *      the run wrote still holds its mutant. One that does not was changed
 *      by another writer during the run (an editor, a formatter, a checkout
 *      in a shared tree), so the suite may have run without the mutant, and
 *      the run is UNKNOWN. Then restore every file that no longer holds its
 *      original and check each restored file's sha256 against its
 *      original's. A file that holds its original, such as one the run never
 *      wrote because writing the mutant failed, is left as it is.
 *   5. Pass only when a test the mutant must fail failed: one in its required
 *      file whose full name is one of its `kills`
 *      (scripts/mutation-verdict.mjs). It names the tests it counted, each
 *      must-fail test that did not fail, and, separately, every other
 *      failure, which does not count: a flaky test the mutant never touches
 *      does not pass it.
 *
 * EXIT CODES. Every failure the script foresees exits with a code of its own
 * and says why in one line. Exit 1 is kept for a mutant that survived. When
 * several of the causes below hold, the first that applies decides: 4, then
 * 128 + n, then 3, and only then a verdict from the report.
 *
 *   0        killed: a test the mutant must fail failed.
 *   1        survived: at least one test the mutant must fail ran, and none
 *            of them failed.
 *   2        refused, with nothing mutated: a bad
 *            `UI_BRIDGE_SCENE_MUTATION_TIMEOUT_MS`; the script's own modules
 *            cannot be loaded, or one of the four names it takes from them is
 *            not exported, or is exported as another kind (`UI_BRIDGE` and
 *            `MUTANTS` are objects, `buildIfStale` and `mutationVerdict`
 *            functions); no such mutant; the mutant is not shaped as
 *            scripts/mutants.mjs defines one (an object with a known `suite`; a
 *            `sites` list of one or more sites, each with a non-empty `file`,
 *            `site`, `original` and `mutant`, whose mutant holds the `MUTANT`
 *            marker step 1 looks for; a non-empty `requiredFile`; and a `kills`
 *            list of one or more non-empty test names); a site's file cannot be
 *            read, or is not valid UTF-8; a site's line is missing, not unique,
 *            already holds a mutant, or does not hold its original expression
 *            exactly once; the build fails; or the report directory cannot be
 *            made.
 *   3        UNKNOWN: writing the mutant or starting the suite threw (a
 *            failed write names its file); a file the run wrote no longer
 *            held its mutant when the suite was over, so the suite may have
 *            run without it; the suite was still running at the timeout;
 *            vitest wrote no report;
 *            the report cannot be read as JSON, or is not shaped as vitest
 *            writes one; it has no `numFailedTests` counter or no
 *            `testResults`; or none of the tests the mutant must fail ran.
 *   4        a file could not be restored: it could not be written or read
 *            back, or its sha256 differs from its original's. Every other
 *            file is still restored; a file that still holds its original,
 *            such as one the run never wrote, is left as it is. When the run
 *            had failed first, that failure is said too.
 *   128 + n  signal n arrived while the source was mutated (SIGNALS, below);
 *            the source is restored. When the run had failed first, that
 *            failure is said too.
 *
 * Once the report directory is made, the script removes it before every exit
 * it makes itself; one it cannot remove is named on stderr, and the exit code
 * is still the one above. A signal that ends the script after the restore
 * (SIGNALS, below), or SIGKILL (NOT GUARANTEED, below), leaves it under the
 * temp directory.
 *
 * ENDING THE SUITE. On POSIX the suite (`npx vitest ...` and every process it
 * starts that stays in its process group) runs in a process group of its own,
 * whose id this script prints when the run starts. To end it, at the timeout
 * or on a held signal, the script sends SIGTERM to that whole group, then
 * SIGKILL to the group if any of it is left {@link KILL_GRACE_MS} later.
 * SIGTERM first lets vitest end its run and Playwright close its Chromium,
 * which Playwright starts in a group of its own that this script never
 * signals. Step 4 waits until the suite's first process (`npx`) has exited
 * and its group is empty. When the suite ends on its own and leaves a process
 * in its group, that process is ended the same way first. If the group still
 * is not empty {@link KILL_GRACE_MS} after the SIGKILL, the script says so and
 * restores anyway.
 *
 * SIGNALS. SIGINT, SIGTERM, SIGHUP and SIGQUIT received from the moment the
 * source is mutated until it is restored do not end the script there: the first
 * one ends the suite as above, step 4 restores and checks every mutated file,
 * and only then does the script exit, with 128 + that signal's number, unless a
 * file could not be restored (exit 4). This holds for a signal sent to this
 * process alone as for one sent to its process group (Ctrl-C in a terminal, a
 * CI runner cancelling the step). The suite, in a group and session of its own,
 * receives neither; it receives only the SIGTERM this script sends. Once the
 * source is restored, the four signals act as usual again.
 *
 * NOT GUARANTEED. SIGKILL cannot be caught: a script killed that way leaves the
 * mutant in place, its report directory under the temp directory, and its suite
 * running in the suite's own group until the suite ends by itself
 * (`kill -TERM -<group>` ends it now). The next run refuses at step 1, which
 * finds the mutant's `MUTANT` marker, until the source is restored
 * (`git checkout -- <file>`). Nothing stops another writer from editing a
 * mutated file during the run. An edit still in place when the suite is over
 * makes the run UNKNOWN (exit 3, unless a file cannot be restored or a held
 * signal ended the run first). The restore leaves a file holding its original
 * as it is. Before writing the original over any other edit, it copies the
 * edit's bytes beside the file, as `<file>.mutation-check-<pid>.edited` (or
 * `<file>.mutation-check-<pid>-<n>.edited` when that name is taken), and names
 * the copy, saying too when the copy still holds a mutated line: moving such a
 * copy back reinstalls the mutant. When no copy can be made, the MUTANT GONE
 * line says why, and the restore writes over the edit all the same. A file it
 * cannot restore is named in a RESTORE FAILED line (exit 4). An edit undone
 * before the suite is over goes unseen. A process the suite starts in another
 * group (Chromium) is ended by whatever started it, not by this script. On
 * Windows there are no process groups: the timeout and a held signal end only
 * `npx`, and what it started may outlive the script.
 *
 * TEST-ONLY SEAM. `UI_BRIDGE_SCENE_MUTATION_TIMEOUT_MS`, a positive whole
 * number of milliseconds, replaces {@link RUN_TIMEOUT_MS}'s ten minutes. Only
 * src/mutation-check.test.ts sets it, to reach the timeout in a second or
 * two; any other value refuses (exit 2).
 *
 * Before mutating, this package and core are built from the UNMUTATED source
 * (test-support/build-if-stale.mjs), and the unit run is told
 * (`UI_BRIDGE_SCENE_MUTANT_RUN=1`) not to rebuild this package, so the mutant
 * never reaches `dist/`. The smokes bundle their page from source, so there
 * the mutant reaches the page under test and nothing else.
 */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  closeSync,
  existsSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { constants, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const PACKAGE_DIR = dirname(dirname(fileURLToPath(import.meta.url)));
const LOG = '[mutation-check]';
/**
 * How long the mutant's suite may run: ten minutes (the smokes take about one,
 * the unit suite less), unless the test-only seam in the header replaces it.
 */
const RUN_TIMEOUT_MS = runTimeoutMs(process.env.UI_BRIDGE_SCENE_MUTATION_TIMEOUT_MS);
/**
 * How long the suite's process group has to end after SIGTERM before it is
 * sent SIGKILL, and then how long step 4 waits for it to empty after SIGKILL.
 */
const KILL_GRACE_MS = 10_000;
/** How often the suite's process group is looked at while it ends. */
const GROUP_POLL_MS = 50;
/** Whether the suite runs in a process group of its own: everywhere but Windows. */
const GROUPS = process.platform !== 'win32';
/** The signals that, while the source is mutated, are held until it is restored. */
const HELD_SIGNALS = /** @type {const} */ (['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGQUIT']);

/** The vitest arguments and environment of each suite. */
const SUITES = {
  unit: { args: [], env: { UI_BRIDGE_SCENE_MUTANT_RUN: '1' } },
  smoke: {
    args: ['--config=vitest.smoke.config.ts', 'smoke'],
    env: { UI_BRIDGE_REQUIRE_CHROMIUM: '1' },
  },
  // Under UI_BRIDGE_SCENE_MUTANT_RUN the config collects only the tests that
  // mount the real bridge: no bridge mutant can fail the others.
  oracle: {
    args: ['--config=vitest.oracle.config.ts'],
    env: { UI_BRIDGE_SCENE_MUTANT_RUN: '1' },
  },
};

/** The scene oracle's bridge mutants, shaped as scripts/mutants.mjs's are. */
const ORACLE_MUTANTS = 'oracle/mutants.json';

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
/** @param {unknown} error */
const reason = (error) => (error instanceof Error ? error.message : String(error));
const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Say `message` and exit with `code`.
 * @returns {never}
 */
function fail(code, message) {
  console.error(`${LOG} ${message}`);
  process.exit(code);
}

// The check's own modules, loaded here rather than imported, so that one that
// is missing or throws while it loads is refused like any other failure to set
// up (exit 2), never ended by Node's own exit 1, the survivor's code.
const [buildModule, mutantsModule, verdictModule] = await Promise.all([
  import('../../../test-support/build-if-stale.mjs'),
  import('./mutants.mjs'),
  import('./mutation-verdict.mjs'),
]).catch((error) =>
  fail(2, `cannot load the check's own modules, so nothing was mutated: ${reason(error)}`)
);
// import() never checks that a module exports a name, as a static import does
// when it links: a missing export would read `undefined`. Refuse a name its
// module does not export, or exports as another kind than this script uses,
// before anything is read. Each module is named from the repository's root.
const EXPORTS = /** @type {const} */ ([
  [buildModule, 'test-support/build-if-stale.mjs', 'UI_BRIDGE', 'object'],
  [buildModule, 'test-support/build-if-stale.mjs', 'buildIfStale', 'function'],
  [mutantsModule, 'packages/ui-bridge-scene/scripts/mutants.mjs', 'MUTANTS', 'object'],
  [
    verdictModule,
    'packages/ui-bridge-scene/scripts/mutation-verdict.mjs',
    'mutationVerdict',
    'function',
  ],
]);
/** `word` with its indefinite article. */
const withArticle = (word) => `${/^[aeiou]/.test(word) ? 'an' : 'a'} ${word}`;
/** What `value` is, as a refusal names it: `null`, `undefined`, or its type with its article. */
const kindOf = (value) =>
  value === null || value === undefined ? String(value) : withArticle(typeof value);
const problems = EXPORTS.flatMap(([module, path, key, kind]) => {
  // A module namespace has an own string-keyed property for each name it
  // exports, and no other.
  if (!Object.hasOwn(module, key)) return [`${path} does not export ${key}`];
  const value = module[key];
  if (typeof value === kind && value !== null) return [];
  return [`${path} exports ${key} as ${kindOf(value)}, not ${withArticle(kind)}`];
});
if (problems.length > 0) {
  fail(2, `the check's own modules cannot be used, so nothing was mutated: ${problems.join('; ')}`);
}
const { UI_BRIDGE, buildIfStale } = buildModule;
const { MUTANTS } = mutantsModule;
const { mutationVerdict } = verdictModule;

/** {@link RUN_TIMEOUT_MS} from the test-only seam's value, `undefined` when it is not set. */
function runTimeoutMs(seam) {
  if (seam === undefined) return 10 * 60_000;
  if (!/^[1-9]\d*$/.test(seam)) {
    fail(
      2,
      `UI_BRIDGE_SCENE_MUTATION_TIMEOUT_MS must be a positive whole number of ms, not "${seam}"`
    );
  }
  return Number(seam);
}

/** Whether a process of group `pgid` is left. A zombie not yet reaped counts. */
function groupAlive(pgid) {
  try {
    process.kill(-pgid, 0);
    return true;
  } catch (error) {
    // ESRCH: none is left. EPERM: one is, though not this user's to signal.
    return /** @type {NodeJS.ErrnoException} */ (error).code === 'EPERM';
  }
}

/**
 * Wait until group `pgid` has no process left or `deadline` (ms since the
 * epoch) passes; whether it emptied.
 */
async function groupEmptied(pgid, deadline) {
  while (groupAlive(pgid)) {
    if (Date.now() >= deadline) return false;
    await new Promise((resolve) => setTimeout(resolve, GROUP_POLL_MS));
  }
  return true;
}

/** Send `signal` to the suite: its whole process group, or on Windows `npx` alone. */
function signalSuite(child, signal) {
  if (child.pid === undefined) return;
  try {
    if (GROUPS) process.kill(-child.pid, signal);
    else child.kill(signal);
  } catch {
    // The group is gone already.
  }
}

/**
 * Set while the suite runs: ends it (SIGTERM, then SIGKILL after the grace).
 * @type {(() => void) | null}
 */
let endSuite = null;

/**
 * Run `npx <args>` as the suite and wait until it is over: `npx` exited and,
 * on POSIX, its process group empty (ENDING THE SUITE, in the header).
 * @param {string[]} args
 * @param {NodeJS.ProcessEnv} env
 */
async function runSuite(args, env) {
  const child = spawn('npx', args, {
    cwd: PACKAGE_DIR,
    stdio: ['ignore', 'ignore', 'inherit'],
    env,
    shell: !GROUPS,
    // A process group (and session) of its own, so the whole suite can be ended.
    detached: GROUPS,
  });
  /** @type {Error | null} */
  let error = null;
  // A child that could not be spawned emits 'error', then 'close'.
  child.on('error', (e) => {
    error = e;
  });
  const closed = new Promise((resolve) => {
    child.on('close', (code, signal) => resolve({ code, signal }));
  });
  if (child.pid !== undefined) {
    console.log(`${LOG} the suite runs in process group ${GROUPS ? child.pid : '(none: Windows)'}`);
  }

  let timedOut = false;
  /** When SIGTERM was sent to the suite, in ms since the epoch, or null. */
  let terminatedAt = null;
  /** @type {NodeJS.Timeout | undefined} */
  let killTimer;
  const terminate = () => {
    if (terminatedAt !== null) return;
    terminatedAt = Date.now();
    signalSuite(child, 'SIGTERM');
    killTimer = setTimeout(() => signalSuite(child, 'SIGKILL'), KILL_GRACE_MS);
  };
  const timer = setTimeout(() => {
    timedOut = true;
    console.error(`${LOG} the suite is still running after ${RUN_TIMEOUT_MS} ms: ending it`);
    terminate();
  }, RUN_TIMEOUT_MS);
  endSuite = terminate;

  const { code, signal } = await closed;
  clearTimeout(timer);
  let leftover = false;
  if (GROUPS && child.pid !== undefined && groupAlive(child.pid)) {
    // `npx` is gone, but not all it started in its group: end the rest too.
    terminate();
    if (!(await groupEmptied(child.pid, /** @type {number} */ (terminatedAt) + KILL_GRACE_MS))) {
      signalSuite(child, 'SIGKILL');
      leftover = !(await groupEmptied(child.pid, Date.now() + KILL_GRACE_MS));
    }
  }
  clearTimeout(killTimer);
  endSuite = null;
  if (leftover) {
    console.error(
      `${LOG} the suite's process group ${child.pid} is not empty ${KILL_GRACE_MS} ms after SIGKILL; restoring anyway`
    );
  }
  return { code, signal, error, timedOut };
}

/**
 * The marker every mutant's text carries. Step 1 refuses a site whose line holds
 * it: a mutant left there by a run that was killed.
 */
const MUTANT_MARK = 'MUTANT';

/**
 * Why `mutant` is not shaped as scripts/mutants.mjs defines one (mutants.d.mts),
 * or null when it is: everything this script and mutationVerdict read of it.
 */
function shapeProblem(mutant) {
  /** Why `value` is not a non-empty string, or null when it is one. */
  const notText = (value) => {
    if (value === undefined) return 'is missing';
    return typeof value === 'string' && value !== '' ? null : 'is not a non-empty string';
  };
  if (typeof mutant !== 'object' || mutant === null) return 'it is not an object';
  // hasOwn turns its key into a string, so ['unit'] would pass it alone.
  if (typeof mutant.suite !== 'string' || !Object.hasOwn(SUITES, mutant.suite)) {
    return `its suite is not one of ${Object.keys(SUITES).join(', ')}`;
  }
  if (!Array.isArray(mutant.sites)) return 'its sites are not a list';
  if (mutant.sites.length === 0) return 'its sites list is empty';
  for (const [i, site] of mutant.sites.entries()) {
    if (typeof site !== 'object' || site === null) return `its site ${i + 1} is not an object`;
    for (const key of ['file', 'site', 'original', 'mutant']) {
      const why = notText(site[key]);
      if (why !== null) return `its site ${i + 1}'s ${key} ${why}`;
    }
    if (!site.mutant.includes(MUTANT_MARK)) {
      return `its site ${i + 1}'s mutant does not hold the ${MUTANT_MARK} marker step 1 looks for`;
    }
  }
  const required = notText(mutant.requiredFile);
  if (required !== null) return `its requiredFile ${required}`;
  if (!Array.isArray(mutant.kills)) return 'its kills are not a list';
  if (mutant.kills.length === 0) return 'its kills list is empty';
  for (const [i, kill] of mutant.kills.entries()) {
    const why = notText(kill);
    if (why !== null) return `its kill ${i + 1} ${why}`;
  }
  return null;
}

/** `name` in {@link ORACLE_MUTANTS}, read only when scripts/mutants.mjs has no such mutant. */
function oracleMutant(name) {
  const missing = `no mutant "${name}"; one of: ${Object.keys(MUTANTS).join(', ')}`;
  let mutants;
  try {
    mutants = JSON.parse(readFileSync(join(PACKAGE_DIR, ORACLE_MUTANTS), 'utf8'));
  } catch (error) {
    fail(2, `${missing} (and ${ORACLE_MUTANTS} cannot be read: ${reason(error)})`);
  }
  if (typeof mutants !== 'object' || mutants === null || Array.isArray(mutants)) {
    const held = Array.isArray(mutants) ? 'a list' : kindOf(mutants);
    fail(2, `${ORACLE_MUTANTS} holds ${held}, not an object, so nothing was mutated`);
  }
  if (!Object.hasOwn(mutants, name)) {
    fail(2, [missing, ...Object.keys(mutants)].join(', '));
  }
  return mutants[name];
}

const name = process.argv[2] ?? 'occluder-filter';
const mutant = Object.hasOwn(MUTANTS, name) ? MUTANTS[name] : oracleMutant(name);
const problem = shapeProblem(mutant);
if (problem !== null) {
  fail(
    2,
    `mutant "${name}" is not shaped as scripts/mutants.mjs defines one, so nothing was mutated: ${problem}`
  );
}
const suite = SUITES[mutant.suite];

// 1. The sites, all found before anything changes.
/**
 * Decodes a site's file. Bytes that are not UTF-8 throw rather than becoming
 * U+FFFD, and a BOM is kept in the text, so the text written back is the
 * file's bytes.
 */
const UTF8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
/** The code of the error `UTF8` throws on bytes that are not UTF-8. */
const INVALID_UTF8 = 'ERR_ENCODING_INVALID_ENCODED_DATA';
/** @type {Map<string, { original: string, sha: string, lines: string[] }>} */
const files = new Map();
/**
 * Each site's mutated line, said once its file is written.
 * @type {{ file: string, line: number, text: string }[]}
 */
const mutated = [];
for (const { file } of mutant.sites) {
  if (files.has(file)) continue;
  /** @type {string} */
  let original;
  /** @type {Buffer} */
  let bytes;
  try {
    bytes = readFileSync(join(PACKAGE_DIR, file));
  } catch (error) {
    fail(2, `cannot read ${file}, so nothing was mutated: ${reason(error)}`);
  }
  // Every hash the restore compares is of the file's bytes, and only bytes
  // that are valid UTF-8 survive being read as text and written back.
  try {
    original = UTF8.decode(bytes);
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error)?.code === INVALID_UTF8) {
      fail(2, `${file} is not valid UTF-8, so nothing was mutated`);
    }
    fail(2, `cannot decode ${file}, so nothing was mutated: ${reason(error)}`);
  }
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
  if (lines[at].includes(MUTANT_MARK)) {
    fail(2, `${file}:${at + 1} already holds a mutant (an interrupted run?); restore it first`);
  }
  if (lines[at].split(original).length !== 2) {
    fail(2, `${file}:${at + 1} does not hold the original expression "${original}" exactly once`);
  }
  lines[at] = lines[at].replace(original, swap);
  mutated.push({ file, line: at + 1, text: lines[at].trim() });
}

// Build from the unmutated source before anything changes.
try {
  await buildIfStale([UI_BRIDGE, SCENE]);
} catch (error) {
  fail(2, `the build before the mutation failed, so nothing was mutated: ${reason(error)}`);
}

// From the mutation until the restore is done, these signals end the suite,
// not the script (SIGNALS, in the header). The event loop runs throughout the
// suite's run, so a handler runs as its signal arrives.
/** @type {NodeJS.Signals | null} */
let interrupted = null;
/** @param {NodeJS.Signals} signal */
const hold = (signal) => {
  interrupted ??= signal;
  console.error(`${LOG} ${signal}: ending the suite, then restoring the source before exiting`);
  endSuite?.();
};
for (const signal of HELD_SIGNALS) process.on(signal, hold);

// 2-4. Mutate, run, restore.
/** @type {string} */
let reportDir;
try {
  reportDir = mkdtempSync(join(tmpdir(), 'ui-bridge-scene-mutation-'));
} catch (error) {
  fail(
    2,
    `cannot make the report directory under ${tmpdir()}, so nothing was mutated: ${reason(error)}`
  );
}
const reportPath = join(reportDir, 'report.json');
/**
 * Remove the report directory. One that cannot be removed is named, and never
 * changes the exit code.
 */
function removeReportDir() {
  try {
    rmSync(reportDir, { recursive: true, force: true, maxRetries: 3 });
  } catch (error) {
    console.error(`${LOG} could not remove the report directory ${reportDir}: ${reason(error)}`);
  }
}
/**
 * Say `message` when given, remove the report directory, and exit with `code`.
 * @returns {never}
 */
function finish(code, message) {
  if (message !== undefined) console.error(`${LOG} ${message}`);
  removeReportDir();
  process.exit(code);
}
/** How many names `keepEdit` tries before it gives up on keeping an edit. */
const KEEP_TRIES = 100;
/**
 * Copy another writer's edit of a mutated file beside it, never over an
 * existing file, since the restore writes the original over the edit.
 * @param {string} path the mutated file
 * @param {string} file its path in the package, as the sites name it
 * @param {Buffer} bytes what the file held
 * @returns {string} the clause the MUTANT GONE line ends with
 */
function keepEdit(path, file, bytes) {
  const text = bytes.toString('utf8');
  const mutant = mutated.some((site) => site.file === file && text.includes(site.text))
    ? ' (it still holds a mutated line)'
    : '';
  let last = null;
  for (let n = 0; n < KEEP_TRIES; n += 1) {
    const kept = `${path}.mutation-check-${process.pid}${n === 0 ? '' : `-${n}`}.edited`;
    /** @type {number} */
    let fd;
    try {
      fd = openSync(kept, 'wx');
    } catch (error) {
      // An open that failed made no file, so there is nothing to remove.
      last = error;
      if (/** @type {NodeJS.ErrnoException} */ (error)?.code === 'EEXIST') continue;
      break;
    }
    try {
      try {
        writeFileSync(fd, bytes);
      } finally {
        closeSync(fd);
      }
      return `kept it as ${kept}${mutant}`;
    } catch (error) {
      // A write that failed after this open (ENOSPC, EIO) left part of the
      // edit under the name, in a file only this call made.
      last = error;
      try {
        unlinkSync(kept);
      } catch {
        // Not removable: the line below still says why the copy failed.
      }
      break;
    }
  }
  return `it could not be kept, so the restore writes over it: ${reason(last)}`;
}
let run = null;
let thrown = null;
let restoreFailed = false;
/** The sha256 of the mutant written to each file, by file. */
const written = new Map();
/** The written files that no longer held their mutant when the suite was over. */
const lost = [];
try {
  for (const [file, { lines }] of files) {
    const content = lines.join('\n');
    try {
      writeFileSync(join(PACKAGE_DIR, file), content);
    } catch (error) {
      // Node names the path only when the open fails, not a write that fails
      // part-way (EFBIG, ENOSPC), so name the file here.
      throw new Error(`writing the mutant to ${file} failed: ${reason(error)}`, { cause: error });
    }
    written.set(file, sha256(content));
    for (const site of mutated) {
      if (site.file === file) console.log(`${LOG} mutated ${file}:${site.line}: ${site.text}`);
    }
  }
  console.log(`${LOG} running the ${mutant.suite} suite under the ${name} mutant`);
  run = await runSuite(
    ['vitest', 'run', ...suite.args, '--reporter=json', `--outputFile.json=${reportPath}`],
    { ...process.env, ...suite.env }
  );
} catch (error) {
  thrown = error;
} finally {
  for (const [file, { original, sha }] of files) {
    const path = join(PACKAGE_DIR, file);
    /** @type {string | null} */
    let held = null;
    /** @type {Buffer | null} */
    let bytes = null;
    try {
      // Bytes, not text: an edit that is not valid UTF-8 is kept as it is.
      bytes = readFileSync(path);
      held = sha256(bytes);
    } catch {
      // Rewritten below, which says why it cannot be.
    }
    // A file the run wrote that no longer holds its mutant was changed by
    // another writer during the run, so the suite may have run without the
    // mutant: the run is UNKNOWN, whatever the report says (step 4).
    const mutantSha = written.get(file);
    if (mutantSha !== undefined && held !== mutantSha) {
      let now = `held its original again (sha256 ${sha})`;
      if (held === null) now = 'could not be read';
      if (bytes !== null && held !== sha) {
        now = `held neither its mutant nor its original (sha256 ${held}); ${keepEdit(path, file, bytes)}`;
      }
      console.error(`${LOG} MUTANT GONE: ${path} ${now}`);
      lost.push(path);
    }
    // A file that holds its original is left as it is. One the run never
    // wrote, because writing the mutant failed, could only fail to be
    // rewritten as that write did, and hide why the run failed.
    if (held === sha) {
      if (mutantSha === undefined) console.log(`${LOG} unchanged ${path} (sha256 ${sha})`);
      continue;
    }
    // One file that cannot be written or read back must not keep the others
    // from being restored, nor end the script with a code of its own.
    /** @type {string | null} */
    let restoredSha = null;
    /** @type {string | null} */
    let failure = null;
    try {
      writeFileSync(path, original);
      restoredSha = sha256(readFileSync(path));
    } catch (error) {
      failure = reason(error);
    }
    if (restoredSha !== sha) {
      console.error(
        `${LOG} RESTORE FAILED: ${path} ${failure ?? `sha256 ${restoredSha} != original ${sha}`}`
      );
      restoreFailed = true;
    } else {
      console.log(`${LOG} restored ${path} (sha256 ${sha})`);
    }
  }
}
if (restoreFailed) {
  finish(
    4,
    thrown === null ? undefined : `before the restore, the run had failed: ${reason(thrown)}`
  );
}

// A signal received during the restore runs its handler in the event loop's
// next poll phase: let one pass (between two check phases), then stop holding.
await new Promise((resolve) => setImmediate(resolve));
await new Promise((resolve) => setImmediate(resolve));
for (const signal of HELD_SIGNALS) process.off(signal, hold);
if (interrupted !== null) {
  const failed = thrown === null ? '' : `; before that, the run had failed: ${reason(thrown)}`;
  finish(
    128 + constants.signals[interrupted],
    `interrupted by ${interrupted}; the source is restored${failed}`
  );
}
if (thrown !== null) finish(3, `UNKNOWN: the run failed: ${reason(thrown)}`);
if (lost.length > 0) {
  finish(
    3,
    `UNKNOWN: ${lost.join(', ')} no longer held the mutant when the suite was over, so the suite may have run without it`
  );
}

// 5. The verdict, from the report only.
if (run.timedOut) {
  finish(
    3,
    `UNKNOWN: the ${mutant.suite} suite was still running after ${RUN_TIMEOUT_MS / 1000} s, and was ended`
  );
}
if (!existsSync(reportPath)) {
  const exit = run.code ?? run.signal ?? 'none';
  finish(3, `UNKNOWN: vitest wrote no report (exit ${exit}${run.error ? `, ${run.error}` : ''})`);
}
let report;
try {
  report = JSON.parse(readFileSync(reportPath, 'utf8'));
} catch (error) {
  finish(3, `UNKNOWN: the report cannot be read as JSON (${reason(error)})`);
}
/** @type {ReturnType<typeof mutationVerdict>} */
let verdict;
try {
  // vitest names each file with forward slashes, on Windows too.
  verdict = mutationVerdict(report, PACKAGE_DIR.replaceAll('\\', '/'), mutant);
} catch (error) {
  finish(3, `UNKNOWN: the report is not shaped as vitest writes one (${reason(error)})`);
}
console.log(`${LOG} ${name}: ${verdict.message}`);
for (const test of verdict.counted) console.log(`  - counted: ${test}`);
for (const test of verdict.missed) console.log(`  - must fail, did not: ${test}`);
for (const test of verdict.other)
  console.log(`  - not counted (not a test this mutant must fail): ${test}`);
finish(verdict.code);
