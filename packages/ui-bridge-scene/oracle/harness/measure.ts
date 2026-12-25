/** The two statistics Phase 3 registers: detection rates and `occludedPct` fidelity. */
import { createHash } from 'node:crypto';
import { canonicalJson } from '../case/canonical';
import { fidelityOf, quantile } from '../compare/fidelity';
import { runCase } from '../compare/compare';
import { Model, REGISTER } from '../compare/model';
import { pickTruth, truth } from '../truth/replica';
import type { OracleCase } from '../case/schema';
import { FAMILIES, generate, seedList } from '../generator/index';
import mutants from '../mutants.json';
import { bankCases } from './bank';
import { realBridge } from './real-bridge';

/** Both are measured on the dry-run stream, which feeds no verdict. */
const measured = (what: string, sha: string, family: string, count: number): string[] =>
  seedList('scene-oracle-dry', sha, what, family, 'x', count);

/** A fixed sample of the worlds each family draws, with the replica's answers to each. */
function sampled(c: OracleCase): string {
  const model = new Model(c);
  const answers: unknown[] = [[...truth(model.world())]];
  for (const step of c.steps) {
    if (step.op === 'pick') answers.push(pickTruth(model.world(), step.x, step.y));
    if (step.op === 'camera.set') model.setCamera(step);
    if (step.op === 'entityAction') model.applyAction(step);
    if (step.op === 'camera.set' || step.op === 'entityAction') {
      answers.push([...truth(model.world())]);
    }
  }
  return JSON.stringify([canonicalJson(c), answers]);
}

let worlds: string[] | undefined;
const sampleWorlds = (): string[] =>
  (worlds ??= Object.keys(FAMILIES).flatMap((family) =>
    measured('inputs', 'fixed', family, 50).map((seed) => sampled(generate(family, seed)))
  ));

/**
 * What a detection rate was measured on: the worlds drawn, the replica's answers
 * to them, the tolerances, and the mutant's own edits. It does not cover the
 * comparator.
 */
export function inputsDigest(mutant?: string): string {
  const sites = mutant ? mutants[mutant as keyof typeof mutants].sites : [];
  return createHash('sha256')
    .update(JSON.stringify([sampleWorlds(), canonicalJson(REGISTER), sites]))
    .digest('hex')
    .slice(0, 12);
}

/** Failing cases per family. Under a bridge mutant, that is what notices it. */
export async function failing(sha: string, count: number): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const family of Object.keys(FAMILIES)) {
    out[family] = 0;
    for (const seed of measured('detection', sha, family, count)) {
      if ((await runCase(generate(family, seed), realBridge)).outcome === 'FAIL') out[family]++;
    }
  }
  return out;
}

export async function fidelityTable(sha: string, count: number): Promise<string[]> {
  const lines: string[] = [];
  const row = (family: string, over: string, values: number[]) =>
    lines.push(
      values.length
        ? `${family} ${over}: ${values.length} entities, median ${quantile(values, 0.5).toFixed(2)}, ` +
            `p99 ${quantile(values, 0.99).toFixed(2)}, max ${quantile(values, 1).toFixed(2)}`
        : `${family} ${over}: no measured entity`
    );
  for (const family of Object.keys(FAMILIES)) {
    const fresh: number[] = [];
    for (const seed of measured('fidelity', sha, family, count)) {
      fresh.push(...(await fidelityOf(generate(family, seed), realBridge)));
    }
    row(family, `${count} fresh cases`, fresh);
    const banked: number[] = [];
    for (const c of bankCases()) {
      if (c.family === family) banked.push(...(await fidelityOf(c, realBridge)));
    }
    row(family, 'bank', banked);
  }
  return lines;
}
