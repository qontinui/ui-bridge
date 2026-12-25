/** Every family's checks on the real bridge: what a bridge mutant must fail. */
import { beforeAll, describe, expect, it } from 'vitest';
import type { CaseResult } from '../compare/compare';
import { runSeeds } from '../compare/run';
import families from '../families.json';
import { seedList } from '../generator/index';
import { realBridge } from '../harness/real-bridge';

const SEEDS = 60;

describe.each(Object.entries(families.families))('the real bridge on %s', (family, { checks }) => {
  let results: CaseResult[] = [];
  beforeAll(async () => {
    const seeds = seedList('scene-oracle-dry', 'selftest', 'sweep', family, 'x', SEEDS);
    results = await runSeeds(family, seeds, realBridge);
  });

  it.each(checks)('%s: judged, and never FAIL', (check) => {
    const verdicts = results.flatMap((r) => r.verdicts.filter((v) => v.check === check));
    expect(verdicts.some((v) => v.outcome === 'PASS')).toBe(true);
    expect(verdicts.filter((v) => v.outcome === 'FAIL')).toEqual([]);
  });
});
