/**
 * SB-C2 where a box is outside the camera's frustum. Generated cases reach few
 * of these worlds, so each is written by hand, and the replica and the twin are
 * both held to the contract's answer rather than to each other.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  CASE_SCHEMA,
  type CameraSpec,
  type EntitySpec,
  type OracleCase,
  type Vec3,
} from '../case/schema';
import { ceilingBridge } from '../compare/ceiling';
import { runCase } from '../compare/compare';
import { Model } from '../compare/model';
import { startTwin, type Twin } from '../compare/twin';
import { rng } from '../generator/prng';
import { convexHull, disjoint, type Pt } from '../truth/clip';
import { entityTruth, pickTruth, placement } from '../truth/replica';

let twin: Twin;
beforeAll(() => {
  twin = startTwin();
});
afterAll(() => twin.close());

type Perspective = Extract<CameraSpec, { type: 'perspective' }>;
type Orthographic = Extract<CameraSpec, { type: 'orthographic' }>;

/** Looks along -z from z = 6; the near plane is at z = 5. */
const front: Perspective = {
  type: 'perspective',
  position: [0, 0, 6],
  target: [0, 0, 0],
  fov: 90,
  near: 1,
  far: 100,
};
const oblique: Perspective = { ...front, position: [5, 5, 6], fov: 60, near: 0.1 };
/** Sees |x| and |y| up to 5. */
const flat: Orthographic = {
  type: 'orthographic',
  position: [0, 0, 10],
  target: [0, 0, 0],
  halfHeight: 5,
  near: 0.1,
  far: 14,
};

function box(
  camera: CameraSpec,
  position: Vec3,
  size: Vec3,
  extra: Partial<EntitySpec> & { rotation?: Vec3 } = {}
): OracleCase {
  const { rotation = [0, 0, 0], ...spec } = extra;
  return {
    schema: CASE_SCHEMA,
    family: 'adversarial-geometry',
    id: 'outside-the-frustum',
    sceneId: 'frustum',
    canvas: { width: 800, height: 800, dpr: 1, left: 0, top: 0 },
    camera,
    clock: { tick: 0, rule: 'static' },
    groups: [],
    entities: [
      {
        id: 'box',
        kind: 'box',
        label: 'Box',
        transform: { position, rotation, scale: [1, 1, 1] },
        geometry: { type: 'box', size },
        color: '#808080',
        ...spec,
      },
    ],
    scenery: [],
    steps: [{ op: 'snapshot' }],
    checks: ['bounds', 'visibility', 'occludedPct', 'occludedBy'],
    hazards: [],
  };
}

async function answers(c: OracleCase) {
  const model = new Model(c);
  const w = model.world();
  const where = placement(w, w.bodies[0]);
  const replica = entityTruth(w, w.bodies[0]);
  const second = (await twin.ask(model.c)).entities.box;
  const { cross } = await runCase(c, ceilingBridge, twin);
  return { where, replica, second, disputes: cross!.disputes };
}

const hidden = { visible: false };
const NULL = { known: true, value: null };
const caseTwo: [CameraSpec, Vec3, Vec3] = [oblique, [8.17, -5.42, -1.57], [2.92, 3.24, 1.1]];

const outside: Record<string, OracleCase> = {
  'nearer than near, reaching behind the eye': box(front, [0, 0, 6], [0.5, 0.5, 1.5]),
  'wholly behind the eye': box(front, [0, 0, 9], [1, 1, 1]),
  'its rect on the canvas, its hull beside it': box(...caseTwo),
  'on the canvas only beyond the far plane': box(
    { ...front, near: 0.1, far: 10 },
    [14, 0, -9],
    [4, 4, 24]
  ),
  'hidden, nearer than near': box(front, [0, 0, 6], [0.5, 0.5, 1.5], hidden),
  'hidden, straddling near, off the canvas': box(front, [50, 0, 4], [2, 2, 20], hidden),
  'hidden, its hull beside the canvas': box(...caseTwo, hidden),
  'exactly edge-on, a rect of no width': box(flat, [0, 0, 0], [0, 2, 2]),
  'edge-on and under a pixel tall': box(flat, [0, 0, 0], [0, 0.003, 1]),
  'a face exactly on near': box(front, [0, 0, 5.5], [1, 1, 1]),
  'a face exactly on far': box(flat, [0, 0, -4.5], [1, 1, 1]),
};

