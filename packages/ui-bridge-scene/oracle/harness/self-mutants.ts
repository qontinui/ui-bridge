/** The oracle's own seeded bugs (D10), and whether the twin notices each. */
import type { OracleCase } from '../case/schema';
import { CrossCheck, type Twin } from '../compare/twin';
import { MARGINS, Model } from '../compare/model';
import type * as Replica from '../truth/replica';
import mutants from './self-mutants.json';

export type SelfMutant = keyof typeof mutants;
export const SELF_MUTANTS = Object.keys(mutants) as SelfMutant[];

/** `truth/replica` with the seeded bug, loaded beside the sound one (`swap-plugin.ts`). */
const LOAD: Record<SelfMutant, () => Promise<typeof Replica>> = {
  'rounding-mode': () => import('../truth/replica?self-mutant=rounding-mode'),
  'y-flip-dropped': () => import('../truth/replica?self-mutant=y-flip-dropped'),
  'near-clip-skipped': () => import('../truth/replica?self-mutant=near-clip-skipped'),
  'nearest-hit-inverted': () => import('../truth/replica?self-mutant=nearest-hit-inverted'),
};

/** How many of `made` the broken replica and the twin answer differently. */
export async function caught(name: SelfMutant, made: OracleCase[], twin: Twin): Promise<number> {
  const broken = await LOAD[name]();
  let cases = 0;
  for (const one of made) {
    const { c } = new Model(one);
    const w = broken.world(c, MARGINS);
    const cross = new CrossCheck(twin);
    const { entities } = await twin.ask(c);
    for (const b of w.bodies) {
      if (b.entity !== null) cross.entity(b.entity, broken.entityTruth(w, b), entities[b.entity]);
    }
    if (cross.disputes.length) cases++;
  }
  return cases;
}
