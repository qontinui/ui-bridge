/** The ceiling: a stub answering from the replica scores 100% on every family. */
import { describe, expect, it } from 'vitest';
import { ceilingBridge } from '../compare/ceiling';
import { tally } from '../compare/report';
import { runSeeds } from '../compare/run';
import { FAMILIES } from '../generator/index';
import { withTwin } from '../compare/twin';
import tolerances from '../tolerances.json';
import { drySeeds, passed, sampleSize } from './control';

const CASES = sampleSize(500);

describe('ceiling stub', () => {
  it.each(Object.keys(FAMILIES))(
    '%s: no FAIL and no dispute on 500 fresh cases',
    async (family) => {
      const seeds = drySeeds('ceiling', family, CASES);
      const t = await withTwin(async (twin) =>
        tally(await runSeeds(family, seeds, ceilingBridge, twin))
      );
      expect(t.cases).toBe(CASES);
      expect(t.failClasses).toEqual({});
      // Every case that is judged passes; the rest are the contract's open items.
      expect(t.pass).toBe(CASES - t.unknown);
      expect(t.unknownRate).toBeLessThanOrEqual(tolerances.register['family.unknown_rate_max']);
      passed('ceiling', family, `${CASES}/${CASES}, ${t.unknown} UNKNOWN`);
      expect(t.cross.cases).toBe(CASES);
      expect(t.cross.disputes).toEqual([]);
      passed('twin agreement', family, `${CASES}/${CASES} cases, ${t.cross.compared} outputs`);
    }
  );
});
