/** Metamorphic relations: each holds on the replica and catches an answerer that breaks it. */
import { describe, expect, it } from 'vitest';
import { RELATIONS, replicaAnswers, type Answerer } from '../compare/metamorphic';
import { FAMILIES, generate } from '../generator/index';
import type { Expect, World } from '../truth/replica';
import { drySeeds, passed, sampleSize } from './control';

const CASES = sampleSize(200);

/** The replica with every known `occludedPct` moved by `by(world, id)`. */
const skewed =
  (by: (w: World, id: string) => number): Answerer =>
  (w, picks) => {
    const answers = replicaAnswers(w, picks);
    for (const [id, a] of answers.entities) {
      const pct: Expect<number | null> = a.occludedPct;
      if (pct.known) {
        a.occludedPct = { known: true, value: (pct.value ?? 0) + by(w, id) };
      }
    }
    return answers;
  };

const BROKEN: Record<string, Answerer> = {
  'rename-ids': skewed((w, id) =>
    w.bodies.some((b) => b.entity !== null && b.entity < id) ? 0 : 1
  ),
  'permute-order': skewed((w, id) => (w.bodies[0].entity === id ? 1 : 0)),
  'rigid-move': skewed((w) => w.cam.eye[0]),
  'far-occluder': skewed((w) => w.bodies.length),
  'hide-entity': (w, picks) => {
    const answers = replicaAnswers(w, picks);
    for (const a of answers.entities.values()) {
      if (a.visibility.known && a.visibility.value === 'hidden') {
        a.visibility = { known: true, value: 'visible' };
      }
    }
    return answers;
  },
};

describe.each(Object.keys(RELATIONS))('metamorphic %s', (name) => {
  const relation = RELATIONS[name];

  it.each(Object.keys(FAMILIES))(`holds on ${CASES} fresh cases of %s`, (family) => {
    const broken = drySeeds(name, family, CASES).flatMap((seed) => {
      const why = relation(generate(family, seed), seed, replicaAnswers);
      return why ? [`${seed}: ${why}`] : [];
    });
    expect(broken).toEqual([]);
    passed(`metamorphic ${name}`, family, `${CASES}/${CASES}`);
  });

  it('catches an answerer that breaks it', () => {
    const seeds = drySeeds(name, 'basic', 20);
    const caught = seeds.filter((s) => relation(generate('basic', s), s, BROKEN[name]));
    expect(caught.length).toBeGreaterThan(0);
  });
});
