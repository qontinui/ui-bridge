/**
 * Deterministic greedy delta debugging (D11): halve the entities, remove single
 * entities, remove hazards, snap transforms, round the camera, reset the
 * canvas. A smaller case is kept only while the same check and class still FAIL.
 */
import { createHash } from 'node:crypto';
import { canonicalJson } from '../case/canonical';
import { validateCase, type OracleCase, type Vec3 } from '../case/schema';
import families from '../families.json';
import { entityTruth } from '../truth/replica';
import { runCase, type Verdict } from './compare';
import { MARGINS } from './model';
import type { Bridge } from './observation';
import type { Twin } from './twin';
import { world } from '../truth/replica';

export const SHRINK_BUDGET = { evaluations: 200, milliseconds: 60_000 };

export interface Failure {
  check: Verdict['check'];
  class: string;
}

export interface Shrunk {
  case: OracleCase;
  evaluations: number;
  fingerprint: string;
}

export function failureOf(verdicts: Verdict[]): Failure | null {
  const v = verdicts.find((x) => x.outcome === 'FAIL');
  return v ? { check: v.check, class: v.class! } : null;
}

const isFailure = (v: Verdict, f: Failure): boolean =>
  v.outcome === 'FAIL' && v.check === f.check && v.class === f.class;

/** The case with only `keep` entities, its steps and focus following. */
function without(c: OracleCase, keep: Set<string>): OracleCase {
  return {
    ...c,
    entities: c.entities.filter((e) => keep.has(e.id)),
    steps: c.steps.filter(
      (s) => !(s.op === 'entityAction' || s.op === 'camera.frame') || keep.has(s.entity)
    ),
    focus: c.focus?.filter((id) => keep.has(id)),
  };
}

const round = (v: Vec3, step: number): Vec3 => v.map((n) => Math.round(n / step) * step) as Vec3;

/** Candidate reductions of `c`, in the fixed order. */
function* candidates(c: OracleCase): Generator<OracleCase> {
  const ids = c.entities.map((e) => e.id);
  if (ids.length > 1) {
    const half = Math.ceil(ids.length / 2);
    yield without(c, new Set(ids.slice(0, half)));
    yield without(c, new Set(ids.slice(half)));
    for (const id of ids) yield without(c, new Set(ids.filter((x) => x !== id)));
  }
  for (let i = 0; i < c.scenery.length; i++) {
    yield { ...c, scenery: c.scenery.filter((_, j) => j !== i) };
  }
  for (let i = 1; i < c.steps.length; i++) {
    yield { ...c, steps: c.steps.filter((_, j) => j !== i) };
  }
  if (c.groups.length) {
    yield {
      ...c,
      groups: [],
      entities: c.entities.map((e) => ({ ...e, parent: undefined })),
      scenery: c.scenery.map((s) => ({ ...s, parent: undefined })),
    };
  }
  const snapped = (n: number) =>
    c.entities.map((e, i) =>
      i === n
        ? {
            ...e,
            transform: {
              position: round(e.transform.position, 1),
              rotation: [0, 0, 0] as Vec3,
              scale: [1, 1, 1] as Vec3,
            },
          }
        : e
    );
  for (let i = 0; i < c.entities.length; i++) yield { ...c, entities: snapped(i) };
  yield {
    ...c,
    camera: {
      ...c.camera,
      position: round(c.camera.position, 1),
      target: round(c.camera.target, 1),
    },
  };
  yield { ...c, canvas: { width: 800, height: 600, dpr: 1, left: 0, top: 0 } };
}

/** `check@version | family | class | shape`: never coordinates (D11). */
export function fingerprint(c: OracleCase, failure: Failure): string {
  const w = world(c, MARGINS);
  const graph = w.bodies
    .filter((b) => b.entity !== null)
    .flatMap((b) => {
      const by = entityTruth(w, b).occludedBy;
      const blocker = by.known && by.value ? w.bodies.find((x) => x.name === by.value) : undefined;
      return blocker ? [`${blocker.geometry.type}>${b.geometry.type}`] : [];
    })
    .sort();
  const shape = {
    entities: c.entities.length,
    kinds: [...c.entities, ...c.scenery].map((s) => s.geometry.type).sort(),
    graph,
  };
  const version = families.checks[failure.check].version;
  return createHash('sha256')
    .update(`${failure.check}@${version}|${c.family}|${failure.class}|${canonicalJson(shape)}`)
    .digest('hex')
    .slice(0, 12);
}

/**
 * Shrinks a failure without the twin, then asks it. Where it does not share the
 * failure of the small case, the case as it was found is the one to report.
 */
export async function shrinkHeld(
  original: OracleCase,
  failure: Failure,
  bridge: Bridge,
  twin: Twin
): Promise<Shrunk> {
  const small = await shrink(original, failure, bridge);
  const { verdicts } = await runCase(small.case, bridge, twin);
  if (verdicts.some((v) => isFailure(v, failure))) return small;
  return { ...small, case: original, fingerprint: fingerprint(original, failure) };
}

export async function shrink(
  original: OracleCase,
  failure: Failure,
  bridge: Bridge
): Promise<Shrunk> {
  const deadline = Date.now() + SHRINK_BUDGET.milliseconds;
  let evaluations = 0;
  let current = original;
  const stillFails = async (c: OracleCase): Promise<boolean> => {
    evaluations++;
    try {
      validateCase(c);
      const r = await runCase(c, bridge);
      return r.verdicts.some((v) => isFailure(v, failure));
    } catch {
      // A reduction that is not a world (a singular transform, say) is not smaller.
      return false;
    }
  };
  const spent = () => evaluations >= SHRINK_BUDGET.evaluations || Date.now() >= deadline;
  for (let progressed = true; progressed && !spent(); ) {
    progressed = false;
    for (const candidate of candidates(current)) {
      if (spent()) break;
      if (canonicalJson(candidate) === canonicalJson(current)) continue;
      if (await stillFails(candidate)) {
        current = candidate;
        progressed = true;
        break;
      }
    }
  }
  return { case: current, evaluations, fingerprint: fingerprint(current, failure) };
}
