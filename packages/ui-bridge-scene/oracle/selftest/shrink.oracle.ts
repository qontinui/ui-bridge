/** The shrinker keeps the failure and reduces the world, the same way every time. */
import { describe, expect, it } from 'vitest';
import { ceilingBridge } from '../compare/ceiling';
import { runCase } from '../compare/compare';
import { degenerate } from '../compare/degenerate';
import { failureOf, shrink } from '../compare/shrink';
import { tenBoxesPoseB } from '../generator/anchors';

describe('shrink', () => {
  it('reduces a failing ten-box world to one entity, deterministically', async () => {
    const bridge = degenerate('bounds-shifted-1px', ceilingBridge);
    const c = tenBoxesPoseB();
    const failure = failureOf((await runCase(c, bridge)).verdicts)!;
    expect(failure).toEqual({ check: 'bounds', class: 'bounds' });
    const small = await shrink(c, failure, bridge);
    expect(small.case.entities).toHaveLength(1);
    expect(small.fingerprint).toMatch(/^[0-9a-f]{12}$/);
    expect(await shrink(c, failure, bridge)).toEqual(small);
  });
});
