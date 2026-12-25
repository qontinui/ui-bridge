/** Running cases, one at a time: mounts share React's `act`, which does not nest. */
import { generate } from '../generator/index';
import type { OracleCase } from '../case/schema';
import { runCase, type CaseResult } from './compare';
import type { Bridge } from './observation';
import type { Twin } from './twin';

export async function runCases(
  cases: OracleCase[],
  bridge: Bridge,
  twin?: Twin
): Promise<CaseResult[]> {
  const out: CaseResult[] = [];
  for (const c of cases) out.push(await runCase(c, bridge, twin));
  return out;
}

export async function runSeeds(
  family: string,
  seeds: string[],
  bridge: Bridge,
  twin?: Twin
): Promise<CaseResult[]> {
  return runCases(
    seeds.map((s) => generate(family, s)),
    bridge,
    twin
  );
}
