/** Running cases, one at a time: mounts share React's `act`, which does not nest. */
import { generate } from '../generator/index';
import type { OracleCase } from '../case/schema';
import { runCase, type CaseResult } from './compare';
import type { Bridge } from './observation';

export async function runCases(cases: OracleCase[], bridge: Bridge): Promise<CaseResult[]> {
  const out: CaseResult[] = [];
  for (const c of cases) out.push(await runCase(c, bridge));
  return out;
}

export async function runSeeds(
  family: string,
  seeds: string[],
  bridge: Bridge
): Promise<CaseResult[]> {
  return runCases(
    seeds.map((s) => generate(family, s)),
    bridge
  );
}
