/** Metamorphic relations: each holds on the replica and catches an answerer that breaks it. */
import { describe, expect, it } from 'vitest';
import { RELATIONS, replicaAnswers, type Answerer } from '../compare/metamorphic';
import { FAMILIES, generate } from '../generator/index';
import type { Expect, World } from '../truth/replica';
import { drySeeds, passed, sampleSize } from './control';

const CASES = sampleSize(200);

type By = (w: World, id: string) => number;
type Field = 'bounds' | 'visibility' | 'occludedPct' | 'occludedBy' | 'pick';

/** The replica with one kind of known output moved by `by(world, id)`. */
const skewed =
  (field: Field, by: By): Answerer =>
  (w, picks) => {
    const answers = replicaAnswers(w, picks);
    const move = <T>(e: Expect<T>, id: string): Expect<T> => {
      const n = by(w, id);
      if (!e.known || n === 0) return e;
      const v = e.value as unknown;
      let value: unknown = `${v}#${n}`;
      if (field === 'occludedPct') value = ((v as number | null) ?? 0) + n;
      if (field === 'bounds') value = v && { ...v, x: (v as { x: number }).x + n };
      return { known: true, value: value as T };
    };
    if (field === 'pick') {
      answers.picks = answers.picks.map((p) => (p.known && p.value ? move(p, p.value) : p));
      return answers;
    }
    for (const [id, a] of answers.entities)
      Object.assign(a, { [field]: move<unknown>(a[field], id) });
    return answers;
  };

/** One answerer per output, so a relation that stopped comparing one is caught. */
const eachOutput = (what: string, by: By): Record<string, Answerer> =>
  Object.fromEntries(
    (['bounds', 'visibility', 'occludedPct', 'occludedBy', 'pick'] as const).map((field) => [
      `${field} depends on ${what}`,
      skewed(field, by),
    ])
  );

const hiddenIn = (w: World): string[] =>
  w.bodies.flatMap((b) => (b.entity !== null && !b.visible ? [b.entity] : []));
const everyoneShown = (w: World): World => ({
  ...w,
  bodies: w.bodies.map((b) => ({ ...b, visible: true })),
});
/** How many entities are hidden, for the ones that are not. */
const othersOfHidden: By = (w, id) => {
  const hidden = hiddenIn(w);
  return hidden.includes(id) ? 0 : hidden.length;
};

/** Per relation, answerers it must catch: each breaks one thing the relation states. */
const BROKEN: Record<string, Record<string, Answerer>> = {
  'rename-ids': eachOutput('the name', (w, id) =>
    w.bodies.some((b) => b.entity !== null && b.entity < id) ? 0 : 1
  ),
  'permute-order': eachOutput('the order', (w, id) => (w.bodies[0].entity === id ? 1 : 0)),
  'rigid-move': eachOutput('where the camera is', (w) => w.cam.eye[0]),
  'far-occluder': eachOutput('what else exists', (w) => w.bodies.length),
  'hide-entity': {
    'a hidden entity keeps its bounds': (w, picks) => {
      const answers = replicaAnswers(w, picks);
      const shown = replicaAnswers(everyoneShown(w), picks);
      for (const id of hiddenIn(w)) {
        answers.entities.get(id)!.bounds = shown.entities.get(id)!.bounds;
      }
      return answers;
    },
    'hiding moves the others': skewed('bounds', othersOfHidden),
    'hiding covers the others': skewed('occludedPct', othersOfHidden),
    'hiding changes an uncovered entity': skewed('visibility', othersOfHidden),
    'a hidden entity reads visible': (w, picks) => {
      const answers = replicaAnswers(w, picks);
      for (const a of answers.entities.values()) {
        if (a.visibility.known && a.visibility.value === 'hidden') {
          a.visibility = { known: true, value: 'visible' };
        }
      }
      return answers;
    },
    'a hidden entity still blocks': (w, picks) => {
      const answers = replicaAnswers(everyoneShown(w), picks);
      const honest = replicaAnswers(w, picks);
      for (const id of hiddenIn(w)) answers.entities.set(id, honest.entities.get(id)!);
      return answers;
    },
  },
};

describe.each(Object.keys(RELATIONS))('metamorphic %s', (name) => {
  const relation = RELATIONS[name];

  it.each(Object.keys(FAMILIES))(`holds on ${CASES} fresh cases of %s`, (family) => {
    let held = 0;
    let vacuous = 0;
    let outputs = 0;
    const broken: string[] = [];
    // A case on which nothing could be compared is no evidence, so another is drawn.
    for (const seed of drySeeds(name, family, 2 * CASES)) {
      if (held === CASES) break;
      const found = relation(generate(family, seed), seed, replicaAnswers);
      if (found.broken) broken.push(`${seed}: ${found.broken}`);
      if (found.compared === 0) vacuous++;
      else held++;
      outputs += found.compared;
    }
    expect(broken).toEqual([]);
    expect(held).toBe(CASES);
    passed(
      `metamorphic ${name}`,
      family,
      `${held}/${CASES}, ${outputs} outputs compared, ${vacuous} more cases compared none`
    );
  });

  it('catches every answerer that breaks it', () => {
    const seeds = drySeeds(name, 'basic', 60);
    const counts = Object.entries(BROKEN[name]).map(([what, answerer]) => {
      const caught = seeds.filter((s) => relation(generate('basic', s), s, answerer).broken);
      expect(caught.length, what).toBeGreaterThan(0);
      return `${what} ${caught.length}/${seeds.length}`;
    });
    passed(`metamorphic ${name} can fail`, '*', counts.join(', '));
  });
});
