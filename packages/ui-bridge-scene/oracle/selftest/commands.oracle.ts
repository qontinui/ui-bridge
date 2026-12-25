/** The commands: when the twin is asked, and what its answer may take back. */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { OracleCase, Vec3 } from '../case/schema';
import { ceilingBridge } from '../compare/ceiling';
import { confirm, runCase } from '../compare/compare';
import type { Bridge, Observation, ObservedCamera } from '../compare/observation';
import { failureOf, shrinkHeld } from '../compare/shrink';
import { startTwin, type Twin, type TwinEntity } from '../compare/twin';
import { halfPanel } from '../generator/anchors';
import { generate } from '../generator/index';
import { main, sweep } from '../harness/commands';
import { drySeeds } from './control';

/** The twin a command run through `main` is lent, in place of one it would start. */
const lent = vi.hoisted(() => ({ twin: undefined as Twin | undefined }));
vi.mock('../compare/twin', async (original) => ({
  ...(await original<typeof import('../compare/twin')>()),
  withTwin: (work: (t: Twin) => Promise<unknown>) => work(lent.twin!),
}));

let twin: Twin;
beforeAll(() => {
  twin = startTwin();
});
afterAll(() => twin.close());

const request = (options: Record<string, string> = {}) => ({
  command: 'run',
  options,
  header: { sha: 'a', oracleVersion: 'v' },
});

type Seen = Observation['entities'][number];

/** The ceiling, each entity changed by `spoil(entity, open)`, opens counted from 0. */
function spoiling(spoil: (e: Seen, open: number) => Partial<Seen>): Bridge {
  let opens = 0;
  return {
    name: 'spoiling',
    open: async (c) => {
      const session = await ceilingBridge.open(c);
      const open = opens++;
      return {
        ...session,
        snapshot: async () => {
          const o = await session.snapshot();
          return { ...o, entities: o.entities.map((e) => ({ ...e, ...spoil(e, open) })) };
        },
      };
    },
  };
}
const shifted = (e: Seen): Partial<Seen> => ({
  bounds: e.bounds && { ...e.bounds, x: e.bounds.x + 5 },
});

/** The twin, counting what it is asked, its rects changed by `about`. */
function counting(
  about: (e: TwinEntity) => void = () => {}
): Twin & { asked: number; cases: Set<string> } {
  const t = {
    asked: 0,
    cases: new Set<string>(),
    ask: async (...args: Parameters<Twin['ask']>) => {
      t.asked++;
      t.cases.add(args[0].seed ?? args[0].id);
      const answer = await twin.ask(...args);
      Object.values(answer.entities).forEach(about);
      return answer;
    },
    close: () => {},
  };
  return t;
}
const disputing = (e: TwinEntity) => {
  if (e.bounds.known && e.bounds.value) e.bounds.value.x += 5;
};
const tying = (e: TwinEntity) => {
  e.bounds = { known: false, reason: 'tie:sub-pixel' };
};

// Of ten cases only the first is crossed, so opens 1 and later are the replica's alone.
describe('a sweep', () => {
  it('asks the twin about the first of ten passing cases only', async () => {
    const asked = counting();
    const { report } = await sweep(request(), 'basic', 10, asked, ceilingBridge);
    expect(report).toMatchObject({ pass: 10, cross: { cases: 1 } });
    expect(asked.asked).toBeGreaterThan(0);
  });

  it('asks the twin about every case that fails, and the failure stands', async () => {
    const always = spoiling(shifted);
    const { report } = await sweep(request(), 'basic', 10, counting(), always);
    expect(report).toMatchObject({ fail: 10, unreproduced: 0, cross: { cases: 10 } });
    expect(report.verdict).toBe('FAIL');
  });

  it('keeps a failure that a second run does not show', async () => {
    const once = spoiling((e, open) => (open === 1 ? shifted(e) : {}));
    const { report } = await sweep(request(), 'basic', 10, counting(), once);
    expect(report).toMatchObject({ pass: 9, fail: 1, unreproduced: 1, verdict: 'FAIL' });
    expect(report.mismatches).toMatchObject([{ outcome: 'FAIL', unreproduced: true }]);
  });

  it('takes a failure back where the twin disputes the truth', async () => {
    const always = spoiling(shifted);
    const { report } = await sweep(request(), 'basic', 10, counting(disputing), always);
    expect(report).toMatchObject({ fail: 0, unknown: 10, verdict: 'UNKNOWN' });
    expect(report.unknownReasons.truth_disputed).toBeGreaterThan(0);
  });

  it('takes a failure back where the twin sees a tie', async () => {
    const always = spoiling(shifted);
    const { report } = await sweep(request(), 'basic', 10, counting(tying), always);
    expect(report).toMatchObject({ fail: 0, unknown: 10, cross: { disputes: [] } });
    expect(report.unknownReasons['tie:sub-pixel']).toBeGreaterThan(0);
  });

  it('takes back only the disputed half of a case that also failed once', async () => {
    const both = spoiling((e, open) => ({
      ...shifted(e),
      ...(open === 1 ? { visibility: 'unmeasured' as const } : {}),
    }));
    const { results } = await sweep(request(), 'basic', 2, counting(disputing), both);
    const [, second] = results;
    expect(second).toMatchObject({ outcome: 'FAIL', unreproduced: true });
    const failed = second.verdicts.filter((v) => v.outcome === 'FAIL').map((v) => v.check);
    expect(new Set(failed)).toEqual(new Set(['visibility']));
  });

  it.each(['0', '-1', '1.5', 'true', ''])('refuses --cross-every %j', async (given) => {
    const bad = request({ 'cross-every': given });
    await expect(sweep(bad, 'basic', 1, twin, ceilingBridge)).rejects.toThrow('positive integer');
  });
});