describe('SB-C2 outside the view volume', () => {
  it.each(Object.entries(outside))(
    'a box outside the frustum has null bounds: %s',
    async (_, c) => {
      const { replica, second, disputes } = await answers(c);
      expect(replica.bounds).toEqual(NULL);
      expect(second.bounds).toEqual(NULL);
      expect(disputes).toEqual([]);
    }
  );

  it.each([
    ['visible', 'frustum test', {}],
    ['hidden', 'hidden-offscreen precedence', hidden],
  ])('%s, its hull beside the canvas, its state is open', async (_, item, extra) => {
    const { replica, disputes } = await answers(box(...caseTwo, extra));
    expect(replica.visibility).toEqual({ known: false, reason: `contract_undefined:${item}` });
    expect(disputes).toEqual([]);
  });

  it('a box touching a side of the canvas is offscreen, not open', async () => {
    const { replica, disputes } = await answers(box(flat, [5.5, 0, 0], [1, 1, 1]));
    expect(replica.bounds).toEqual(NULL);
    expect(replica.visibility).toEqual({ known: true, value: 'offscreen' });
    expect(disputes).toEqual([]);
  });
});

describe('SB-C2 inside the view volume', () => {
  async function rectOf(c: OracleCase) {
    const { replica, second, disputes } = await answers(c);
    expect(disputes).toEqual([]);
    if (!replica.bounds.known || !replica.bounds.value) throw new Error('expected a rect');
    if (!second.bounds.known || !second.bounds.value) throw new Error('expected a rect');
    expect(second.bounds.value.x).toBeCloseTo(replica.bounds.value.x, 9);
    return replica;
  }

  it('a flat box seen edge-on, slanted on the screen, keeps its rect', async () => {
    const camera: CameraSpec = { ...front, position: [0, 5, 5], target: [2, 0, 0], near: 0.1 };
    const { bounds } = await rectOf(box(camera, [0, 0, 0], [0, 2, 2]));
    expect(bounds).toMatchObject({ known: true, value: { x: expect.closeTo(269.000658, 5) } });
  });

  it('an orthographic near plane behind the eye keeps the rect of a box behind the eye', async () => {
    const { bounds, visibility } = await rectOf(
      box({ ...flat, near: -20 }, [1.3, 0.7, 14.2], [1, 1, 1], { rotation: [10, 20, 0] })
    );
    expect(bounds).toMatchObject({
      known: true,
      value: { x: expect.closeTo(452.7315, 3), y: expect.closeTo(295.705, 3) },
    });
    // Where a ray starts is not in the contract.
    expect(visibility.known).toBe(false);
  });

  it.each([
    ['behind the eye', -20, 14],
    ['with its back at the eye', 0.1, 10.5],
  ])('a surface %s leaves what it may cover, and a pick, open', async (_, near, z) => {
    const c = box({ ...flat, near }, [0, 0, 0], [2, 2, 2]);
    const cover = box(flat, [0, 0, z], [4, 4, 1]).entities[0];
    c.entities.push({ ...cover, id: 'cover', label: 'Cover' });
    const { replica, disputes } = await answers(c);
    const open = {
      known: false,
      reason: 'contract_undefined:surfaces outside the near-far range',
    };
    expect(replica.visibility).toEqual(open);
    expect(pickTruth(new Model(c).world(), 400, 400)).toEqual(open);
    expect(disputes).toEqual([]);
  });

  it('a surface behind the eye leaves nothing open when near is in front of it', async () => {
    const c = box(front, [0.3, 0.2, 0], [2, 2, 2]);
    c.entities.push({ ...box(front, [0, 0, 9], [4, 4, 1]).entities[0], id: 'cover' });
    const { replica, disputes } = await answers(c);
    expect(replica.visibility).toEqual({ known: true, value: 'visible' });
    expect(pickTruth(new Model(c).world(), 420, 390)).toEqual({ known: true, value: 'box' });
    expect(disputes).toEqual([]);
  });

  it('a box straddling the near plane is open', async () => {
    const { replica, second } = await answers(box(front, [0, 0, 5], [1, 1, 1]));
    const open = { known: false, reason: 'contract_undefined:near-plane straddle' };
    expect(replica.bounds).toEqual(open);
    expect(second.bounds).toEqual(open);
  });
});

