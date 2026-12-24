/** `district`: plots in rows with walls on a ground plane, 10 to 60 entities, heavy overlap. */
import type { OracleCase, Vec3 } from '../case/schema';
import { at, baseCase, cameraSteps, entity, orbit, pickStep } from './common';
import type { Rng } from './prng';

export function district(r: Rng, seed: string): OracleCase {
  const cols = r.int(4, 9);
  const rows = r.int(3, 7);
  const spacing = 2;
  const target: Vec3 = [r.grid(-1, 1), 0.5, r.grid(-1, 1)];
  const distance = r.grid(14, 26);
  const c = baseCase(
    'district',
    seed,
    { width: 1280, height: 800, dpr: 1, left: 0, top: 0 },
    {
      type: 'perspective',
      position: orbit(target, distance, r.int(-45, 45), r.int(12, 35)),
      target,
      fov: r.int(45, 60),
      near: 0.1,
      far: 200,
    }
  );
  const limit = r.int(10, 60);
  for (let i = 0; i < cols && c.entities.length < limit; i++) {
    for (let j = 0; j < rows && c.entities.length < limit; j++) {
      const x = (i - (cols - 1) / 2) * spacing;
      const z = (j - (rows - 1) / 2) * spacing;
      const height = r.grid(0.5, 2.5);
      const wall = r.chance(1, 6);
      const size: Vec3 = wall
        ? [r.grid(1, 1.5), r.grid(1, 3), 0.25]
        : [r.grid(0.5, 1.5), height, r.grid(0.5, 1.5)];
      c.entities.push(
        entity(r, [x, size[1] / 2, z], size, wall ? { kind: 'wall' } : { kind: 'plot' })
      );
    }
  }
  while (c.entities.length < 10) {
    const x = (cols / 2 + 1 + c.entities.length) * spacing;
    c.entities.push(entity(r, [x, 0.5, 0], [1, 1, 1]));
  }
  c.scenery.push({
    name: 'ground',
    transform: at([0, -0.015625, 0], [-90, 0, 0]),
    geometry: { type: 'plane', size: [60, 60] },
    color: '#2f4f2f',
  });
  for (let i = r.int(1, 2); i > 0; i--) {
    const pick = pickStep(r, c);
    if (pick) c.steps.push(pick);
  }
  if (r.chance(1, 4)) c.steps.push(...cameraSteps(r, c, target, distance));
  else if (r.chance(1, 8)) {
    c.steps.push({ op: 'camera.frame', entity: r.pick(c.entities).id });
  }
  c.hazards.push('district');
  return c;
}
