// @vitest-environment node
/**
 * The mutation check ends the suite it runs, and restores the source it
 * mutated, whatever ends the run (scripts/mutation-check.mjs, its header's
 * ENDING THE SUITE and SIGNALS): a signal to its process group or to it alone,
 * its timeout, or the suite ending by itself. The source is restored and
 * sha-checked only once the suite's whole process group is gone, and the script
 * exits 128 + the signal's number, or 3 (UNKNOWN) when no report came. It reads
 * the verdict from the report alone (0 killed, 1 survived, 3 for a report not
 * shaped as vitest writes one), whether or not the report directory can be
 * removed afterwards; restores every file it can when one cannot be restored
 * (exit 4); reads a mutant it cannot write UNKNOWN (exit 3), leaving a file
 * that still holds its original as it is; reads a run in which something else
 * changed a mutated file UNKNOWN (exit 3), whatever its report says; and
 * refuses a failure to set up, before mutating anything, with exit 2 (EXIT
 * CODES, in its header): among them a module of its own that does not export a
 * name the script takes from it, or exports it as something else, and a mutant
 * not shaped as scripts/mutants.mjs defines one, one without the `MUTANT`
 * marker included. A mutated line is said only once its file holds the mutant,
 * so no refusal (exit 2) names one.
 *
 * It runs against a COPY of the script and of the one source file the
 * `occluder-filter` mutant swaps, in a temporary tree, so it never mutates
 * this package's source while the rest of the unit suite reads it. The copy
 * is made un-mutated: the unit suite is also what that mutant's own check
 * runs, and there this package's file holds the mutant.
 *
 * In the tree:
 * - the build the script runs before mutating is a stub that, as
 *   test-support/build-if-stale.mjs does, runs a child process and resolves
 *   from its 'exit' event (or, under FAKE_BUILD_FAIL, rejects from it). A
 *   signal that arrived after a build resolved that way once went unseen: the
 *   run exited 3, not 130;
 * - the suite is a fake `npx`, first on the PATH the test hands the script.
 *   It records its pid, starts a grandchild in its own process group (one
 *   node process that writes a file a while later unless it is ended),
 *   records the report path it was given, snapshots the mutated source, says
 *   it has started, then sleeps. Asked to, it first snapshots another
 *   source file, overwrites or deletes the mutated source, writes a given
 *   report, locks the report's directory (mode 0555), or replaces a source
 *   file with a directory, which no restore can write;
 * - TMPDIR is a directory inside the tree, so the script's report directory
 *   lands where the test sees it and where the test's own cleanup removes it,
 *   whatever ends the run, a SIGKILL included;
 * - the tree's root is its real path. Node runs the script from its real
 *   path, and the script reads every path from where it finds itself, so a
 *   temporary directory reached through a symlink (macOS's /var) would give
 *   the test and the script two different names for one file.
 *
 * POSIX only: Windows has neither process groups nor these signals. The unit
 * floor runs on Linux (scene-bridge.yml), where this never skips. The cases
 * that lock the report directory and make a source file read-only need a user
 * that a mode binds: root ignores it, and there those cases fail rather than
 * passing without what they pin. Every CI lane runs as an ordinary user.
 */