it.each([
  ['visible', true, ['null', 'tie:no-rect'], ['offscreen', 'tie:no-rect']],
  ['hidden', false, ['null'], ['contract_undefined:hidden-offscreen precedence', 'tie:no-rect']],
])(
  '%s planes turned exactly edge-on raise no dispute',
  async (_, visible, boxes, words) => {
    const r = rng('frustum-edge-on');
    const bounds = new Set<string>();
    const seen = new Set<string>();
    for (let i = 0; i < 300; i++) {
      const c = box(
        flat,
        [r.grid(-3, 3) / 7, r.grid(-3, 3) / 7, 0],
        [r.int(1, 30) / 7, r.int(1, 30) / 7, 0],
        {
          rotation: r.pick<Vec3>([
            [0, 90, 0],
            [90, 0, 0],
            [0, 270, 0],
          ]),
        }
      );
      c.id = `edge-on-${i}`;
      c.entities[0].visible = visible;
      const { replica, disputes } = await answers(c);
      expect(disputes, JSON.stringify(c.entities[0])).toEqual([]);
      bounds.add(replica.bounds.known ? String(replica.bounds.value) : replica.bounds.reason);
      seen.add(replica.visibility.known ? replica.visibility.value : replica.visibility.reason);
    }
    expect([[...bounds].sort(), [...seen].sort()]).toEqual([boxes, words]);
  },
  30_000
);

describe('disjoint', () => {
  const square: Pt[] = convexHull([
    [0, 0],
    [4, 0],
    [4, 4],
    [0, 4],
  ]);
  const cases: [string, Pt[], boolean][] = [
    [
      'a square touching at a corner',
      [
        [4, 4],
        [6, 4],
        [6, 6],
        [4, 6],
      ],
      true,
    ],
    [
      'a diamond whose side touches a corner',
      [
        [2, 6],
        [6, 2],
        [9, 5],
        [5, 9],
      ],
      true,
    ],
    [
      'a diamond whose side cuts the corner',
      [
        [1, 6],
        [6, 1],
        [9, 5],
        [5, 9],
      ],
      false,
    ],
    [
      'a segment along a side',
      [
        [4, 1],
        [4, 3],
      ],
      true,
    ],
    [
      'a segment through',
      [
        [-1, 1],
        [5, 3],
      ],
      false,
    ],
    [
      'a slanted segment past a corner',
      [
        [3, 6],
        [6, 3],
      ],
      true,
    ],
    [
      'collinear points through',
      [
        [-1, 2],
        [2, 2],
        [5, 2],
      ],
      false,
    ],
    ['a point inside', [[2, 2]], false],
    ['a point on a side', [[4, 2]], true],
  ];
  it.each(cases)('%s', (_, points, expected) => {
    const hull = convexHull(points);
    expect(disjoint(hull, square)).toBe(expected);
    expect(disjoint(square, hull)).toBe(expected);
  });
});

it('boxes about the corners of the canvas raise no bounds dispute', async () => {
  const r = rng('frustum-corners');
  const within = (lo: number, hi: number) => lo + ((hi - lo) * r.next()) / 2 ** 32;
  const cameras: CameraSpec[] = [
    { ...front, near: 0.5, far: 12 },
    { ...flat, near: -4 },
  ];
  let missed = 0;
  for (let i = 0; i < 2000; i++) {
    const camera = cameras[i % 2];
    const depth = within(0, 13);
    const reach = camera.type === 'perspective' ? depth : 5;
    const side = () => (r.chance(1, 2) ? 1 : -1) * reach * within(0.8, 1.5);
    const c = box(
      camera,
      [side(), side(), camera.position[2] - depth],
      [within(0, 4), within(0, 4), within(0, 8)],
      { rotation: [within(0, 360), within(0, 360), 0], visible: r.chance(4, 5) }
    );
    c.id = `corner-${i}`;
    const { where, disputes } = await answers(c);
    if (where.kind === 'in' && where.missed) missed++;
    expect(disputes, JSON.stringify(c.entities[0])).toEqual([]);
  }
  expect(missed).toBeGreaterThan(30);
}, 60_000);
