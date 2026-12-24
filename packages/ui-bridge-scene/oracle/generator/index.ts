/** Case generation: seeds, the margin rule and the families. */
import { createHash } from 'node:crypto';
import { validateCase, type OracleCase } from '../case/schema';
import { Model } from '../compare/model';
import { sampleClearance, truth } from '../truth/replica';
import { adversarial } from './adversarial';
import { basic } from './basic';
import { CANARY_KINDS } from './canary';
import { district } from './district';
import { entitiesActions } from './entities-actions';
import { rng, type Rng } from './prng';

export const FAMILIES: Record<string, (r: Rng, seed: string) => OracleCase> = {
  basic,
  district,
  'adversarial-geometry': adversarial,
  'entities-actions': entitiesActions,
};

/** The device-pixel clearance a grid sample keeps from any outline (D11 margin rule). */
export const MARGIN_DEVICE_PX = 0.01;

/**
 * Whether any state the case passes through sits on a geometric boundary: a
 * grid sample within the margin of an outline, or two surfaces at one depth.
 * Both are measure-zero placements that decide every check of an entity. Two
 * blockers with equal counts are not one: that is a common world in which only
 * `occludedBy` is open, so it is kept and counted as `tie_unjudged`.
 */
export function hasTie(c: OracleCase): boolean {
  const model = new Model(c);
  for (const step of model.c.steps) {
    if (step.op === 'camera.set') model.setCamera(step);
    else if (step.op === 'entityAction') model.applyAction(step);
    else if (step.op === 'camera.frame') break;
    const w = model.world();
    if (sampleClearance(w) <= MARGIN_DEVICE_PX) return true;
    for (const t of truth(w).values()) {
      for (const e of [t.visibility, t.occludedPct, t.occludedBy]) {
        if (!e.known && e.reason.startsWith('tie:')) return true;
      }
    }
  }
  return false;
}

export interface Generated {
  case: OracleCase;
  /** Worlds drawn and rejected for a tie before this one. */
  redraws: number;
}

/**
 * The case for a seed. The margin rule redraws a world that holds a tie,
 * except where the hazard is a deliberate tie; `generator/canary.ts` covers
 * ties on purpose.
 */
export function generateWithRedraws(family: string, seed: string): Generated {
  const make = FAMILIES[family];
  if (!make) throw new Error(`unknown family ${family}`);
  const r = rng(seed);
  for (let attempt = 0; attempt < 200; attempt++) {
    const c = make(r, seed);
    const deliberate = c.hazards.some((h) => h === 'edge-tie' || h === 'coplanar');
    if (deliberate || !hasTie(c)) return { case: validateCase(c), redraws: attempt };
  }
  throw new Error(`no case within the margin rule for seed ${seed}`);
}

export const generate = (family: string, seed: string): OracleCase =>
  generateWithRedraws(family, seed).case;

export function canary(kind: string, seed: string): OracleCase {
  const make = CANARY_KINDS[kind];
  if (!make) throw new Error(`unknown canary ${kind}`);
  return validateCase({ ...make(rng(seed), seed), hazards: [`canary:${kind}`] });
}

const createSeed = (parts: string[]): string =>
  createHash('sha256').update(parts.join('|')).digest('hex');

/** Fresh seeds exist only after the commit (D11). */
export function seedList(
  stream: 'scene-oracle' | 'scene-oracle-dry',
  headSha: string,
  runId: string,
  family: string,
  oracleVersion: string,
  count: number
): string[] {
  return Array.from({ length: count }, (_, i) =>
    createSeed([stream, headSha, runId, family, oracleVersion, String(i)])
  );
}