it('a shrunk case the twin disputes is reported as it was found', async () => {
  const [seed] = drySeeds('shrink', 'basic', 1);
  const found = generate('basic', seed);
  const broken = spoiling(shifted);
  const failure = failureOf((await runCase(found, broken)).verdicts)!;
  const shared = await shrinkHeld(found, failure, broken, twin);
  expect(shared.case.entities.length).toBeLessThan(found.entities.length);
  const disputed = await shrinkHeld(found, failure, broken, counting(disputing));
  expect(disputed.case).toEqual(found);
});

it('replay asks the twin on every one of its runs', async () => {
  const once = counting();
  await runCase(halfPanel(), ceilingBridge, once);
  lent.twin = counting();
  const result = await main({ ...request({ case: 'half-panel' }), command: 'replay' });
  expect(result.text).toContain('replay 30/30');
  expect(lent.twin).toMatchObject({ asked: 30 * once.asked });
});

it('heldout asks the twin about every one of its cases', async () => {
  const asked = counting();
  lent.twin = asked;
  const options = { land: 'a'.repeat(40), cluster: 'f', family: 'basic' };
  const result = await main({ ...request(options), command: 'heldout' });
  expect(result.text).toContain('heldout 40/40');
  expect(asked.cases.size).toBe(40);
});

it('a refused frame stays a FAIL where the twin doubts the second answer', async () => {
  const framed: OracleCase = {
    ...halfPanel(),
    checks: ['camera.frame'],
    steps: [{ op: 'camera.frame', entity: 'box' }],
  };
  const refusing: Bridge = {
    name: 'refusing',
    open: async (c) => ({
      ...(await ceilingBridge.open(c)),
      cameraFrame: async () => ({ refused: 'busy' }),
    }),
  };
  const first = await runCase(framed, refusing);
  expect(first.outcome).toBe('FAIL');
  const kept = await confirm(first, framed, ceilingBridge, counting(tying));
  expect(kept).toMatchObject({ outcome: 'FAIL', unreproduced: true, cross: { ties: 1 } });
});

it('a frame judged outside the canvas is taken back where the twin sees a tie', async () => {
  const framed: OracleCase = {
    ...halfPanel(),
    checks: ['camera.frame'],
    steps: [{ op: 'camera.frame', entity: 'box' }],
  };
  const away: Bridge = {
    name: 'away',
    open: async (c) => {
      const session = await ceilingBridge.open(c);
      return {
        ...session,
        cameraFrame: async (entity) => {
          const answer = await session.cameraFrame(entity);
          const camera = answer.camera && { ...answer.camera, position: [1e4, 0, 0] as Vec3 };
          return { ...answer, camera };
        },
      };
    },
  };
  const first = await runCase(framed, away);
  expect(first.verdicts[0]).toMatchObject({ outcome: 'FAIL', class: 'not_inside_canvas' });
  const kept = await confirm(first, framed, away, counting(tying));
  expect(kept.outcome).toBe('UNKNOWN');
});

describe('a camera.frame answer that is no pose', () => {
  const framed: OracleCase = {
    ...halfPanel(),
    checks: ['camera.frame'],
    steps: [{ op: 'camera.frame', entity: 'box' }, { op: 'snapshot' }],
  };
  const answering = (change: Partial<ObservedCamera>): Bridge => ({
    name: 'answering',
    open: async (c) => {
      const session = await ceilingBridge.open(c);
      const cameraFrame = async (entity: string) => {
        const answer = await session.cameraFrame(entity);
        return answer.camera ? { ...answer, camera: { ...answer.camera, ...change } } : answer;
      };
      return { ...session, cameraFrame };
    },
  });
  const h = Math.SQRT1_2;

  it.each<[string, Partial<ObservedCamera>]>([
    ['a NaN position', { position: [NaN, 0, 0] }],
    ['a NaN orientation', { quaternion: [NaN, 0, 0, 1] }],
    ['a NaN fov', { fov: NaN }],
    ['a zero fov', { fov: 0 }],
    ['no fov', { fov: undefined }],
    ['a position lost to rounding', { position: [1e300, 0, 1e300] }],
    // type-boundary: a short position is the malformed answer under test; the type forbids it
    ['a position of two numbers', { position: [0, 0] as never }],
    ['no orientation', { quaternion: undefined }],
    ['an orientation of zeros', { quaternion: [0, 0, 0, 0] }],
    ['an orientation of huge numbers', { quaternion: [1e80, 0, 0, 1e80] }],
    ['a camera rolled a quarter turn', { quaternion: [0, 0, h, h] }],
    ['a camera upside down', { quaternion: [0, 0, 1, 0] }],
    ['a look straight down', { quaternion: [-h, 0, 0, h] }],
    [
      'a near-vertical look whose rest is lost to rounding',
      { position: [1e11, 0, 1e11], quaternion: [-Math.sin(0.785398), 0, 0, Math.cos(0.785398)] },
    ],
  ])('%s is a FAIL, with the twin and without', async (_what, change) => {
    for (const t of [undefined, twin]) {
      const r = await runCase(framed, answering(change), t);
      expect(r.verdicts[0]).toMatchObject({ outcome: 'FAIL', class: 'not_a_pose' });
    }
  });

  it('a pose far from everything is judged, and never ends the run', async () => {
    for (const x of [1e9, 1e160, 1e300]) {
      const r = await runCase(framed, answering({ position: [x, 0, 0] }), twin);
      expect(r.outcome).toBe('FAIL');
    }
  });
});
