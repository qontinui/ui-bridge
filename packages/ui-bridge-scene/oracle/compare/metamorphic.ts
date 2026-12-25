/**
 * Metamorphic relations (D10): a change to the world whose effect on the truth
 * is known without computing either. Each is held on the replica, so what it
 * certifies is the oracle and no bridge defect can break it.
 */
import type { EntitySpec, OracleCase, ScenerySpec, Vec3 } from '../case/schema';
import { rng } from '../generator/prng';
import { camera, toView } from '../truth/camera';
import { worldAabbCorners } from '../truth/geometry';
import { add, scale } from '../truth/math';
import { pickTruth, truth, type EntityTruth, type Expect, type World } from '../truth/replica';
import { Model } from './model';

export interface Answers {
  entities: Map<string, EntityTruth>;
  picks: Expect<string | null>[];
}

/** What is asked of a world: the replica, or a broken stand-in that a relation must catch. */
export type Answerer = (w: World, picks: [number, number][]) => Answers;

export const replicaAnswers: Answerer = (w, picks) => ({
  entities: truth(w),
  picks: picks.map(([x, y]) => pickTruth(w, x, y)),
});

const picksOf = (c: OracleCase): [number, number][] =>
  c.steps.flatMap((s): [number, number][] => (s.op === 'pick' ? [[s.x, s.y]] : []));

const ask = (c: OracleCase, answer: Answerer): Answers => answer(new Model(c).world(), picksOf(c));

const SAME_PX = 1e-6;
const isTie = (e: Expect<unknown>): boolean => !e.known && e.reason.startsWith('tie:');

/** Holds outputs to one another, and counts them: a relation that compared none held nothing. */
class Held {
  compared = 0;

  same(a: Expect<unknown>, b: Expect<unknown>): boolean {
    // A boundary world may fall either side of its margin once coordinates move.
    if (isTie(a) || isTie(b)) return true;
    // Two answers the contract leaves open say nothing about each other.
    if ([a, b].some((e) => e.known || e.among !== undefined)) this.compared++;
    return equal(a, b);
  }
}

function equal(a: Expect<unknown>, b: Expect<unknown>): boolean {
  if (!a.known || !b.known) {
    return (
      !a.known &&
      !b.known &&
      a.reason === b.reason &&
      JSON.stringify(a.among) === JSON.stringify(b.among)
    );
  }
  if (a.value === null || typeof a.value !== 'object') return a.value === b.value;
  const [p, q] = [a.value, b.value] as (Record<string, number> | null)[];
  return q !== null && Object.keys(p!).every((k) => Math.abs(p![k] - q[k]) <= SAME_PX);
}

const FIELDS = ['bounds', 'visibility', 'occludedPct', 'occludedBy'] as const;

/** The first output that differs, or `null`. `name` maps an old name to its new one. */
function difference(
  held: Held,
  before: Answers,
  after: Answers,
  name: (id: string) => string = (id) => id,
  except?: string
): string | null {
  const renamed = (e: Expect<string | null>): Expect<string | null> =>
    e.known
      ? { known: true, value: e.value === null ? null : name(e.value) }
      : { ...e, ...(e.among && { among: e.among.map((v) => v && name(v)).sort() }) };
  for (const [id, a] of before.entities) {
    if (id === except) continue;
    const b = after.entities.get(name(id));
    if (!b) return `${id} is gone`;
    for (const f of FIELDS) {
      if (!held.same(f === 'occludedBy' ? renamed(a[f]) : a[f], b[f])) return `${id} ${f}`;
    }
  }
  const pick = before.picks.findIndex((p, i) => !held.same(renamed(p), after.picks[i]));
  return pick < 0 ? null : `pick ${pick}`;
}

type Rule = (held: Held, c: OracleCase, seed: string, answer: Answerer) => string | null;

const renameIds: Rule = (held, c, _seed, answer) => {
  const next = structuredClone(c);
  const all = [...c.entities.map((e) => e.id), ...c.scenery.map((s) => s.name)];
  // Reversed ranks, so no order by name survives either.
  const names = new Map(all.map((id, i) => [id, `r${String(all.length - i).padStart(4, '0')}`]));
  const name = (id: string) => names.get(id) ?? id;
  for (const e of next.entities) e.id = name(e.id);
  for (const s of next.scenery) s.name = name(s.name);
  return difference(held, ask(c, answer), ask(next, answer), name);
};

const permuteOrder: Rule = (held, c, seed, answer) => {
  const next = structuredClone(c);
  const r = rng(`${seed}|permute`);
  const shuffle = (list: (EntitySpec | ScenerySpec)[]) => {
    for (let i = list.length - 1; i > 0; i--) {
      const j = r.int(0, i);
      [list[i], list[j]] = [list[j], list[i]];
    }
  };
  shuffle(next.entities);
  shuffle(next.scenery);
  // The shuffle may draw the order it was given: a world held to itself is no evidence.
  const order = (x: OracleCase) =>
    JSON.stringify([x.entities.map((e) => e.id), x.scenery.map((s) => s.name)]);
  if (order(next) === order(c)) return null;
  return difference(held, ask(c, answer), ask(next, answer));
};

