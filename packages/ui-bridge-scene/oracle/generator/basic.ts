/** `basic`: 1 to 20 boxes on a floor grid, camera on the cluster. */
import type { OracleCase, Vec3 } from '../case/schema';
import { at, baseCase, CANVASES, cameraSteps, entity, orbit, pickStep } from './common';
import type { Rng } from './prng';

export function basic(r: Rng, seed: string): OracleCase {
  const count = r.int(1, 20);
  const target: Vec3 = [r.grid(-1, 1), r.grid(0, 1), r.grid(-1, 1)];
  const distance = r.grid(18, 30);
  const camera = {
    type: 'perspective' as const,
    position: orbit(target, distance, r.int(-180, 180), r.int(10, 60)),
    target,
    fov: r.int(35, 65),
    near: 0.1,
    far: 200,
  };
  const c = baseCase('basic', seed, r.pick(CANVASES), camera);
  // Distinct cells 2.5 apart: boxes of at most 2 never touch.
  const free = Array.from({ length: 25 }, (_, i) => i);
  for (let i = 0; i < count && free.length; i++) {
    const [cell] = free.splice(r.int(0, free.length - 1), 1);
    const size: Vec3 = [r.grid(0.25, 2), r.grid(0.25, 2), r.grid(0.25, 2)];
    const x = ((cell % 5) - 2) * 2.5 + r.grid(-0.2, 0.2);
    const z = (Math.floor(cell / 5) - 2) * 2.5 + r.grid(-0.2, 0.2);
    c.entities.push(
      entity(r, [x, size[1] / 2 + r.grid(0, 1), z], size, {
        transform: at([x, size[1] / 2 + r.grid(0, 1), z], [0, r.int(0, 11) * 15, 0]),
      })
    );
  }
  for (let i = r.int(1, 2); i > 0; i--) {
    const pick = pickStep(r, c);
    if (pick) c.steps.push(pick);
  }
  if (r.chance(1, 2)) c.steps.push(...cameraSteps(r, c, target, distance));
  else if (r.chance(1, 3)) {
    c.steps.push({ op: 'camera.frame', entity: r.pick(c.entities).id });
  }
  c.hazards.push('boxes');
  return c;
}
