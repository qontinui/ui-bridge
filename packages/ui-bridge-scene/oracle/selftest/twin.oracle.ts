/** The Python twin: its own tests, what a dispute does, and the oracle's seeded bugs. */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { OracleCase } from '../case/schema';
import { ceilingBridge } from '../compare/ceiling';
import { runCase } from '../compare/compare';
import { familyReport } from '../compare/report';
import { DISPUTED, interpreter, startTwin, type Twin, type TwinEntity } from '../compare/twin';
import { halfPanel } from '../generator/anchors';
import { CANARY_KINDS } from '../generator/canary';
import { canary, FAMILIES, generate } from '../generator/index';
import { ORACLE_DIR } from '../harness/bank';
import { caught, SELF_MUTANTS } from '../harness/self-mutants';
import { drySeeds, passed } from './control';

let twin: Twin;
beforeAll(() => {
  twin = startTwin();
});
afterAll(() => twin.close());

/** The twin with one known answer of the half panel's box replaced. */
const saying = (occludedPct: TwinEntity['occludedPct']): Twin => ({
  ask: async (...args) => {
    const answer = await twin.ask(...args);
    const box: TwinEntity = { ...answer.entities.box, occludedPct };
    return { ...answer, entities: { ...answer.entities, box } };
  },
  close: () => {},
});

describe('the twin', () => {
  it('passes its own hand-derived tests', () => {
    const run = spawnSync(interpreter(), ['-B', '-m', 'unittest', 'test_twin'], {
      cwd: resolve(ORACLE_DIR, 'twin'),
      encoding: 'utf8',
    });
    expect(run.stderr).toMatch(/Ran [1-9]\d+ tests[\s\S]*\nOK/);
    expect(run.status).toBe(0);
    passed('twin hand-derived tests', '*', /Ran .* tests/.exec(run.stderr)![0]);
  });

  it('agrees with the replica on the half panel', async () => {
    const r = await runCase(halfPanel(), ceilingBridge, twin);
    expect(r.outcome).toBe('PASS');
    expect(r.cross!.compared).toBeGreaterThan(0);
    expect(r.cross!.disputes).toEqual([]);
  });

  it('a disagreement is listed and reads truth_disputed, never PASS or FAIL', async () => {
    const r = await runCase(halfPanel(), ceilingBridge, saying({ known: true, value: 41 }));
    expect(r.cross!.disputes).toHaveLength(1);
    const verdict = r.verdicts.find((v) => v.check === 'occludedPct')!;
    expect(verdict).toMatchObject({ outcome: 'UNKNOWN', reason: DISPUTED });
    expect(r.outcome).toBe('UNKNOWN');
  });

  it('a framed entity the twin places elsewhere is disputed, never a FAIL', async () => {
    const half = halfPanel();
    const steps: OracleCase['steps'] = [{ op: 'camera.frame', entity: 'box' }];
    const framed: OracleCase = { ...half, checks: ['camera.frame'], steps };
    const agreed = await runCase(framed, ceilingBridge, twin);
    expect(agreed.outcome).toBe('PASS');
    const elsewhere: Twin = {
      ask: async (...args) => {
        const answer = await twin.ask(...args);
        const box = { ...answer.entities.box, bounds: { known: true, value: null } as const };
        return { ...answer, entities: { ...answer.entities, box } };
      },
      close: () => {},
    };
    const r = await runCase(framed, ceilingBridge, elsewhere);
    expect(r.cross!.disputes).toHaveLength(1);
    expect(r.verdicts).toMatchObject([{ outcome: 'UNKNOWN', reason: DISPUTED }]);
  });

  it('one dispute leaves its family undecided, however rare', async () => {
    const good = await runCase(halfPanel(), ceilingBridge, twin);
    const bad = await runCase(halfPanel(), ceilingBridge, saying({ known: true, value: 41 }));
    const hundred = Array.from({ length: 100 }, () => good);
    expect(familyReport(hundred).verdict).toBe('PASS');
    expect(familyReport([...hundred, bad]).verdict).toBe('UNKNOWN');
  });

  it('a twin that never answers is an error, and is ended', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'scene-oracle-stuck-'));
    const script = join(dir, 'stuck.py');
    const said = join(dir, 'pid');
    writeFileSync(
      script,
      `import os, time\nopen(${JSON.stringify(said)}, 'w').write(str(os.getpid()))\ntime.sleep(600)\n`
    );
    const stuck = startTwin(script, 300);
    try {
      const started = () => expect(existsSync(said) && readFileSync(said, 'utf8')).toMatch(/^\d+$/);
      await vi.waitFor(started, 60_000);
      await expect(stuck.ask(halfPanel())).rejects.toThrow('gave no answer in 300 ms');
      await expect(stuck.ask(halfPanel())).rejects.toThrow('gave no answer in 300 ms');
      const pid = Number(readFileSync(said, 'utf8'));
      expect(pid).toBeGreaterThan(0);
      // Signal 0 only asks whether the process is there.
      await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow(), 5000);
    } finally {
      stuck.close();
      rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  });

  it('a boundary only the twin sees is a tie, not a dispute', async () => {
    const r = await runCase(
      halfPanel(),
      ceilingBridge,
      saying({ known: false, reason: 'tie:depth' })
    );
    expect(r.cross).toMatchObject({ ties: 1, disputes: [] });
    const verdict = r.verdicts.find((v) => v.check === 'occludedPct')!;
    expect(verdict).toMatchObject({ outcome: 'UNKNOWN', reason: 'tie:depth' });
  });
});

const CASES = 100;
const PER_KIND = 8;

/** Fresh cases of each family, and the canary's boundary worlds, which those rarely hold. */
const SOURCES = {
  ...Object.fromEntries(
    Object.keys(FAMILIES).map((f) => [
      f,
      () => drySeeds('self-mutants', f, CASES).map((s) => generate(f, s)),
    ])
  ),
  canary: () =>
    Object.keys(CANARY_KINDS).flatMap((kind) =>
      drySeeds('self-mutants', kind, PER_KIND).map((s) => canary(kind, s))
    ),
};

it.each(SELF_MUTANTS)('the seeded oracle bug %s is caught by the twin', async (name) => {
  const counts: string[] = [];
  let total = 0;
  for (const [source, make] of Object.entries(SOURCES)) {
    const cases = make();
    const n = await caught(name, cases, twin);
    total += n;
    counts.push(`${source} ${n}/${cases.length}`);
  }
  expect(total).toBeGreaterThan(0);
  passed(`self-mutant ${name}`, '*', counts.join(', '));
});
