/**
 * `adversarial-geometry`: one stressor per case on a small base scene. Rare
 * stressors whose answer the contract leaves open (behind the camera, a
 * near-plane straddle, coplanar and edge ties) appear at their registered low
 * weight; `generator/canary.ts` generates them on purpose.
 */
import type { OracleCase, ScenerySpec, Vec3 } from '../case/schema';
import { at, baseCase, cameraSteps, entity, orbit, pickStep, PALETTE, snap } from './common';
import { coplanar, edgeTie } from './canary';
import type { Rng } from './prng';

const HAZARDS: [string, number][] = [
  ['partly-offscreen', 16],
  ['offscreen', 12],
  ['sub-pixel', 12],
  ['thin', 16],
  ['full-canvas', 10],
  ['rotated', 16],
  ['nested-scale', 16],
  ['invisible-parent', 12],
  ['hidden', 10],
  ['orthographic', 16],
  ['dpr', 12],
  ['canvas-offset', 12],
  ['fov-narrow', 8],
  ['fov-wide', 8],
  ['translucent', 16],
  ['marked', 12],
  ['marked-parent', 12],
  ['gpu-driven', 16],
  ['behind-camera', 1],
  ['near-straddle', 1],
  ['coplanar', 1],
  ['edge-tie', 1],
];

function weighted(r: Rng): string {
  const total = HAZARDS.reduce((s, [, w]) => s + w, 0);
  let n = r.int(1, total);
  for (const [name, w] of HAZARDS) {
    n -= w;
    if (n <= 0) return name;
  }
  return HAZARDS[0][0];
}

const panel = (
  r: Rng,
  name: string,
  position: Vec3,
  size: Vec3,
  extra: Partial<ScenerySpec> = {}
): ScenerySpec => ({
  name,
  transform: at(position),
  geometry: { type: 'box', size },
  color: r.pick(PALETTE),
  ...extra,
});

