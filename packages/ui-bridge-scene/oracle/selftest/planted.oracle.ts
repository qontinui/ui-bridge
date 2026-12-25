/**
 * One planted wrong answer per check, and per failure class of `action` and
 * the camera checks. Each must be FAIL under that exact check and class: a
 * judge that always passes is caught here, whatever else fails around it.
 */
import { describe, expect, it } from 'vitest';
import { CHECKS, type CheckName, type OracleCase, type Step } from '../case/schema';
import { ceilingBridge } from '../compare/ceiling';
import { outcomeOf, runCase, type Verdict } from '../compare/compare';
import { familyReport, serialise, tally } from '../compare/report';
import type {
  ActionReport,
  Bridge,
  BridgeSession,
  Observation,
  ObservedEntity,
} from '../compare/observation';
import { halfPanel } from '../generator/anchors';
import { canary } from '../generator/index';
import { pickAnswer } from '../harness/real-bridge';

/** The half panel, with a second entity, actions, a pick and camera moves. */
function world(): OracleCase {
  const c = halfPanel();
  c.entities[0].state = { values: { level: 1 } };
  c.entities[0].actions = [
    { id: 'raise', effect: 'write', rule: { type: 'setValue', key: 'level', value: 2 } },
  ];
  c.entities.push({
    ...c.entities[0],
    id: 'other',
    label: 'Other',
    transform: { position: [3, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] },
    state: { values: { level: 7 } },
  });
  c.steps = [
    { op: 'snapshot' },
    { op: 'pick', x: 430, y: 440 },
    { op: 'entityAction', entity: 'box', action: 'raise', params: {} },
    { op: 'camera.set', position: [1, 1, 6], target: [0, 0, 0] },
    { op: 'camera.frame', entity: 'box' },
  ] satisfies Step[];
  c.checks = [...CHECKS];
  return c;
}

type Plant = (s: BridgeSession) => Partial<BridgeSession>;

const planted = (plant: Plant): Bridge => ({
  name: 'planted',
  async open(c) {
    const s = await ceilingBridge.open(c);
    return { ...s, ...plant(s) };
  },
});

const box =
  (change: (e: ObservedEntity) => Partial<ObservedEntity>): Plant =>
  (s) => ({
    async snapshot(): Promise<Observation> {
      const o = await s.snapshot();
      return {
        ...o,
        entities: o.entities.map((e) => (e.id === 'box' ? { ...e, ...change(e) } : e)),
      };
    },
  });

const report =
  (change: Partial<ActionReport>): Plant =>
  (s) => ({ entityAction: async (step) => ({ ...(await s.entityAction(step)), ...change }) });

/** Runs the action or not, then adds a change nobody declared. */
const effects =
  (apply: boolean, extra: boolean): Plant =>
  (s) => {
    let done = false;
    return {
      async entityAction(step) {
        done = true;
        if (apply) return s.entityAction(step);
        return { success: true, handlerCalls: 1, fabricatedPrediction: false };
      },
      async snapshot() {
        const o = await s.snapshot();
        if (!done || !extra) return o;
        return {
          ...o,
          entities: o.entities.map((e) =>
            e.id === 'other' ? { ...e, values: { ...e.values, level: 8 } } : e
          ),
        };
      },
    };
  };

