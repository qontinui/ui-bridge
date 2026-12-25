/** The same seeds give byte-identical reports. */
import { describe, expect, it } from 'vitest';
import { familyReport, serialise } from '../compare/report';
import { runSeeds } from '../compare/run';
import { FAMILIES } from '../generator/index';
import { realBridge } from '../harness/real-bridge';
import { drySeeds, passed } from './control';

/** 500 seeds in all, spread over the families. */
const PER_FAMILY = 125;

async function report(): Promise<string> {
  const families: Record<string, unknown> = {};
  for (const family of Object.keys(FAMILIES)) {
    const seeds = drySeeds('determinism', family, PER_FAMILY);
    families[family] = familyReport(await runSeeds(family, seeds, realBridge));
  }
  return serialise(families);
}

describe('determinism', () => {
  it('two runs of 500 seeds are byte-identical', async () => {
    const first = await report();
    expect(first.length).toBeGreaterThan(1000);
    expect((await report()) === first).toBe(true);
    for (const family of Object.keys(FAMILIES)) {
      passed('determinism', family, `${PER_FAMILY} seeds twice, byte-identical`);
    }
  });
});