export function adversarial(r: Rng, seed: string): OracleCase {
  const hazard = weighted(r);
  if (hazard === 'coplanar') return tieCase(r, seed, coplanar, hazard);
  if (hazard === 'edge-tie') return tieCase(r, seed, edgeTie, hazard);

  const target: Vec3 = [0, 0, 0];
  const distance = r.grid(7, 12);
  const azimuth = r.int(-20, 20);
  const elevation = r.int(5, 30);
  const canvas = { width: 1280, height: 800, dpr: 1, left: 0, top: 0 };
  const fov = r.int(40, 60);
  const c = baseCase('adversarial-geometry', seed, canvas, {
    type: 'perspective',
    position: orbit(target, distance, azimuth, elevation),
    target,
    fov,
    near: 0.1,
    far: 500,
  });
  c.hazards.push(hazard);
  // A base row of boxes the camera sees.
  const n = r.int(2, 4);
  for (let i = 0; i < n; i++) {
    const size: Vec3 = [r.grid(0.5, 1.25), r.grid(0.5, 1.25), r.grid(0.5, 1.25)];
    c.entities.push(entity(r, [(i - (n - 1) / 2) * 2.25, r.grid(-0.5, 0.5), 0], size));
  }
  const base = c.entities[0];
  const occluderAt = (dx = 0): Vec3 => [snap(base.transform.position[0] + dx), 0, 2];

  switch (hazard) {
    case 'partly-offscreen':
      c.entities.push(entity(r, [r.pick([-8, 8]), 0, 0], [8, 2, 1]));
      break;
    case 'offscreen':
      // Below the view: a camera above the floor never puts it behind itself.
      c.entities.push(entity(r, [r.grid(-3, 3), -30, 0], [1, 1, 1]));
      break;
    case 'sub-pixel':
      c.entities.push(entity(r, [r.grid(-3, 3), 2, -40], [1 / 64, 1 / 64, 1 / 64]));
      break;
    case 'thin': {
      // Two thin bars along the diagonal, so no grid ray meets them.
      const bar = (o: number): { v: Vec3[]; i: [number, number, number][] } => ({
        v: [
          [-1 - o, -1 + o, 0],
          [1 - o, 1 + o, 0],
          [1 - o - 1 / 64, 1 + o + 1 / 64, 0],
          [-1 - o - 1 / 64, -1 + o + 1 / 64, 0],
        ],
        i: [
          [0, 1, 2],
          [0, 2, 3],
        ],
      });
      const [a, b] = [bar(0.375), bar(-0.375)];
      c.entities.push({
        ...entity(r, [0, 1.75, 0], [1, 1, 1]),
        geometry: {
          type: 'mesh',
          vertices: [...a.v, ...b.v],
          indices: [...a.i, ...b.i.map((t) => t.map((x) => x + 4) as [number, number, number])],
        },
      });
      if (r.chance(1, 2)) c.scenery.push(panel(r, 'bar-cover', [-1, 1.75, 1], [2, 3, 0.125]));
      break;
    }
    case 'full-canvas':
      c.entities.push(entity(r, [0, 0, -6], [40, 28, 1]));
      break;
    case 'rotated':
      for (const e of c.entities) e.transform.rotation = [r.int(0, 89), r.int(0, 89), r.int(0, 89)];
      c.scenery.push(panel(r, 'occluder', occluderAt(), [1, 1, 0.25]));
      break;
    case 'nested-scale':
      c.groups.push({
        id: 'outer',
        transform: at([0, 0, 0], [0, r.int(0, 60), 0], [r.grid(0.5, 2), r.grid(0.5, 2), 1]),
      });
      c.groups.push({
        id: 'inner',
        parent: 'outer',
        transform: at([0, 0.25, 0], [r.int(0, 60), 0, r.int(0, 60)], [1, r.grid(0.5, 1.5), 1]),
      });
      for (const e of c.entities) e.parent = 'inner';
      break;
    case 'invisible-parent':
      c.groups.push({ id: 'ghost', transform: at([0, 0, 0]), visible: false });
      base.parent = 'ghost';
      break;
    case 'hidden':
      base.visible = false;
      break;
    case 'orthographic':
      c.camera = {
        type: 'orthographic',
        position: c.camera.position,
        target,
        halfHeight: r.grid(3, 6),
        near: 0.1,
        far: 500,
      };
      c.scenery.push(panel(r, 'occluder', occluderAt(0.5), [1, 1.5, 0.25]));
      break;
    case 'dpr':
      c.canvas = { ...canvas, dpr: r.pick([1, 1.5, 2, 3]) };
      c.scenery.push(panel(r, 'occluder', occluderAt(0.5), [1, 1.5, 0.25]));
      break;
    case 'canvas-offset':
      c.canvas = { ...canvas, left: r.int(1, 300), top: r.int(1, 200) };
      c.scenery.push(panel(r, 'occluder', occluderAt(0.5), [1, 1.5, 0.25]));
      break;
    case 'fov-narrow':
    case 'fov-wide': {
      const wide = hazard === 'fov-wide';
      const d = wide ? r.grid(0.75, 1.5) : r.grid(400, 460);
      c.camera = {
        type: 'perspective',
        position: orbit(target, d, azimuth, elevation),
        target,
        fov: wide ? 170 : 1,
        near: 0.1,
        far: 2000,
      };
      if (wide) c.entities.forEach((e) => (e.transform.position[2] = -4));
      break;
    }
    case 'translucent':
    case 'marked':
    case 'marked-parent': {
      const s = panel(r, 'pane', occluderAt(), [2, 3, 0.125], { opacity: 0.3 });
      if (hazard === 'marked') s.occludes = false;
      if (hazard === 'marked-parent') {
        c.groups.push({ id: 'window', transform: at([0, 0, 0]), occludes: false });
        s.parent = 'window';
      }
      c.scenery.push(s);
      break;
    }
    case 'gpu-driven': {
      const front = entity(r, occluderAt(), [1.5, 2, 0.25], { gpuDriven: true });
      c.entities.push(front);
      break;
    }
    case 'behind-camera': {
      const cam = c.camera.position;
      c.entities.push(entity(r, [cam[0] * 2, cam[1] * 2, cam[2] * 2], [1, 1, 1]));
      break;
    }
    case 'near-straddle': {
      const cam = c.camera.position;
      c.entities.push(entity(r, [...cam] as Vec3, [0.5, 0.5, 0.5]));
      break;
    }
  }
  if (r.chance(2, 3)) {
    const pick = pickStep(r, c);
    if (pick) c.steps.push(pick);
  }
  // Orbiting around a world that reaches far sideways puts it behind the camera.
  const wide = [
    'fov-narrow',
    'fov-wide',
    'near-straddle',
    'full-canvas',
    'partly-offscreen',
    'offscreen',
  ];
  if (!wide.includes(hazard) && r.chance(1, 3)) {
    c.steps.push(...cameraSteps(r, c, target, distance));
  }
  return c;
}

/** A tie world from the canary generator, run in the family's fresh stream. */
function tieCase(
  r: Rng,
  seed: string,
  make: (r: Rng, seed: string) => OracleCase,
  hazard: string
): OracleCase {
  const c = make(r, seed);
  c.hazards = [hazard];
  return c;
}