import { spawn, spawnSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { constants, tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { MUTANTS } from '../scripts/mutants.mjs';

const PACKAGE_DIR = dirname(dirname(fileURLToPath(import.meta.url)));
/** The file the `occluder-filter` mutant swaps a line of. */
const SOURCE = 'src/geometry/visibility.ts';
/** Bytes that are not UTF-8: decoded and encoded again, they would change. */
const NOT_UTF8 = Buffer.from([0xff, 0xfe, 0x0a]);
/** The test-only seam that shortens the script's timeout (its header). */
const TIMEOUT_SEAM = 'UI_BRIDGE_SCENE_MUTATION_TIMEOUT_MS';
/** How long after it starts the fake suite's grandchild writes, unless it is ended. */
const LATE_MS = 2500;
/** The signals that end a vitest worker mid-test, before its afterEach can run. */
const ENDING_SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGQUIT'] as const;
/** How the script begins the line that says a site's file now holds the mutant. */
const MUTATED = '[mutation-check] mutated ';

interface Tree {
  root: string;
  pkg: string;
  /** The TMPDIR the script runs under. */
  tmp: string;
  snapshot: string;
  started: string;
  /** The fake suite's pids, one per line: the `npx` stand-in, then its grandchild. */
  pids: string;
  /** The report path the script handed the fake suite. */
  report: string;
  /** What the grandchild writes {@link LATE_MS} after it starts, unless it is ended. */
  late: string;
  env: NodeJS.ProcessEnv;
}

/** A temporary tree holding the script, its two modules, the source, a stub build and the fake `npx`. */
function makeTree(sleepSeconds: number, env: NodeJS.ProcessEnv = {}): Tree {
  // Real, as the script's own path is (the header).
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'ui-bridge-scene-mutation-signal-')));
  const pkg = join(root, 'packages/ui-bridge-scene');
  const tmp = join(root, 'tmp');
  mkdirSync(tmp);
  for (const dir of ['scripts', 'src/geometry']) mkdirSync(join(pkg, dir), { recursive: true });
  for (const file of [
    'scripts/mutation-check.mjs',
    'scripts/mutation-verdict.mjs',
    'scripts/mutants.mjs',
  ]) {
    copyFileSync(join(PACKAGE_DIR, file), join(pkg, file));
  }
  // Un-mutated, should this run be the occluder-filter mutant's own check.
  const [site] = MUTANTS['occluder-filter'].sites;
  const source = readFileSync(join(PACKAGE_DIR, SOURCE), 'utf8');
  writeFileSync(join(pkg, SOURCE), source.replace(site.mutant, site.original));
  // Nothing to build here, but resolved as the real build resolves: from a
  // child process's 'exit' event (test-support/build-if-stale.mjs, runBuild).
  mkdirSync(join(root, 'test-support'));
  writeFileSync(
    join(root, 'test-support/build-if-stale.mjs'),
    [
      "import { spawn } from 'node:child_process';",
      'export const UI_BRIDGE = {};',
      'export function buildIfStale() {',
      '  return new Promise((resolve, reject) => {',
      "    const child = spawn(process.execPath, ['-e', ''], { stdio: 'ignore' });",
      "    child.on('error', reject);",
      "    child.on('exit', () =>",
      "      process.env.FAKE_BUILD_FAIL ? reject(new Error('the fake build failed')) : resolve()",
      '    );',
      '  });',
      '}',
      '',
    ].join('\n')
  );
  const bin = join(root, 'bin');
  mkdirSync(bin);
  const grandchild = [
    "const { writeFileSync } = require('node:fs');",
    "writeFileSync(process.env.FAKE_NPX_UP, '');",
    `setTimeout(() => writeFileSync(process.env.FAKE_NPX_LATE, 'late\\n'), ${LATE_MS});`,
  ].join(' ');
  writeFileSync(
    join(bin, 'npx'),
    [
      '#!/bin/sh',
      "# The suite under the mutant. Off the script's stderr, so a survivor holds no pipe of it.",
      'exec 2>>"$FAKE_NPX_STDERR"',
      '# Its pid first: `exec` below keeps it for the sleep.',
      'echo $$ >> "$FAKE_NPX_PIDS"',
      'for arg in "$@"; do',
      '  case "$arg" in --outputFile.json=*) out="${arg#--outputFile.json=}"; echo "$out" > "$FAKE_NPX_REPORT" ;; esac',
      'done',
      '# A grandchild in this process group, which writes late unless it is ended.',
      `"$FAKE_NODE" -e "${grandchild}" &`,
      'echo $! >> "$FAKE_NPX_PIDS"',
      '# Bounded: a cleanup that removes the tree before this pid is recorded leaves',
      '# the grandchild nothing to write into, so stop then, or after 400 polls',
      '# (20 s at the least: each poll forks a sleep).',
      'n=0',
      'while [ ! -e "$FAKE_NPX_UP" ]; do',
      '  [ -d "${FAKE_NPX_UP%/*}" ] && [ "$n" -lt 400 ] || exit 1',
      '  n=$((n + 1))',
      '  sleep 0.05',
      'done',
      `cp ${SOURCE} "$FAKE_NPX_SNAPSHOT"`,
      '# What a test asks of the run: another file snapshotted, the mutated source',
      '# overwritten, appended to or deleted, the name the script keeps an edit under',
      "# taken (its pid is this process's parent's), the source's directory locked, a",
      '# report, its directory locked, a file the restore cannot write.',
      '[ -z "$FAKE_NPX_SNAPSHOT_ALSO" ] || cp "$FAKE_NPX_SNAPSHOT_ALSO" "$FAKE_NPX_SNAPSHOT.also"',
      `[ -z "$FAKE_NPX_OVERWRITE" ] || cp "$FAKE_NPX_OVERWRITE" ${SOURCE}`,
      `[ -z "$FAKE_NPX_DELETE" ] || rm ${SOURCE}`,
      `[ -z "$FAKE_NPX_APPEND" ] || printf '%s' "$FAKE_NPX_APPEND" >> ${SOURCE}`,
      `[ -z "$FAKE_NPX_TAKE_KEPT" ] || : > ${SOURCE}.mutation-check-$PPID.edited`,
      `[ -z "$FAKE_NPX_LOCK_SOURCE_DIR" ] || chmod 0555 ${dirname(SOURCE)}`,
      '[ -z "$FAKE_NPX_WRITE_REPORT" ] || cp "$FAKE_NPX_WRITE_REPORT" "$out"',
      '[ -z "$FAKE_NPX_LOCK_REPORT_DIR" ] || chmod 0555 "${out%/*}"',
      '[ -z "$FAKE_NPX_BREAK" ] || { rm -f "$FAKE_NPX_BREAK" && mkdir "$FAKE_NPX_BREAK"; }',
      ': > "$FAKE_NPX_STARTED"',
      `exec sleep ${sleepSeconds}`,
      '',
    ].join('\n')
  );
  chmodSync(join(bin, 'npx'), 0o755);
  const tree = {
    root,
    pkg,
    tmp,
    snapshot: join(root, 'snapshot.ts'),
    started: join(root, 'started'),
    pids: join(root, 'pids'),
    report: join(root, 'report-path'),
    late: join(root, 'late'),
  };
  const inherited = { ...process.env };
  // Only the test that means to shorten the timeout does.
  delete inherited[TIMEOUT_SEAM];
  return {
    ...tree,
    env: {
      ...inherited,
      PATH: `${bin}:${process.env.PATH ?? ''}`,
      TMPDIR: tmp,
      FAKE_NODE: process.execPath,
      FAKE_NPX_SNAPSHOT: tree.snapshot,
      FAKE_NPX_STARTED: tree.started,
      FAKE_NPX_PIDS: tree.pids,
      FAKE_NPX_REPORT: tree.report,
      FAKE_NPX_UP: join(root, 'grandchild-up'),
      FAKE_NPX_LATE: tree.late,
      FAKE_NPX_STDERR: join(root, 'suite-stderr'),
      ...env,
    },
  };
}

interface Exit {
  code: number | null;
  signal: NodeJS.Signals | null;
  output: string;
}

interface Run {
  pid: number;
  exited: Promise<Exit>;
  done: boolean;
}

