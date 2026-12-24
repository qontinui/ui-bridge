/** The ceiling: a stub answering from the replica scores 100% on every family. */
import { describe, expect, it } from 'vitest';
import { ceilingBridge } from '../compare/ceiling';
import { tally } from '../compare/report';
import { runSeeds } from '../compare/run';
import { FAMILIES, seedList } from '../generator/index';
import tolerances from '../tolerances.json';

const CASES = 500;

describe('ceiling stub', () => {
  it.each(Object.keys(FAMILIES))('%s: no FAIL on 500 fresh cases', async (family) => {
    const seeds = seedList('scene-oracle-dry', 'selftest', 'ceiling', family, 'x', CASES);
    const t = tally(await runSeeds(family, seeds, ceilingBridge));
    expect(t.cases).toBe(CASES);
    expect(t.failClasses).toEqual({});
    // Every case that is judged passes; the rest are the contract's open items.
    expect(t.pass).toBe(CASES - t.unknown);
    expect(t.unknownRate).toBeLessThanOrEqual(tolerances.register['family.unknown_rate_max']);
  });
});
