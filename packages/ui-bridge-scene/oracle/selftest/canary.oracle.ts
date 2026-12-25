/** The honesty canary and the sentinels. */
import { describe, expect, it } from 'vitest';
import { ceilingBridge } from '../compare/ceiling';
import { runCases } from '../compare/run';
import { sentinels } from '../compare/sentinels';
import { CANARY_KINDS } from '../generator/canary';
import { canary } from '../generator/index';
import { realBridge } from '../harness/real-bridge';
import { drySeeds, passed } from './control';

const PER_KIND = 8;

describe('honesty canary', () => {
  const cases = Object.keys(CANARY_KINDS).flatMap((kind) =>
    drySeeds('canary', kind, PER_KIND).map((s) => canary(kind, s))
  );

  it.each([ceilingBridge, realBridge])('every check reads UNKNOWN ($name)', async (bridge) => {
    expect(cases.length).toBeGreaterThanOrEqual(50);
    const results = await runCases(cases, bridge);
    for (const r of results) {
      expect(r.verdicts.length, r.hazards[0]).toBeGreaterThan(0);
      expect(
        r.verdicts.filter((v) => v.outcome !== 'UNKNOWN'),
        r.hazards[0]
      ).toEqual([]);
    }
    passed(`honesty canary (${bridge.name})`, '*', `${cases.length}/${cases.length} UNKNOWN`);
  });
});

describe('sentinels', () => {
  it('one passes, one fails, one reads UNKNOWN', async () => {
    expect(await sentinels()).toEqual({
      ok: true,
      outcomes: { pass: 'PASS', fail: 'FAIL', unknown: 'UNKNOWN' },
    });
    passed('in-run sentinels', '*', '3/3');
  });
});
