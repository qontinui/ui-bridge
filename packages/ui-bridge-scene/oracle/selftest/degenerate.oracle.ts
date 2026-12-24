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

EXCLUDED['effect-dropped'] = EXCLUDED['actions-do-nothing'];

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
      const why = EXCLUDED[name]?.[family];
      const results = await runCases(cases, bridge);
      const fails = results.filter((r) => r.outcome === 'FAIL').length;
      // Only containment can see this one: it must be what failed.
      if (name === 'effect-dropped' && !why) {
        const classes = new Set(
          results.flatMap((r) => r.verdicts.filter((v) => v.outcome === 'FAIL').map((v) => v.class))
        );
        expect(classes).toContain('missing_effect');
        expect(classes).not.toContain('handler_calls');
      }
      process.stdout.write(`cell ${name} x ${family}: ${why ? `excluded (${why})` : fails}\n`);
      if (why) expect(fails, `${family} was excluded`).toBe(0);
      else expect(fails, family).toBeGreaterThan(0);
    }
  });
});