/** Start the script on `mutant`, in a process group of its own. */
function start(tree: Tree, mutant = 'occluder-filter'): Run {
  const child = spawn(process.execPath, [join(tree.pkg, 'scripts/mutation-check.mjs'), mutant], {
    cwd: tree.pkg,
    env: tree.env,
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (chunk) => (output += chunk));
  child.stderr.on('data', (chunk) => (output += chunk));
  const run: Run = {
    pid: child.pid as number,
    done: false,
    exited: new Promise((resolve) => {
      child.on('close', (code, signal) => {
        run.done = true;
        resolve({ code, signal, output });
      });
    }),
  };
  return run;
}

async function until(predicate: () => boolean, what: string, ms = 15_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

/** The script's exit, or a failure naming `what` when it has not exited within `ms`. */
async function exitWithin(run: Run, what: string, ms = 15_000): Promise<Exit> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`the script did not exit within ${ms} ms ${what}`)),
      ms
    );
  });
  try {
    return await Promise.race([run.exited, late]);
  } finally {
    clearTimeout(timer);
  }
}

/** The fake suite's pids: the `npx` stand-in (its process group's id, as the script runs it) and its grandchild. */
function suitePids(tree: Tree): number[] {
  if (!existsSync(tree.pids)) return [];
  return readFileSync(tree.pids, 'utf8').split('\n').filter(Boolean).map(Number);
}

/** Whether `pid` is a live process: neither gone nor a zombie waiting to be reaped. */
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
  } catch {
    return false;
  }
  const ps = spawnSync('ps', ['-o', 'stat=', '-p', String(pid)], { encoding: 'utf8' });
  const state = ps.stdout.trim();
  return state !== '' && !state.startsWith('Z');
}

/**
 * A vitest JSON report of the occluder-filter mutant's required file, every
 * test it must fail passed, or the first of them failed.
 */
function occluderReport(tree: Tree, killed: boolean): unknown {
  const { requiredFile, kills } = MUTANTS['occluder-filter'];
  return {
    numTotalTests: kills.length,
    numFailedTests: killed ? 1 : 0,
    testResults: [
      {
        name: join(tree.pkg, requiredFile),
        assertionResults: kills.map((fullName, i) => ({
          fullName,
          status: killed && i === 0 ? 'failed' : 'passed',
        })),
      },
    ],
  };
}

/** Have the fake suite write `report` as its run's report. */
function giveReport(tree: Tree, report: unknown): void {
  const path = join(tree.root, 'report-to-write.json');
  writeFileSync(path, JSON.stringify(report));
  tree.env.FAKE_NPX_WRITE_REPORT = path;
}

/** The occluder-filter mutant's verdict line, as the script prints it. */
function verdictLine(verdict: string): string {
  const { requiredFile, kills } = MUTANTS['occluder-filter'];
  return `occluder-filter: ${verdict} ${kills.length} tests in ${requiredFile} it must fail`;
}

/** A mutant with a site in each of two files, for the restore that fails on one. */
const TWO_FILES = [
  'export const MUTANTS = {',
  "  'two-files': {",
  '    sites: [',
  `      { file: 'src/a.ts', site: 'a', original: "'A'", mutant: "'A' /* MUTANT: a */" },`,
  `      { file: 'src/b.ts', site: 'b', original: "'B'", mutant: "'B' /* MUTANT: b */" },`,
  '    ],',
  "    suite: 'unit',",
  "    requiredFile: 'src/a.test.ts',",
  "    kills: ['a'],",
  '  },',
  '};',
  '',
].join('\n');

/** The report path the script gave the suite: one directory, inside the tree's TMPDIR. */
function reportDirOf(tree: Tree): string {
  const reportDir = dirname(readFileSync(tree.report, 'utf8').trim());
  expect(dirname(reportDir)).toBe(tree.tmp);
  expect(reportDir).toMatch(/\/ui-bridge-scene-mutation-[^/]+$/);
  return reportDir;
}

/**
 * What every run the script ends itself shows: the suite really ran under the
 * mutant; the source is restored; none of the suite's processes is left; and
 * the report directory, made inside the tree's TMPDIR, is gone.
 */
async function expectEndedAndRestored(tree: Tree, original: string): Promise<void> {
  expect(readFileSync(tree.snapshot, 'utf8')).toContain('/* MUTANT: occluder-filter */');
  expect(readFileSync(join(tree.pkg, SOURCE), 'utf8') === original).toBe(true);
  const pids = suitePids(tree);
  expect(pids).toHaveLength(2);
  expect(pids.filter(alive), 'a process of the fake suite outlived the script').toEqual([]);
  const reportDir = reportDirOf(tree);
  expect(existsSync(reportDir)).toBe(false);
  expect(readdirSync(tree.tmp)).toEqual([]);
}

