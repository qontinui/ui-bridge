/** Non-vacuity: each degenerate bridge fails every family that exercises what it breaks. */
import { describe, expect, it } from 'vitest';
import { ceilingBridge } from '../compare/ceiling';
import { degenerate, DEGENERATE_NAMES, type DegenerateName } from '../compare/degenerate';
import { runCases } from '../compare/run';
import { FAMILIES, generate, seedList } from '../generator/index';

/** Cells no step of the family can expose, with why. */
const EXCLUDED: Partial<Record<DegenerateName, Record<string, string>>> = {
  'actions-do-nothing': {
    basic: 'no entityAction step',
    district: 'no entityAction step',
    'adversarial-geometry': 'no entityAction step',
  },
};

const CASES = 60;

describe('degenerate bridges', () => {
  const cells = Object.keys(FAMILIES).map((family) => ({
    family,
    cases: seedList('scene-oracle-dry', 'selftest', 'degenerate', family, 'x', CASES).map((s) =>
      generate(family, s)
    ),
  }));

  it.each(DEGENERATE_NAMES)('%s fails', async (name) => {
    const bridge = degenerate(name, ceilingBridge);
    for (const { family, cases } of cells) {
      const fails = (await runCases(cases, bridge)).filter((r) => r.outcome === 'FAIL').length;
      const why = EXCLUDED[name]?.[family];
      process.stdout.write(`cell ${name} x ${family}: ${why ? `excluded (${why})` : fails}\n`);
      if (why) expect(fails, `${family} was excluded`).toBe(0);
      else expect(fails, family).toBeGreaterThan(0);
    }
  });
});