/** A quarter turn about +y, which keeps axis-aligned boxes aligned, then a shift. */
const rigidMove: Rule = (held, c, seed, answer) => {
  const r = rng(`${seed}|move`);
  const shift: Vec3 = [r.int(-8, 8), r.int(-8, 8), r.int(-8, 8)];
  const move = ([x, y, z]: Vec3): Vec3 => add([z, y, -x], shift);
  const next = structuredClone(c);
  const root = 'moved';
  for (const s of [...next.groups, ...next.entities, ...next.scenery]) s.parent ??= root;
  next.groups.push({
    id: root,
    transform: { position: shift, rotation: [0, 90, 0], scale: [1, 1, 1] },
  });
  next.camera.position = move(c.camera.position);
  next.camera.target = move(c.camera.target);
  return difference(held, ask(c, answer), ask(next, answer));
};

/** A panel facing the camera, deeper than everything and wider than the view. */
const farOccluder: Rule = (held, c, _seed, answer) => {
  const cam = camera(c.camera, c.canvas);
  const w = new Model(c).world();
  const depths = w.bodies.flatMap((b) => worldAabbCorners(b).map((p) => toView(cam, p)[2]));
  const depth = Math.max(c.camera.near, ...depths) * 1.5 + 1;
  const reach = 2 * (c.camera.type === 'perspective' ? depth : 1);
  const corner = (x: number, y: number): Vec3 =>
    add(
      add(cam.eye, scale(cam.forward, depth)),
      add(scale(cam.right, x * reach * cam.halfW), scale(cam.up, y * reach * cam.halfH))
    );
  const next = structuredClone(c);
  next.scenery.push({
    name: 'far-panel',
    transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] },
    geometry: {
      type: 'mesh',
      vertices: [corner(-1, -1), corner(1, -1), corner(1, 1), corner(-1, 1)],
      indices: [
        [0, 1, 2],
        [0, 2, 3],
      ],
    },
    color: '#808080',
  });
  return difference(held, ask(c, answer), ask(next, answer));
};

/**
 * Hiding an entity makes it `hidden` where it was on the canvas, moves no other
 * entity's bounds, uncovers and never covers, and changes nothing for an entity
 * that had no cover. Nothing is blocked by it afterwards.
 */
const hideEntity: Rule = (held, c, seed, answer) => {
  const shown = c.entities.filter((e) => e.visible !== false);
  if (shown.length === 0) return null;
  const target = rng(`${seed}|hide`).pick(shown).id;
  const next = structuredClone({ ...c, steps: [] });
  next.entities.find((e) => e.id === target)!.visible = false;
  const before = ask({ ...c, steps: [] }, answer);
  const after = ask(next, answer);
  const was = before.entities.get(target)!;
  const now = after.entities.get(target)!;
  if (!held.same(now.bounds, { known: true, value: null })) return `${target} kept bounds`;
  const seen = was.visibility.known && ['visible', 'occluded'].includes(was.visibility.value);
  if (seen && !held.same(now.visibility, { known: true, value: 'hidden' })) {
    return `${target} is not hidden`;
  }
  for (const [id, a] of before.entities) {
    if (id === target) continue;
    const b = after.entities.get(id)!;
    if (!held.same(a.bounds, b.bounds)) return `${id} bounds`;
    const { occludedBy } = b;
    const blockers = occludedBy.known ? [occludedBy.value] : (occludedBy.among ?? []);
    if (blockers.includes(target)) return `${id} is blocked by the hidden ${target}`;
    if (!a.occludedPct.known || !b.occludedPct.known) continue;
    if ((b.occludedPct.value ?? 0) > (a.occludedPct.value ?? 0)) return `${id} gained cover`;
    if (!a.occludedPct.value && !held.same(a.visibility, b.visibility)) return `${id} visibility`;
  }
  return null;
};

export interface Holding {
  /** Why the relation does not hold for this case, or `null` when it does. */
  broken: string | null;
  /** Outputs it held to one another; ties are not counted. */
  compared: number;
}

const relation =
  (rule: Rule) =>
  (c: OracleCase, seed: string, answer: Answerer): Holding => {
    const held = new Held();
    const broken = rule(held, c, seed, answer);
    return { broken, compared: held.compared };
  };

export const RELATIONS: Record<string, ReturnType<typeof relation>> = {
  'rename-ids': relation(renameIds),
  'permute-order': relation(permuteOrder),
  'rigid-move': relation(rigidMove),
  'far-occluder': relation(farOccluder),
  'hide-entity': relation(hideEntity),
};
