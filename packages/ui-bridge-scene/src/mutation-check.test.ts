// @vitest-environment node
/**
 * The mutation check restores the source it mutated when it is interrupted
 * (scripts/mutation-check.mjs): SIGINT, SIGTERM or SIGHUP during the suite's
 * run ends the run, the source is restored and sha-checked, and only then does
 * the script exit, with 128 + the signal's number.
 *
 * It runs against a COPY of the script and of the one source file the
 * `occluder-filter` mutant swaps, in a temporary tree, so it never mutates
 * this package's source while the rest of the unit suite reads it. The copy
 * is made un-mutated: the unit suite is also what that mutant's own check
 * runs, and there this package's file holds the mutant. The suite
 * the script spawns is a fake `npx`, found first on the PATH this test hands
 * the script: it snapshots the mutated source, says it has started, then
 * sleeps until the signal ends it. The signal goes to the process group the
 * test started (the script and the fake), as Ctrl-C in a terminal does, and to
 * no other process.
 *
 * POSIX only: Windows has neither process groups nor these signals. The unit
 * floor runs on Linux (scene-bridge.yml), where this never skips.
 */
import { spawn } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { constants, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MUTANTS } from '../scripts/mutants.mjs';

const PACKAGE_DIR = dirname(dirname(fileURLToPath(import.meta.url)));
/** The file the `occluder-filter` mutant swaps a line of. */
const SOURCE = 'src/geometry/visibility.ts';

interface Tree {
  root: string;
  pkg: string;
  snapshot: string;
  started: string;
  env: NodeJS.ProcessEnv;
}

/** A temporary tree holding the script, its two modules, the source and the fake `npx`. */
function makeTree(sleepSeconds: number): Tree {
  const root = mkdtempSync(join(tmpdir(), 'ui-bridge-scene-mutation-signal-'));
  const pkg = join(root, 'packages/ui-bridge-scene');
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
  // The build the script runs before mutating, as a no-op: there is nothing to build here.
  mkdirSync(join(root, 'test-support'));
  writeFileSync(
    join(root, 'test-support/build-if-stale.mjs'),
    'export const UI_BRIDGE = {};\nexport async function buildIfStale() {}\n'
  );
  const bin = join(root, 'bin');
  mkdirSync(bin);
  writeFileSync(
    join(bin, 'npx'),
    [
      '#!/bin/sh',
      '# The suite under the mutant: snapshot the source as mutated, say so, then wait.',
      `cp ${SOURCE} "$FAKE_NPX_SNAPSHOT"`,
      ': > "$FAKE_NPX_STARTED"',
      `exec sleep ${sleepSeconds}`,
      '',
    ].join('\n')
  );
  chmodSync(join(bin, 'npx'), 0o755);
  const snapshot = join(root, 'snapshot.ts');
  const started = join(root, 'started');
  return {
    root,
    pkg,
    snapshot,
    started,
    env: {
      ...process.env,
      PATH: `${bin}:${process.env.PATH ?? ''}`,
      FAKE_NPX_SNAPSHOT: snapshot,
      FAKE_NPX_STARTED: started,
    },
  };
}

interface Run {
  pid: number;
  exited: Promise<{ code: number | null; signal: NodeJS.Signals | null; output: string }>;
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

describe.skipIf(process.platform === 'win32')('mutation check, interrupted', () => {
  let tree: Tree | null = null;
  let run: Run | null = null;

  beforeEach(() => {
    tree = null;
    run = null;
  });

  afterEach(() => {
    // Only the group this test started, and only while it still runs.
    if (run && !run.done) {
      try {
        process.kill(-run.pid, 'SIGKILL');
      } catch {
        // Already gone.
      }
    }
    if (tree) rmSync(tree.root, { recursive: true, force: true });
  });

  it.each(['SIGINT', 'SIGTERM', 'SIGHUP'] as const)(
    'restores the source on %s during the run, then exits 128 + its number',
    async (signal) => {
      tree = makeTree(30);
      const original = readFileSync(join(tree.pkg, SOURCE), 'utf8');
      run = start(tree);
      const t = tree;
      await until(() => existsSync(t.started), 'the fake suite to start');
      // The suite really ran under the mutant.
      expect(readFileSync(t.snapshot, 'utf8')).toContain('/* MUTANT: occluder-filter */');

      process.kill(-run.pid, signal);
      const { code, signal: killedBy, output } = await run.exited;

      expect({ code, killedBy }, output).toEqual({
        code: 128 + constants.signals[signal],
        killedBy: null,
      });
      expect(output).toContain(`interrupted by ${signal}; the source is restored`);
      expect(readFileSync(join(t.pkg, SOURCE), 'utf8') === original).toBe(true);
    }
  );

  it('without a signal, restores the source and reads a run that wrote no report UNKNOWN (exit 3)', async () => {
    // The control: the same tree and fake, whose suite ends at once.
    tree = makeTree(0);
    const original = readFileSync(join(tree.pkg, SOURCE), 'utf8');
    run = start(tree);
    const { code, output } = await run.exited;
    expect(code, output).toBe(3);
    expect(output).toContain('UNKNOWN: vitest wrote no report');
    expect(readFileSync(tree.snapshot, 'utf8')).toContain('/* MUTANT: occluder-filter */');
    expect(readFileSync(join(tree.pkg, SOURCE), 'utf8') === original).toBe(true);
  });
});