describe.skipIf(process.platform === 'win32')('mutation check, ending its suite', () => {
  let tree: Tree | null = null;
  let run: Run | null = null;

  /**
   * End what the current test started, and remove its tree. Only the groups
   * it started: the script's, while it still runs, and the fake suite's, led
   * by the `npx` stand-in, should it be left.
   */
  function cleanUp(): void {
    if (run && !run.done) {
      try {
        process.kill(-run.pid, 'SIGKILL');
      } catch {
        // Already gone.
      }
    }
    if (tree) {
      const [suiteGroup] = suitePids(tree);
      if (suiteGroup !== undefined) {
        try {
          process.kill(-suiteGroup, 'SIGKILL');
        } catch {
          // Already gone.
        }
      }
      // A test that locked its report directory, or its source's, leaves it
      // locked on a failure.
      try {
        for (const entry of readdirSync(tree.tmp)) chmodSync(join(tree.tmp, entry), 0o755);
      } catch {
        // No TMPDIR left.
      }
      try {
        chmodSync(join(tree.pkg, dirname(SOURCE)), 0o755);
      } catch {
        // No source directory left.
      }
      rmSync(tree.root, { recursive: true, force: true });
    }
  }

  // The mutation check ends a suite with a SIGTERM to its whole process group,
  // and the occluder-filter mutant's suite runs this file: when that run is
  // ended, this worker is ended mid-test and afterEach never runs. So would a
  // Ctrl-C be. On those signals, clean up first, then let the signal end the
  // worker as it would have: with this listener gone, it acts as usual.
  const ending = (signal: NodeJS.Signals): void => {
    try {
      cleanUp();
    } finally {
      for (const s of ENDING_SIGNALS) process.off(s, ending);
      process.kill(process.pid, signal);
    }
  };

  beforeAll(() => {
    for (const signal of ENDING_SIGNALS) process.on(signal, ending);
  });

  afterAll(() => {
    for (const signal of ENDING_SIGNALS) process.off(signal, ending);
  });

  beforeEach(() => {
    tree = null;
    run = null;
  });

  afterEach(cleanUp);

  it.each(['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGQUIT'] as const)(
    'on %s to its process group during the run, ends the suite, restores the source, then exits 128 + its number',
    async (signal) => {
      tree = makeTree(30);
      const t = tree;
      const original = readFileSync(join(t.pkg, SOURCE), 'utf8');
      run = start(t);
      await until(() => existsSync(t.started), 'the fake suite to start');
      expect(existsSync(reportDirOf(t))).toBe(true);

      process.kill(-run.pid, signal);
      const { code, signal: killedBy, output } = await exitWithin(run, `after ${signal}`);

      expect({ code, killedBy }, output).toEqual({
        code: 128 + constants.signals[signal],
        killedBy: null,
      });
      expect(output).toContain(`interrupted by ${signal}; the source is restored\n`);
      // That the earlier failure is said when the run failed first is probed
      // by hand: a test cannot time a signal into a failing write.
      expect(output).not.toContain('the run had failed');
      await expectEndedAndRestored(t, original);
    }
  );

  it('on SIGTERM to the script alone during the run, ends the suite, restores the source, then exits 143', async () => {
    tree = makeTree(30);
    const t = tree;
    const original = readFileSync(join(t.pkg, SOURCE), 'utf8');
    run = start(t);
    await until(() => existsSync(t.started), 'the fake suite to start');

    process.kill(run.pid, 'SIGTERM');
    const { code, signal, output } = await exitWithin(run, 'after a SIGTERM to its pid alone');

    expect({ code, signal }, output).toEqual({ code: 143, signal: null });
    expect(output).toContain('interrupted by SIGTERM; the source is restored');
    await expectEndedAndRestored(t, original);
  });

  it("past its timeout, ends the suite's whole process group, grandchild included, restores the source and reads UNKNOWN (exit 3)", async () => {
    // The seam shortens the ten-minute timeout to 1.5 s; the fake suite
    // would sleep 30 s, and its grandchild write 2.5 s after it started.
    tree = makeTree(30, { [TIMEOUT_SEAM]: '1500' });
    const t = tree;
    const original = readFileSync(join(t.pkg, SOURCE), 'utf8');
    run = start(t);
    const { code, output } = await exitWithin(run, 'at its timeout');
    const exitedAt = Date.now();

    expect(code, output).toBe(3);
    expect(output).toContain(
      'UNKNOWN: the unit suite was still running after 1.5 s, and was ended'
    );
    await expectEndedAndRestored(t, original);
    // Nothing the suite started writes after the script has exited: wait past
    // the moment the grandchild would have written.
    await new Promise((resolve) => setTimeout(resolve, LATE_MS + 500 - (Date.now() - exitedAt)));
    expect(existsSync(t.late), 'the grandchild wrote after the script exited').toBe(false);
  });

  it('without a signal, ends what the suite left in its group, restores the source and reads a run that wrote no report UNKNOWN (exit 3)', async () => {
    // The control: the same tree and fake, whose suite ends at once, leaving
    // its grandchild running.
    tree = makeTree(0);
    const original = readFileSync(join(tree.pkg, SOURCE), 'utf8');
    run = start(tree);
    const { code, output } = await exitWithin(run, 'after its suite ended');
    expect(code, output).toBe(3);
    expect(output).toContain('UNKNOWN: vitest wrote no report');
    await expectEndedAndRestored(tree, original);
  });

  it('exits 2 before mutating when the build fails, and starts no suite', async () => {
    tree = makeTree(30, { FAKE_BUILD_FAIL: '1' });
    const original = readFileSync(join(tree.pkg, SOURCE), 'utf8');
    run = start(tree);
    const { code, output } = await exitWithin(run, 'after its build failed');

    expect(code, output).toBe(2);
    expect(output).toContain(
      'the build before the mutation failed, so nothing was mutated: the fake build failed'
    );
    expect(output).not.toContain(MUTATED);
    expect(readFileSync(join(tree.pkg, SOURCE), 'utf8') === original).toBe(true);
    expect(existsSync(tree.pids), 'the fake suite ran').toBe(false);
    expect(readdirSync(tree.tmp)).toEqual([]);
  });

  it("exits 2 before mutating when a site's file cannot be read, and starts no suite", async () => {
    tree = makeTree(30);
    rmSync(join(tree.pkg, SOURCE));
    run = start(tree);
    const { code, output } = await exitWithin(run, 'with its site file gone');

    expect(code, output).toBe(2);
    expect(output).toContain(`cannot read ${SOURCE}, so nothing was mutated: ENOENT`);
    expect(output).not.toContain(MUTATED);
    expect(existsSync(tree.pids), 'the fake suite ran').toBe(false);
    expect(readdirSync(tree.tmp)).toEqual([]);
  });

  it('restores a site file that starts with a byte order mark byte for byte', async () => {
    tree = makeTree(0);
    const path = join(tree.pkg, SOURCE);
    const bytes = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), readFileSync(path)]);
    writeFileSync(path, bytes);
    giveReport(tree, occluderReport(tree, false));
    run = start(tree);
    const { code, output } = await exitWithin(run, 'after reading a survivor');

    expect(code, output).toBe(1);
    expect(output).not.toContain('MUTANT GONE');
    expect(readFileSync(tree.snapshot).subarray(0, 3).equals(bytes.subarray(0, 3))).toBe(true);
    expect(readFileSync(path).equals(bytes)).toBe(true);
    expect(readdirSync(tree.tmp)).toEqual([]);
  });

  it("exits 2 before mutating when a site's file is not valid UTF-8, leaves it as it is, and starts no suite", async () => {
    tree = makeTree(30);
    const path = join(tree.pkg, SOURCE);
    // The site's line intact, then a byte no UTF-8 sequence starts with.
    const bytes = Buffer.concat([readFileSync(path), NOT_UTF8]);
    writeFileSync(path, bytes);
    run = start(tree);
    const { code, output } = await exitWithin(run, 'with a site file that is not UTF-8');

    expect(code, output).toBe(2);
    expect(output).toContain(`${SOURCE} is not valid UTF-8, so nothing was mutated`);
    expect(output).not.toContain(MUTATED);
    expect(readFileSync(path).equals(bytes)).toBe(true);
    expect(existsSync(tree.pids), 'the fake suite ran').toBe(false);
    expect(readdirSync(tree.tmp)).toEqual([]);
  });

  it('exits 2 before mutating when its own modules cannot be loaded, and starts no suite', async () => {
    tree = makeTree(30);
    const original = readFileSync(join(tree.pkg, SOURCE), 'utf8');
    rmSync(join(tree.pkg, 'scripts/mutation-verdict.mjs'));
    run = start(tree);
    const { code, output } = await exitWithin(run, 'with a module of its own gone');

    expect(code, output).toBe(2);
    expect(output).toContain(
      "cannot load the check's own modules, so nothing was mutated: Cannot find module"
    );
    expect(output).not.toContain(MUTATED);
    expect(readFileSync(join(tree.pkg, SOURCE), 'utf8') === original).toBe(true);
    expect(existsSync(tree.pids), 'the fake suite ran').toBe(false);
    expect(readdirSync(tree.tmp)).toEqual([]);
  });

  // Each name the script takes from its own modules, its module (from the
  // tree's root), and the declaration that exports it there.
  it.each([
    ['UI_BRIDGE', 'test-support/build-if-stale.mjs', 'export const UI_BRIDGE ='],
    ['buildIfStale', 'test-support/build-if-stale.mjs', 'export function buildIfStale('],
    ['MUTANTS', 'packages/ui-bridge-scene/scripts/mutants.mjs', 'export const MUTANTS ='],
    [
      'mutationVerdict',
      'packages/ui-bridge-scene/scripts/mutation-verdict.mjs',
      'export function mutationVerdict(',
    ],
  ])(
    'exits 2 before mutating when its module no longer exports %s, and starts no suite',
    async (exported, module, declaration) => {
      tree = makeTree(30);
      const original = readFileSync(join(tree.pkg, SOURCE), 'utf8');
      const path = join(tree.root, module);
      const text = readFileSync(path, 'utf8');
      expect(text.split(declaration)).toHaveLength(2);
      writeFileSync(
        path,
        text.replace(declaration, declaration.replace(exported, `${exported}Renamed`))
      );
      run = start(tree);
      const { code, output } = await exitWithin(run, `with ${exported} renamed`);

      expect(code, output).toBe(2);
      expect(output).toContain(
        `the check's own modules cannot be used, so nothing was mutated: ${module} does not export ${exported}`
      );
      expect(output).not.toContain(MUTATED);
      expect(readFileSync(join(tree.pkg, SOURCE), 'utf8') === original).toBe(true);
      expect(existsSync(tree.pids), 'the fake suite ran').toBe(false);
      expect(readdirSync(tree.tmp)).toEqual([]);
    }
  );

  // What the stub exports as UI_BRIDGE in place of an object, and how the
  // refusal names it. An export whose value is undefined is still exported.
  it.each([
    ["'x'", 'a string'],
    ['null', 'null'],
    ['undefined', 'undefined'],
  ])(
    'exits 2 before mutating when its module exports UI_BRIDGE as %s, naming what it is, and starts no suite',
    async (value, named) => {
      tree = makeTree(30);
      const original = readFileSync(join(tree.pkg, SOURCE), 'utf8');
      const path = join(tree.root, 'test-support/build-if-stale.mjs');
      const text = readFileSync(path, 'utf8');
      expect(text.split('export const UI_BRIDGE = {};')).toHaveLength(2);
      writeFileSync(
        path,
        text.replace('export const UI_BRIDGE = {};', `export const UI_BRIDGE = ${value};`)
      );
      run = start(tree);
      const { code, output } = await exitWithin(run, `with UI_BRIDGE ${value}`);

      expect(code, output).toBe(2);
      expect(output).toContain(
        `the check's own modules cannot be used, so nothing was mutated: test-support/build-if-stale.mjs exports UI_BRIDGE as ${named}, not an object`
      );
      expect(output).not.toContain(MUTATED);
      expect(readFileSync(join(tree.pkg, SOURCE), 'utf8') === original).toBe(true);
      expect(existsSync(tree.pids), 'the fake suite ran').toBe(false);
      expect(readdirSync(tree.tmp)).toEqual([]);
    }
  );

  // A mutant every check below passes, and the ways one can be misshapen:
  // what each case is, why the script refuses it, and the mutant.
  const WELL_SHAPED = {
    sites: [{ file: 'src/a.ts', site: 'a', original: "'A'", mutant: "'A' /* MUTANT: a */" }],
    suite: 'unit',
    requiredFile: 'src/a.test.ts',
    kills: ['a'],
  };
  const [WELL_SHAPED_SITE] = WELL_SHAPED.sites;
  it.each([
    ['that is not an object', 'it is not an object', 'a mutant'],
    ['that is undefined', 'it is not an object', undefined],
    [
      'whose suite is not one of the three',
      'its suite is not one of unit, smoke, oracle',
      { ...WELL_SHAPED, suite: 'e2e' },
    ],
    [
      'whose suite is a list holding one of the three',
      'its suite is not one of unit, smoke, oracle',
      { ...WELL_SHAPED, suite: ['unit'] },
    ],
    [
      'whose sites are not a list',
      'its sites are not a list',
      { ...WELL_SHAPED, sites: 'src/a.ts' },
    ],
    ['with an empty sites list', 'its sites list is empty', { ...WELL_SHAPED, sites: [] }],
    [
      'with a site that is not an object',
      'its site 1 is not an object',
      { ...WELL_SHAPED, sites: ['src/a.ts'] },
    ],
    [
      'with a site that has no original',
      "its site 1's original is missing",
      { ...WELL_SHAPED, sites: [{ ...WELL_SHAPED_SITE, original: undefined }] },
    ],
    [
      'with a site whose original is not a string',
      "its site 1's original is not a non-empty string",
      { ...WELL_SHAPED, sites: [{ ...WELL_SHAPED_SITE, original: 42 }] },
    ],
    [
      'whose mutant has no MUTANT marker',
      "its site 1's mutant does not hold the MUTANT marker step 1 looks for",
      { ...WELL_SHAPED, sites: [{ ...WELL_SHAPED_SITE, mutant: "'A' || true" }] },
    ],
    [
      'with no required file',
      'its requiredFile is missing',
      { ...WELL_SHAPED, requiredFile: undefined },
    ],
    ['whose kills are not a list', 'its kills are not a list', { ...WELL_SHAPED, kills: 'a' }],
    ['with an empty kills list', 'its kills list is empty', { ...WELL_SHAPED, kills: [] }],
    [
      'with a kill that has no name',
      'its kill 2 is not a non-empty string',
      { ...WELL_SHAPED, kills: ['a', ''] },
    ],
  ])('exits 2 before mutating a mutant %s, and starts no suite', async (_case, why, shape) => {
    tree = makeTree(30);
    const original = readFileSync(join(tree.pkg, SOURCE), 'utf8');
    // `undefined` as a value: JSON would drop the key, and with it the mutant.
    const value = shape === undefined ? 'undefined' : JSON.stringify(shape);
    writeFileSync(
      join(tree.pkg, 'scripts/mutants.mjs'),
      `export const MUTANTS = { misshapen: ${value} };\n`
    );
    run = start(tree, 'misshapen');
    const { code, output } = await exitWithin(run, 'on a misshapen mutant');

    expect(code, output).toBe(2);
    expect(output).toContain(
      `mutant "misshapen" is not shaped as scripts/mutants.mjs defines one, so nothing was mutated: ${why}`
    );
    expect(output).not.toContain(MUTATED);
    expect(readFileSync(join(tree.pkg, SOURCE), 'utf8') === original).toBe(true);
    expect(existsSync(tree.pids), 'the fake suite ran').toBe(false);
    expect(readdirSync(tree.tmp)).toEqual([]);
  });

  it.each(Object.keys(MUTANTS))(
    'reads the mutant %s as shaped as scripts/mutants.mjs defines one',
    async (mutant) => {
      // Past the shape check, the script stops at the first site file this
      // tree lacks or, for the one mutant whose file it holds, at the build.
      tree = makeTree(30, { FAKE_BUILD_FAIL: '1' });
      run = start(tree, mutant);
      const { code, output } = await exitWithin(run, `on the mutant ${mutant}`);

      expect(code, output).toBe(2);
      expect(output).not.toContain('is not shaped');
      expect(output).toMatch(
        /cannot read src\/\S+, so nothing was mutated|the build before the mutation failed/
      );
      expect(output).not.toContain(MUTATED);
      expect(existsSync(tree.pids), 'the fake suite ran').toBe(false);
    }
  );

  it('exits 2 before mutating when the report directory cannot be made, and starts no suite', async () => {
    tree = makeTree(30);
    const original = readFileSync(join(tree.pkg, SOURCE), 'utf8');
    const missing = join(tree.root, 'no-such-dir');
    tree.env.TMPDIR = missing;
    run = start(tree);
    const { code, output } = await exitWithin(run, 'with its TMPDIR missing');

    expect(code, output).toBe(2);
    expect(output).toContain(
      `cannot make the report directory under ${missing}, so nothing was mutated: ENOENT`
    );
    expect(output).not.toContain(MUTATED);
    expect(readFileSync(join(tree.pkg, SOURCE), 'utf8') === original).toBe(true);
    expect(existsSync(tree.pids), 'the fake suite ran').toBe(false);
  });

  it('reads a report in which a test the mutant must fail failed as killed (exit 0)', async () => {
    tree = makeTree(0);
    const original = readFileSync(join(tree.pkg, SOURCE), 'utf8');
    giveReport(tree, occluderReport(tree, true));
    run = start(tree);
    const { code, output } = await exitWithin(run, 'after reading a kill');

    expect(code, output).toBe(0);
    expect(output).toContain(verdictLine('PASS: the mutant failed 1 of the'));
    expect(output).toMatch(
      /\[mutation-check\] mutated src\/geometry\/visibility\.ts:\d+: .*\/\* MUTANT: occluder-filter \*\//
    );
    await expectEndedAndRestored(tree, original);
  });

  it('reads a report in which every test the mutant must fail passed as survived (exit 1)', async () => {
    tree = makeTree(0);
    const original = readFileSync(join(tree.pkg, SOURCE), 'utf8');
    giveReport(tree, occluderReport(tree, false));
    run = start(tree);
    const { code, output } = await exitWithin(run, 'after reading a survivor');

    expect(code, output).toBe(1);
    expect(output).toContain('occluder-filter: FAIL: the mutant survived');
    await expectEndedAndRestored(tree, original);
  });

  /** What the fake suite appends to the source when it edits it. */
  const EDIT = '// edited during the run\n';

  /** Has the fake suite copy `content` over the mutated source. */
  function overwriteWith(tree: Tree, content: string | Buffer): void {
    const path = join(tree.root, 'changed.ts');
    writeFileSync(path, content);
    tree.env.FAKE_NPX_OVERWRITE = path;
  }

  /**
   * What a row expects of the copy the script keeps of another writer's edit:
   * none, none because it could not be made, or one, whose name and bytes it
   * checks, with the other files under its prefix the fake suite made first.
   */
  type Kept =
    | null
    | 'refused'
    | {
        name: (pid: number) => string;
        bytes: (original: string) => Buffer | null;
        others: (pid: number) => string[];
        mutated: boolean;
      };
  /** The copy kept under the script's first choice of name. */
  const keptAs = (bytes: (original: string) => Buffer | null, mutated = false): Kept => ({
    name: (pid) => `${basename(SOURCE)}.mutation-check-${pid}.edited`,
    bytes,
    others: () => [],
    mutated,
  });

  // Each row: how another writer changes the mutated source during the run;
  // what the script then says the file held, after `MUTANT GONE: <path> `;
  // whether the restore rewrites the file, which it does not to one holding
  // its original; the change, which the fake suite makes; and the copy the
  // script keeps of the edit before restoring the file (Kept).
  it.each<[string, string, boolean, (tree: Tree, original: string) => void, Kept]>([
    [
      'puts its original back',
      'held its original again (sha256 ',
      false,
      (tree, original) => overwriteWith(tree, original),
      null,
    ],
    [
      'edits it',
      'held neither its mutant nor its original (sha256 ',
      true,
      (tree, original) => overwriteWith(tree, `${original}${EDIT}`),
      keptAs((original) => Buffer.from(`${original}${EDIT}`)),
    ],
    [
      'edits it with bytes that are not UTF-8',
      'held neither its mutant nor its original (sha256 ',
      true,
      (tree, original) => overwriteWith(tree, Buffer.concat([Buffer.from(original), NOT_UTF8])),
      keptAs((original) => Buffer.concat([Buffer.from(original), NOT_UTF8])),
    ],
    [
      'edits it on top of the mutant',
      'held neither its mutant nor its original (sha256 ',
      true,
      (tree) => {
        tree.env.FAKE_NPX_APPEND = EDIT;
      },
      // What the mutant made of the file is the snapshot's, read below.
      keptAs(() => null, true),
    ],
    [
      'edits it where the name the edit is kept under is taken',
      'held neither its mutant nor its original (sha256 ',
      true,
      (tree, original) => {
        overwriteWith(tree, `${original}${EDIT}`);
        tree.env.FAKE_NPX_TAKE_KEPT = '1';
      },
      {
        name: (pid) => `${basename(SOURCE)}.mutation-check-${pid}-1.edited`,
        bytes: (original) => Buffer.from(`${original}${EDIT}`),
        others: (pid) => [`${basename(SOURCE)}.mutation-check-${pid}.edited`],
        mutated: false,
      },
    ],
    [
      'edits it where no copy of the edit can be made',
      'held neither its mutant nor its original (sha256 ',
      true,
      (tree, original) => {
        expect(process.getuid?.(), 'root ignores the mode this case needs').not.toBe(0);
        overwriteWith(tree, `${original}${EDIT}`);
        tree.env.FAKE_NPX_LOCK_SOURCE_DIR = '1';
      },
      'refused',
    ],
    [
      'deletes it',
      'could not be read',
      true,
      (tree) => {
        tree.env.FAKE_NPX_DELETE = '1';
      },
      null,
    ],
  ])(
    'reads a run in which something else %s UNKNOWN (exit 3), whatever its report says',
    async (_change, gone, rewritten, change, keep) => {
      tree = makeTree(0);
      const t = tree;
      const path = join(t.pkg, SOURCE);
      const original = readFileSync(path, 'utf8');
      // The fake suite changes the mutated source, as an editor, a formatter or
      // a checkout in a shared tree would, then writes a report in which the
      // mutant survived: read as a run under the mutant, that is exit 1.
      change(t, original);
      giveReport(t, occluderReport(t, false));
      run = start(t);
      const pid = run.pid;
      const { code, output } = await exitWithin(run, 'after its mutated source was changed');
      // A locked source directory is opened again before anything is read.
      if (keep === 'refused') chmodSync(dirname(path), 0o755);

      expect(code, output).toBe(3);
      expect(output).toContain(`MUTANT GONE: ${path} ${gone}`);
      expect(output).toContain(
        `UNKNOWN: ${path} no longer held the mutant when the suite was over, so the suite may have run without it`
      );
      expect(output).toContain(MUTATED);
      expect(output).not.toContain('occluder-filter: FAIL');
      expect(output).not.toContain('occluder-filter: PASS');
      expect(output).not.toContain(`unchanged ${path}`);
      expect(output.includes(`restored ${path} (sha256 `), output).toBe(rewritten);
      const kept = readdirSync(dirname(path))
        .filter((name) => name.startsWith(`${basename(path)}.mutation-check-`))
        .sort();
      if (keep === null) {
        expect(kept).toEqual([]);
        expect(output).not.toContain('; kept it as');
        expect(output).not.toContain('could not be kept');
      } else if (keep === 'refused') {
        expect(kept).toEqual([]);
        expect(output).toContain(
          `; it could not be kept, so the restore writes over it: EACCES: permission denied, open '${path}.mutation-check-${pid}.edited'`
        );
        expect(output).not.toContain('; kept it as');
      } else {
        const name = keep.name(pid);
        expect(kept).toEqual([...keep.others(pid), name].sort());
        const at = join(dirname(path), name);
        expect(output).toContain(
          `; kept it as ${at}${keep.mutated ? ' (it still holds a mutated line)' : ''}`
        );
        if (!keep.mutated) expect(output).not.toContain('(it still holds a mutated line)');
        const expected =
          keep.bytes(original) ?? Buffer.concat([readFileSync(t.snapshot), Buffer.from(EDIT)]);
        expect(readFileSync(at).equals(expected), readFileSync(at, 'latin1')).toBe(true);
        for (const other of keep.others(pid)) {
          expect(readFileSync(join(dirname(path), other)).length, other).toBe(0);
        }
      }
      await expectEndedAndRestored(t, original);
    }
  );

  it('reads a report not shaped as vitest writes one UNKNOWN (exit 3), never killed or survived', async () => {
    tree = makeTree(0);
    const original = readFileSync(join(tree.pkg, SOURCE), 'utf8');
    // A test file with no name: reading it throws.
    giveReport(tree, {
      numTotalTests: 1,
      numFailedTests: 1,
      testResults: [{ assertionResults: [] }],
    });
    run = start(tree);
    const { code, output } = await exitWithin(run, 'after reading a malformed report');

    expect(code, output).toBe(3);
    expect(output).toContain('UNKNOWN: the report is not shaped as vitest writes one');
    await expectEndedAndRestored(tree, original);
  });

  it('keeps its verdict when the report directory cannot be removed, and names the directory', async () => {
    expect(process.getuid?.(), 'root ignores the lock this case needs').not.toBe(0);
    tree = makeTree(0);
    const t = tree;
    giveReport(t, occluderReport(t, true));
    t.env.FAKE_NPX_LOCK_REPORT_DIR = '1';
    run = start(t);
    const { code, output } = await exitWithin(run, 'with its report directory locked');
    const reportDir = reportDirOf(t);

    expect(code, output).toBe(0);
    expect(output).toContain(verdictLine('PASS: the mutant failed 1 of the'));
    expect(output).toContain(`could not remove the report directory ${reportDir}: `);
    expect(existsSync(join(reportDir, 'report.json'))).toBe(true);
    expect(suitePids(t).filter(alive), 'a process of the fake suite outlived the script').toEqual(
      []
    );
  });

  it("reads a mutant it cannot write UNKNOWN (exit 3), names the write's error, and leaves the unwritten file as it is", async () => {
    expect(process.getuid?.(), 'root ignores the mode this case needs').not.toBe(0);
    tree = makeTree(30);
    const path = join(tree.pkg, SOURCE);
    const original = readFileSync(path, 'utf8');
    chmodSync(path, 0o444);
    run = start(tree);
    const { code, output } = await exitWithin(run, 'on a source it cannot write');

    expect(code, output).toBe(3);
    expect(output).toContain(
      `UNKNOWN: the run failed: writing the mutant to ${SOURCE} failed: EACCES: permission denied, open '${path}'`
    );
    expect(output).toContain(`unchanged ${path} (sha256 `);
    expect(output).not.toContain('RESTORE FAILED');
    expect(output).not.toContain('MUTANT GONE');
    expect(output).not.toContain(MUTATED);
    expect(readFileSync(path, 'utf8') === original).toBe(true);
    expect(existsSync(tree.pids), 'the fake suite ran').toBe(false);
    expect(readdirSync(tree.tmp)).toEqual([]);
  });

  it('restores every other file when one cannot be restored, then exits 4 naming it', async () => {
    tree = makeTree(0);
    const t = tree;
    const b = "export const b = 'B'; // MUTATION-SITE: b\n";
    writeFileSync(join(t.pkg, 'scripts/mutants.mjs'), TWO_FILES);
    writeFileSync(join(t.pkg, 'src/a.ts'), "export const a = 'A'; // MUTATION-SITE: a\n");
    writeFileSync(join(t.pkg, 'src/b.ts'), b);
    // The first file restored becomes a directory while the suite runs, once
    // the second, which held its mutant, is snapshotted.
    t.env.FAKE_NPX_SNAPSHOT_ALSO = 'src/b.ts';
    t.env.FAKE_NPX_BREAK = 'src/a.ts';
    run = start(t, 'two-files');
    const { code, output } = await exitWithin(run, 'with a file it cannot restore');

    expect(code, output).toBe(4);
    expect(output).toContain(`RESTORE FAILED: ${join(t.pkg, 'src/a.ts')} EISDIR`);
    expect(output).not.toContain('the run had failed');
    expect(output).toContain(
      `${MUTATED}src/b.ts:1: export const b = 'B' /* MUTANT: b */; // MUTATION-SITE: b`
    );
    expect(readFileSync(`${t.snapshot}.also`, 'utf8')).toContain('/* MUTANT: b */');
    expect(output).toContain(`restored ${join(t.pkg, 'src/b.ts')}`);
    expect(readFileSync(join(t.pkg, 'src/b.ts'), 'utf8')).toBe(b);
    expect(suitePids(t).filter(alive), 'a process of the fake suite outlived the script').toEqual(
      []
    );
    expect(readdirSync(t.tmp)).toEqual([]);
  });

  it('SIGKILLed during the run, leaves its report directory inside TMPDIR, where the cleanup removes it', async () => {
    tree = makeTree(30);
    const t = tree;
    run = start(t);
    await until(() => existsSync(t.started), 'the fake suite to start');
    const reportDir = reportDirOf(t);

    process.kill(-run.pid, 'SIGKILL');
    const { signal } = await exitWithin(run, 'after SIGKILL');
    expect(signal).toBe('SIGKILL');

    // SIGKILL cannot be caught: the directory is left, and the suite, in its
    // own group, outlives the script (the script's header says both). Both
    // are inside the test's own tree and groups, which the cleanup ends.
    expect(existsSync(reportDir)).toBe(true);
    const [suiteGroup] = suitePids(t);
    process.kill(-suiteGroup, 'SIGKILL');
    rmSync(t.root, { recursive: true, force: true });
    expect(existsSync(reportDir)).toBe(false);
  });
});
