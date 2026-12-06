// @vitest-environment node
/**
 * The mutation check ends the suite it runs, and restores the source it
 * mutated, whatever ends the run (scripts/mutation-check.mjs, its header's
 * ENDING THE SUITE and SIGNALS): a signal to its process group or to it
 * alone, its timeout, or the suite ending by itself. The source is restored
 * and sha-checked only once the suite's whole process group is gone, and the
 * script exits 128 + the signal's number, or 3 (UNKNOWN) when no report came.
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
 *   it has started, then sleeps;
 * - TMPDIR is a directory inside the tree, so the script's report directory
 *   lands where the test sees it and where the test's own cleanup removes it,
 *   whatever ends the run, a SIGKILL included.
 *
 * POSIX only: Windows has neither process groups nor these signals. The unit
 * floor runs on Linux (scene-bridge.yml), where this never skips.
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
  rmSync,
  writeFileSync,
} from 'node:fs';
import { constants, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { MUTANTS } from '../scripts/mutants.mjs';

const PACKAGE_DIR = dirname(dirname(fileURLToPath(import.meta.url)));
/** The file the `occluder-filter` mutant swaps a line of. */
const SOURCE = 'src/geometry/visibility.ts';
/** The test-only seam that shortens the script's timeout (its header). */
const TIMEOUT_SEAM = 'UI_BRIDGE_SCENE_MUTATION_TIMEOUT_MS';
/** How long after it starts the fake suite's grandchild writes, unless it is ended. */
const LATE_MS = 2500;
/** The signals that end a vitest worker mid-test, before its afterEach can run. */
const ENDING_SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;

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
  const root = mkdtempSync(join(tmpdir(), 'ui-bridge-scene-mutation-signal-'));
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
      '  case "$arg" in --outputFile.json=*) echo "${arg#--outputFile.json=}" > "$FAKE_NPX_REPORT" ;; esac',
      'done',
      '# A grandchild in this process group, which writes late unless it is ended.',
      `"$FAKE_NODE" -e "${grandchild}" &`,
      'echo $! >> "$FAKE_NPX_PIDS"',
      '# Bounded: a cleanup that removes the tree before this pid is recorded leaves',
      '# the grandchild nothing to write into, so stop then, and after 20 s at most.',
      'n=0',
      'while [ ! -e "$FAKE_NPX_UP" ]; do',
      '  [ -d "${FAKE_NPX_UP%/*}" ] && [ "$n" -lt 400 ] || exit 1',
      '  n=$((n + 1))',
      '  sleep 0.05',
      'done',
      `cp ${SOURCE} "$FAKE_NPX_SNAPSHOT"`,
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

/** Start the script on `occluder-filter`, in a process group of its own. */
function start(tree: Tree): Run {
  const child = spawn(
    process.execPath,
    [join(tree.pkg, 'scripts/mutation-check.mjs'), 'occluder-filter'],
    { cwd: tree.pkg, env: tree.env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] }
  );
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

  it.each(['SIGINT', 'SIGTERM', 'SIGHUP'] as const)(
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
      expect(output).toContain(`interrupted by ${signal}; the source is restored`);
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
    expect(existsSync(tree.pids), 'the fake suite ran').toBe(false);
    expect(readdirSync(tree.tmp)).toEqual([]);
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
