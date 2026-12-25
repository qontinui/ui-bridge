/** K, the fresh seeds a run draws, shows every measured bridge bug with probability >= 0.95. */
import { describe, expect, it } from 'vitest';
import { MEASURED, bound, probability, rateAtLeast } from '../compare/detection';
import families from '../families.json';
import { inputsDigest } from '../harness/measure';
import mutants from '../mutants.json';
import { passed } from './control';

const K = Object.fromEntries(Object.keys(families.families).map((f) => [f, families.freshSeeds]));
/** Families draw no world that steps time or reads a token, so fixed worlds kill these. */
const FIXED = 'oracle/selftest/time.bridge.oracle.ts';

describe('detection power', () => {
  it('every killed mutant is measured, or pinned to a fixed world', () => {
    const owed = Object.entries(mutants).flatMap(([name, m]) =>
      'survives' in m || m.requiredFile === FIXED ? [] : [name]
    );
    expect(MEASURED.map((m) => m.name).sort()).toEqual(owed.sort());
  });

  // Run `scene-oracle.mjs detect --write` when this refuses a rate.
  it('every rate was measured on the worlds, tolerances and mutant of today', () => {
    expect(MEASURED.map((m) => `${m.name} ${m.detection.inputs}`)).toEqual(
      MEASURED.map((m) => `${m.name} ${inputsDigest(m.name)}`)
    );
    expect(new Set(MEASURED.map((m) => m.detection.inputs)).size).toBe(MEASURED.length);
    passed('detection inputs are current', '*', `${MEASURED.length} rates`);
  });

  it.each(MEASURED)('K shows $name', ({ name, detection }) => {
    expect(Object.keys(detection.failing).sort()).toEqual(Object.keys(K).sort());
    const p = probability(detection, K);
    expect(p).toBeGreaterThanOrEqual(0.95);
    passed(
      `detection ${name}`,
      '*',
      `probability >= ${p.toFixed(3)} in ${families.freshSeeds} seeds a family`
    );
  });

  it('the bound is the weakest class, and falls with the seeds', () => {
    expect(bound(K).probability).toBe(
      Math.min(...MEASURED.map((m) => probability(m.detection, K)))
    );
    const tenth = Object.fromEntries(Object.entries(K).map(([f, n]) => [f, n / 10]));
    expect(bound(tenth).probability).toBeGreaterThan(0);
    expect(bound(tenth).probability).toBeLessThan(bound(K).probability);
    expect(probability({ seeds: 100, inputs: '', failing: {} }, K)).toBe(0);
  });

  it('a rate is never read above what was seen', () => {
    expect(rateAtLeast(0, 100)).toBe(0);
    expect(rateAtLeast(1, 100)).toBeLessThan(0.01);
    expect(rateAtLeast(100, 100)).toBeGreaterThan(0.97);
    expect(rateAtLeast(100, 100)).toBeLessThan(1);
  });
});
