/**
 * How far the served `occludedPct` sits from the exact occluded area (D5): a
 * statistic, never a verdict. The contract promises a sampled share, not an area.
 */
import type { OracleCase } from '../case/schema';
import { exactOccludedPct } from '../truth/exact';
import { Model } from './model';
import type { Bridge } from './observation';

/** |served - exact|, in points, for each measured entity of the case's first view. */
export async function fidelityOf(c: OracleCase, bridge: Bridge): Promise<number[]> {
  const w = new Model(c).world();
  const session = await bridge.open(c);
  try {
    const out: number[] = [];
    for (const row of (await session.snapshot()).entities) {
      if (row.visibility !== 'visible' && row.visibility !== 'occluded') continue;
      const exact = exactOccludedPct(w, w.bodies.find((b) => b.entity === row.id)!);
      if (exact.known) out.push(Math.abs((row.occludedPct ?? 0) - exact.value));
    }
    return out;
  } finally {
    await session.close();
  }
}

/** The nearest-rank quantile. */
export function quantile(values: number[], q: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(q * sorted.length) - 1)];
}
