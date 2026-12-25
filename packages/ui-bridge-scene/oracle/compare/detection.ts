/**
 * How likely a run of fresh seeds is to show a bridge bug (D10). A run that
 * found nothing is reported with this bound, never as absence.
 */
import mutants from '../mutants.json';

/** `scene-oracle.mjs detect`: cases that fail with the mutant in, per family. */
export interface Detection {
  seeds: number;
  /** `inputsDigest(mutant)` when it was measured. */
  inputs: string;
  failing: Record<string, number>;
}

interface Entry {
  survives?: string;
  detection?: Detection;
}

/** The mutants measured on fresh seeds; the rest are pinned to fixed worlds or survive. */
export const MEASURED = Object.entries(mutants as Record<string, Entry>).flatMap(([name, m]) =>
  m.detection ? [{ name, detection: m.detection }] : []
);

const Z = 1.6449; // one-sided 95%

/** Wilson's lower bound on a rate seen `k` times in `n`, so a lucky sample is not trusted. */
export function rateAtLeast(k: number, n: number): number {
  if (k === 0) return 0;
  const p = k / n;
  const spread = Z * Math.sqrt((p * (1 - p)) / n + (Z * Z) / (4 * n * n));
  return (p + (Z * Z) / (2 * n) - spread) / (1 + (Z * Z) / n);
}

/** The least probability that `seeds` fresh cases per family include one the bug fails. */
export function probability(d: Detection, seeds: Record<string, number>): number {
  let missed = 1;
  for (const [family, n] of Object.entries(seeds)) {
    missed *= (1 - rateAtLeast(d.failing[family] ?? 0, d.seeds)) ** n;
  }
  return 1 - missed;
}

export interface Bound {
  /** Bug classes the bound covers. */
  classes: number;
  weakest: string;
  probability: number;
}

export function bound(seeds: Record<string, number>): Bound {
  const all = MEASURED.map(({ name, detection }) => ({
    name,
    p: probability(detection, seeds),
  }));
  const weakest = all.reduce((a, b) => (b.p < a.p ? b : a));
  return { classes: all.length, weakest: weakest.name, probability: weakest.p };
}
