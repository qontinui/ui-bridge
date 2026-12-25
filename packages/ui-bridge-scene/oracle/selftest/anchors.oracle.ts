/** Hand anchors: the replica, the exact tier and the real bridge at L0. */
import { describe, expect, it } from 'vitest';
import { runCase } from '../compare/compare';
import { MARGINS } from '../compare/model';
import { halfPanel, tenBoxesPoseA, tenBoxesPoseB } from '../generator/anchors';
import { bankCases } from '../harness/bank';
import { realBridge } from '../harness/real-bridge';
import { exactOccludedPct } from '../truth/exact';
import { entityTruth, world } from '../truth/replica';
import type { OracleCase } from '../case/schema';
import { passed } from './control';

function replica(c: OracleCase, id: string) {
  const w = world(c, MARGINS);
  return entityTruth(w, w.bodies.find((b) => b.entity === id)!);
}

async function bridge(c: OracleCase, id: string) {
  const session = await realBridge.open(c);
  try {
    return (await session.snapshot()).entities.find((e) => e.id === id)!;
  } finally {
    await session.close();
  }
}

/** Research F1 §2.2, §2.3 and Appendix B. */
const ANCHORS: [string, () => OracleCase, string, number, number, string][] = [
  ['pose-B plot-5', tenBoxesPoseB, 'plot-5', 74, 75.5254, 'occluder-wall'],
  ['pose-B plot-6', tenBoxesPoseB, 'plot-6', 79, 75.9272, 'occluder-wall'],
  ['half panel', halfPanel, 'box', 40, 41.8, 'half-panel'],
];

describe('hand anchors', () => {
  it.each(ANCHORS)('%s', async (name, make, id, grid, exact, by) => {
    const c = make();
    const truth = replica(c, id);
    expect(truth.occludedPct).toEqual({ known: true, value: grid });
    expect(truth.occludedBy).toEqual({ known: true, value: by });
    const w = world(c, MARGINS);
    const area = exactOccludedPct(w, w.bodies.find((b) => b.entity === id)!);
    expect(area.known).toBe(true);
    if (area.known) expect(Math.abs(area.value - exact)).toBeLessThanOrEqual(0.01);
    const observed = await bridge(c, id);
    expect(observed.occludedPct).toBe(grid);
    expect(observed.occludedBy).toBe(by);
    expect(observed.visibility).toBe('visible');
    passed(`hand anchor ${name}`, '*', `sampled ${grid}, exact ${exact}`);
  });

  it('the banked cases, pose A included, pass on the real bridge', async () => {
    const cases = bankCases();
    expect(cases.map((c) => c.id)).toContain(tenBoxesPoseA().id);
    for (const c of cases) {
      const r = await runCase(c, realBridge);
      expect(
        r.verdicts.filter((v) => v.outcome === 'FAIL'),
        c.id
      ).toEqual([]);
    }
  });

  it('the bank holds the anchors as generated', () => {
    const banked = new Map(bankCases().map((c) => [c.id, c]));
    for (const c of [tenBoxesPoseA(), tenBoxesPoseB(), halfPanel()]) {
      expect(banked.get(c.id)).toEqual(JSON.parse(JSON.stringify(c)));
    }
  });
});
