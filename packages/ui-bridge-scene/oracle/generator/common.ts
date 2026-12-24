/** Shared world building: cameras, boxes, pick points and camera moves. */
import { CASE_SCHEMA } from '../case/schema';
import type {
  CameraSpec,
  CanvasSpec,
  CheckName,
  EntitySpec,
  OracleCase,
  Step,
  Vec3,
} from '../case/schema';
import { MARGINS } from '../compare/model';
import families from '../families.json';
import { pickTruth, placement, world } from '../truth/replica';
import type { Rng } from './prng';

export const PALETTE = [
  '#e6194b',
  '#3cb44b',
  '#ffe119',
  '#4363d8',
  '#f58231',
  '#911eb4',
  '#46f0f0',
  '#f032e6',
  '#bcf60c',
  '#fabebe',
];

export const snap = (n: number): number => Math.round(n * 64) / 64;

export const at = (position: Vec3, rotation: Vec3 = [0, 0, 0], scale: Vec3 = [1, 1, 1]) => ({
  position,
  rotation,
  scale,
});

/** Random ids and labels per seed, so a bridge cannot recognise a test (D8). */
export function entity(
  r: Rng,
  position: Vec3,
  size: Vec3,
  extra: Partial<EntitySpec> = {}
): EntitySpec {
  const id = `e${r.hex()}`;
  return {
    id,
    kind: r.pick(['plot', 'building', 'vehicle', 'prop']),
    label: `L${r.hex()}`,
    transform: at(position),
    geometry: { type: 'box', size },
    color: r.pick(PALETTE),
    ...extra,
  };
}

/** A camera on a sphere around `target`: azimuth and elevation in degrees. */
export function orbit(
  target: Vec3,
  distance: number,
  azimuth: number,
  elevation: number
): Vec3 {
  const a = (azimuth * Math.PI) / 180;
  const e = (elevation * Math.PI) / 180;
  return [
    snap(target[0] + distance * Math.cos(e) * Math.sin(a)),
    snap(target[1] + distance * Math.sin(e)),
    snap(target[2] + distance * Math.cos(e) * Math.cos(a)),
  ];
}

export const CANVASES: CanvasSpec[] = [
  { width: 1280, height: 800, dpr: 1, left: 0, top: 0 },
  { width: 800, height: 600, dpr: 1, left: 0, top: 0 },
  { width: 800, height: 800, dpr: 1, left: 0, top: 0 },
];

export function baseCase(
  family: keyof typeof families.families,
  seed: string,
  canvas: CanvasSpec,
  camera: CameraSpec
): OracleCase {
  return {
    schema: CASE_SCHEMA,
    family,
    id: `seed-${seed.slice(0, 16)}`,
    seed,
    sceneId: 'world',
    canvas,
    camera,
    clock: { tick: 0, rule: 'static' },
    groups: [],
    entities: [],
    scenery: [],
    steps: [{ op: 'snapshot' }],
    checks: families.families[family].checks as CheckName[],
    hazards: [],
  };
}

/** A pick point the contract decides: half aimed at an entity, half anywhere. */
export function pickStep(r: Rng, c: OracleCase): Step | null {
  const w = world(c, { ...MARGINS, pickInterior: 2 });
  const { left, top, width, height } = c.canvas;
  for (let i = 0; i < 40; i++) {
    let x = left + r.int(2, width - 2);
    let y = top + r.int(2, height - 2);
    if (r.chance(2, 3) && c.entities.length) {
      const aim = r.pick(c.entities).id;
      const body = w.bodies.find((b) => b.entity === aim)!;
      const where = placement(w, body);
      if (where.kind !== 'in' || !where.clipped) continue;
      x = Math.floor(where.clipped.x + (r.int(2, 8) / 10) * where.clipped.width);
      y = Math.floor(where.clipped.y + (r.int(2, 8) / 10) * where.clipped.height);
    }
    if (x <= left + 1 || x >= left + width - 1 || y <= top + 1 || y >= top + height - 1) continue;
    if (pickTruth(w, x, y).known) return { op: 'pick', x, y };
  }
  return null;
}

/** Orbits the camera to a new pose, then reads the world again. */
export function cameraSteps(r: Rng, c: OracleCase, target: Vec3, distance: number): Step[] {
  const position = orbit(target, distance, r.int(-60, 60), r.int(10, 60));
  const step: Step =
    c.camera.type === 'perspective' && r.chance(1, 2)
      ? { op: 'camera.set', position, target, fov: r.int(30, 75) }
      : { op: 'camera.set', position, target };
  return [step, { op: 'snapshot' }];
}