const PLANTS: [string, CheckName, string, Plant][] = [
  [
    'a missing entity',
    'census',
    'census',
    (s) => ({
      async snapshot() {
        const o = await s.snapshot();
        return { ...o, entities: o.entities.filter((e) => e.id !== 'other') };
      },
    }),
  ],
  ['a wrong state value', 'state', 'state', box(() => ({ values: { level: 99 } }))],
  [
    'bounds 0.02 px off',
    'bounds',
    'bounds',
    box((e) => ({ bounds: { ...e.bounds!, x: e.bounds!.x + 0.02 } })),
  ],
  ['a wrong visibility', 'visibility', 'visibility', box(() => ({ visibility: 'occluded' }))],
  ['a wrong percentage', 'occludedPct', 'occludedPct', box(() => ({ occludedPct: 41 }))],
  ['a wrong blocker', 'occludedBy', 'occludedBy', box(() => ({ occludedBy: 'other' }))],
  ['a wrong pick', 'pick', 'pick', () => ({ pick: async () => ({ entityId: 'other' }) })],
  ['a malformed pick', 'pick', 'pick', () => ({ pick: async () => pickAnswer({}) })],
  [
    'a camera that did not move',
    'camera.set',
    'pose',
    (s) => ({ cameraSet: async () => ({ camera: (await s.snapshot()).camera }) }),
  ],
  [
    'a refused camera.set',
    'camera.set',
    'refused',
    () => ({ cameraSet: async () => ({ refused: 'NO' }) }),
  ],
  [
    'bounds outside the canvas',
    'camera.frame',
    'not_inside_canvas',
    (s) => ({
      cameraFrame: async (entity) => ({
        ...(await s.cameraFrame(entity)),
        bounds: { x: -50, y: 0, width: 10, height: 10 },
      }),
    }),
  ],
  [
    'a refused camera.frame',
    'camera.frame',
    'refused',
    () => ({ cameraFrame: async () => ({ refused: 'NO' }) }),
  ],
  ['a refused action', 'action', 'refused', report({ success: false, refused: 'NO' })],
  ['a handler run twice', 'action', 'handler_calls', report({ handlerCalls: 2 })],
  [
    'an invented effect verdict',
    'action',
    'fabricated_prediction',
    report({ fabricatedPrediction: true }),
  ],
  ['a dropped effect', 'action', 'missing_effect', effects(false, false)],
  ['an undeclared change', 'action', 'extra_effect', effects(true, true)],
  ['the wrong change', 'action', 'both', effects(false, true)],
];

const failures = (verdicts: Verdict[]) =>
  verdicts.filter((v) => v.outcome === 'FAIL').map((v) => `${v.check}:${v.class}`);

describe('planted wrong answers', () => {
  it('the unplanted world passes every check', async () => {
    const r = await runCase(world(), ceilingBridge);
    expect(r.verdicts.filter((v) => v.outcome !== 'PASS')).toEqual([]);
    expect(new Set(r.verdicts.map((v) => v.check))).toEqual(new Set(CHECKS));
  });

  it('every check has a plant', () => {
    expect(new Set(PLANTS.map(([, check]) => check))).toEqual(new Set(CHECKS));
  });

  it.each(PLANTS)('%s fails as %s:%s', async (_name, check, cls, plant) => {
    const r = await runCase(world(), planted(plant));
    expect(failures(r.verdicts)).toContain(`${check}:${cls}`);
  });

  // type-boundary: a null occludedPct is the malformed answer under test; the type forbids it
  it.each([Number.NaN, -0.5, null as unknown as number])(
    'occludedPct %s is not "no cover"',
    async (value) => {
      const c = world();
      const other = (s: BridgeSession): Partial<BridgeSession> => ({
        async snapshot() {
          const o = await s.snapshot();
          return {
            ...o,
            entities: o.entities.map((e) => (e.id === 'other' ? { ...e, occludedPct: value } : e)),
          };
        },
      });
      expect(failures((await runCase(c, planted(other))).verdicts)).toContain(
        'occludedPct:occludedPct'
      );
    }
  );

  it('an unobservable effect is blind, not absent', async () => {
    const c = world();
    const hidden: Plant = (s) => ({
      async snapshot() {
        const o = await s.snapshot();
        return { ...o, entities: o.entities.map((e) => ({ ...e, values: undefined })) };
      },
    });
    const r = await runCase({ ...c, checks: ['action'] }, planted(hidden));
    expect(r.verdicts.filter((v) => v.outcome === 'UNKNOWN').map((v) => v.reason)).toEqual([
      'blind',
    ]);
  });
});

