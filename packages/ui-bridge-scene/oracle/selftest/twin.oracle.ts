/** The Python twin: its own tests, what a dispute does, and the oracle's seeded bugs. */
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ceilingBridge } from '../compare/ceiling';
import { runCase } from '../compare/compare';
import { DISPUTED, interpreter, startTwin, type Twin } from '../compare/twin';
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
const saying = (occludedPct: object): Twin => ({
  ask: async (...args) => {
    const answer = await twin.ask(...args);
    const box = { ...answer.entities.box, occludedPct } as (typeof answer.entities)['box'];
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
