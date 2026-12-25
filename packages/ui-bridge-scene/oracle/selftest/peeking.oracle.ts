/** The peeking canary: only a stub that reads the expected answers scores at the ceiling. */
import { expect, it } from 'vitest';
import { blindBridge } from '../compare/blind';
import { ceilingBridge } from '../compare/ceiling';
import { runSeeds } from '../compare/run';
import { FAMILIES } from '../generator/index';
import { drySeeds, passed } from './control';

const CASES = 60;

it.each(Object.keys(FAMILIES))('%s: peeking scores 100%%, not peeking less', async (family) => {
  const seeds = drySeeds('peeking', family, CASES);
  const fails = async (bridge: typeof blindBridge) =>
    (await runSeeds(family, seeds, bridge)).filter((r) => r.outcome === 'FAIL').length;
  expect(await fails(ceilingBridge)).toBe(0);
  const blind = await fails(blindBridge);
  expect(blind).toBeGreaterThan(0);
  passed('peeking canary', family, `peeking fails 0/${CASES}, blind fails ${blind}/${CASES}`);
});