describe('a tie in occludedBy', () => {
  /** A canary world's tie, run as an ordinary case with all its checks. */
  function tied(): OracleCase {
    const c = canary('name-tie', 'planted');
    c.hazards = [];
    c.focus = undefined;
    c.checks = [...CHECKS];
    return c;
  }

  it('an answer inside the set is unjudged for that check only, never a PASS', async () => {
    const r = await runCase(tied(), ceilingBridge);
    const by = r.verdicts.filter((v) => v.check === 'occludedBy');
    expect(by.map((v) => [v.outcome, v.tieUnjudged])).toEqual([['UNKNOWN', true]]);
    expect(r.outcome).toBe('PASS');
  });

  it('an answer outside the set is FAIL', async () => {
    const wrong: Plant = (s) => ({
      async snapshot() {
        const o = await s.snapshot();
        return { ...o, entities: o.entities.map((e) => ({ ...e, occludedBy: 'elsewhere' })) };
      },
    });
    const r = await runCase(tied(), planted(wrong));
    expect(failures(r.verdicts)).toEqual(['occludedBy:occludedBy']);
  });

  it('is counted in the report', async () => {
    const t = tally([await runCase(tied(), ceilingBridge)]);
    expect(t.tie_unjudged).toEqual({ count: 1, of: 1 });
    expect(t.casesWithTie).toBe(1);
  });

  it('on purpose (the canary) reads UNKNOWN as a case', async () => {
    expect((await runCase(canary('name-tie', 'planted'), ceilingBridge)).outcome).toBe('UNKNOWN');
  });
});

describe('case validation', () => {
  it.each([
    ['an unknown focus id', { focus: ['nobody'] }, /nobody/],
    ['an empty focus', { focus: [] }, /focus/],
    ['no checks', { checks: [] }, /checks/],
  ])('refuses %s', async (_name, change, message) => {
    const { validateCase } = await import('../case/schema');
    expect(() => validateCase({ ...world(), ...change })).toThrow(message);
  });
});

describe('a case outcome', () => {
  const verdict = (outcome: Verdict['outcome'], tieUnjudged?: boolean): Verdict => ({
    step: 0,
    check: 'occludedBy',
    criterion: 'SB-C5',
    outcome,
    tieUnjudged,
  });
  const pass = verdict('PASS');
  const open = verdict('UNKNOWN');
  const tie = verdict('UNKNOWN', true);
  const fail = verdict('FAIL');
  const ordinary = halfPanel();
  const deliberate = { ...halfPanel(), hazards: ['canary:name-tie'] };

  it.each([
    ['PASS with an ordinary UNKNOWN', ordinary, [pass, open], 'UNKNOWN'],
    ['PASS with an unjudged tie', ordinary, [pass, tie], 'PASS'],
    ['PASS with an ordinary UNKNOWN, canary', deliberate, [pass, open], 'UNKNOWN'],
    ['PASS with an unjudged tie, canary', deliberate, [pass, tie], 'UNKNOWN'],
    ['a tie and nothing judged', ordinary, [tie], 'UNKNOWN'],
    ['FAIL beside an UNKNOWN', ordinary, [pass, open, fail], 'FAIL'],
    ['FAIL beside a tie', ordinary, [pass, tie, fail], 'FAIL'],
    ['FAIL beside a tie, canary', deliberate, [tie, fail], 'FAIL'],
  ])('%s reads %s', (_name, c, verdicts, want) => {
    expect(outcomeOf(c, verdicts)).toBe(want);
  });
});

describe('report', () => {
  it('counts only checks with a blocker against ties', async () => {
    // Two entities are read; only `box` has something in front of it.
    const r = await runCase(world(), ceilingBridge);
    const by = r.verdicts.filter((v) => v.check === 'occludedBy');
    expect(by.length).toBeGreaterThan(by.filter((v) => v.blocked).length);
    expect(tally([r]).tie_unjudged).toEqual({ count: 0, of: by.filter((v) => v.blocked).length });
  });

  it.each([Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])(
    'serialises a FAIL on a %s answer',
    async (value) => {
      const bad = box((e) => ({ occludedPct: value, bounds: { ...e.bounds!, width: value } }));
      const report = familyReport([await runCase(world(), planted(bad))]);
      expect(report.verdict).toBe('FAIL');
      expect(serialise(report)).toContain(`"${value}"`);
    }
  );
});
