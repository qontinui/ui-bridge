/**
 * The honesty canary (D10): worlds built so the answer is a tie or an item the
 * contract leaves open. Every check such a case lists must read UNKNOWN.
 */
import type { CheckName, OracleCase, Vec3 } from '../case/schema';
import { camera, project } from '../truth/camera';
import { at, baseCase, entity, PALETTE, snap } from './common';
import type { Rng } from './prng';

/** A front-on camera at z = 6 looking at the origin, 90 degrees, square canvas. */
function frontOn(seed: string): OracleCase {
  return baseCase(
    'adversarial-geometry',
    seed,
    { width: 800, height: 800, dpr: 1, left: 0, top: 0 },
    { type: 'perspective', position: [0, 0, 6], target: [0, 0, 0], fov: 90, near: 0.1, far: 100 }
  );
}

function focusOn(c: OracleCase, id: string, checks: CheckName[]): OracleCase {
  c.focus = [id];
  c.checks = checks;
  return c;
}

const panel = (name: string, position: Vec3, size: Vec3) => ({
  name,
  transform: at(position),
  geometry: { type: 'box' as const, size },
  color: PALETTE[0],
});

/** Two front faces in one plane, overlapping: depth ties. */
export function coplanar(r: Rng, seed: string): OracleCase {
  const c = frontOn(seed);
  const s = r.grid(1.5, 2.5);
  const target = entity(r, [0, 0, 0], [s, s, 1]);
  c.entities.push(target);
  c.scenery.push(panel('coplanar', [snap(s / 2), 0, 0], [s, s + 0.5, 1]));
  return focusOn(c, target.id, ['visibility', 'occludedPct', 'occludedBy']);
}

/** An occluder edge exactly through a column of grid samples. */
export function edgeTie(r: Rng, seed: string): OracleCase {
  const c = frontOn(seed);
  const target = entity(r, [0, 0, 0], [2, 2, 2]);
  c.entities.push(target);
  const depth = r.int(2, 3);
  const column = r.int(1, 3);
  // Front face at z = 1 projects to 320..480, so column centres are at 336 + 32k.
  const sx = 336 + 32 * column;
  const edge = ((sx - 400) / 400) * depth;
  // A plane, so the edge under test is the whole silhouette edge.
  c.scenery.push({
    name: 'edge',
    transform: at([edge - 1, 0, 6 - depth]),
    geometry: { type: 'plane', size: [2, 4] },
    color: PALETTE[0],
  });
  return focusOn(c, target.id, ['visibility', 'occludedPct', 'occludedBy']);
}

/** A box spanning the near plane. */
function straddle(r: Rng, seed: string): OracleCase {
  const c = frontOn(seed);
  const e = entity(r, [r.grid(-0.1, 0.1), 0, 6], [0.5, 0.5, 0.5]);
  c.entities.push(e);
  return focusOn(c, e.id, ['bounds', 'visibility', 'occludedPct', 'occludedBy']);
}

/** A box wholly behind the camera: its bounds are open. */
function behind(r: Rng, seed: string): OracleCase {
  const c = frontOn(seed);
  const e = entity(r, [r.grid(-1, 1), 0, r.grid(8, 20)], [1, 1, 1]);
  c.entities.push(e);
  return focusOn(c, e.id, ['bounds']);
}

/** Hidden and offscreen at once: the precedence is open. */
export function hidden(r: Rng, seed: string): OracleCase {
  const c = frontOn(seed);
  const e = entity(r, [r.pick([-40, 40]), r.grid(-1, 1), 0], [1, 1, 1], { visible: false });
  c.entities.push(e);
  return focusOn(c, e.id, ['visibility', 'occludedPct', 'occludedBy']);
}

/** GPU-driven and offscreen or sub-pixel: where `gpuDriven` sits is open. */
function gpuElsewhere(r: Rng, seed: string): OracleCase {
  const c = frontOn(seed);
  const tiny = r.chance(1, 2);
  const e = entity(
    r,
    tiny ? [0, 0, -60] : [r.pick([-40, 40]), 0, 0],
    tiny ? [1 / 16, 1 / 16, 1 / 16] : [1, 1, 1],
    { gpuDriven: true }
  );
  c.entities.push(e);
  return focusOn(c, e.id, ['visibility', 'occludedPct', 'occludedBy']);
}

/** Two differently named panels covering one grid column each: a tie for `occludedBy`. */
function nameTie(r: Rng, seed: string): OracleCase {
  const c = frontOn(seed);
  const target = entity(r, [0, 0, 0], [2, 2, 2]);
  c.entities.push(target);
  const w = r.int(3, 5) / 32;
  // Depth 3 panels over the grid's first and last columns (screen x 336 and 464).
  const x = (64 / 400) * 3;
  c.scenery.push(panel(`left-${r.hex()}`, [-x, 0, 3], [w, 4, 1 / 16]));
  c.scenery.push(panel(`right-${r.hex()}`, [x, 0, 3], [w, 4, 1 / 16]));
  return focusOn(c, target.id, ['occludedBy']);
}

/** A pick on the outline of a box. */
function pickEdge(r: Rng, seed: string): OracleCase {
  const c = frontOn(seed);
  c.entities.push(entity(r, [0, 0, 0], [2, 2, 2]));
  const [x, y] = project(camera(c.camera, c.canvas), [1, r.grid(-0.5, 0.5), 1]);
  c.steps = [{ op: 'pick', x: Math.round(x), y: Math.round(y) }];
  c.checks = ['pick'];
  return c;
}

/** A pick through a hidden box in front of a visible one. */
function pickHidden(r: Rng, seed: string): OracleCase {
  const c = frontOn(seed);
  c.entities.push(entity(r, [0, 0, 0], [3, 3, 1]));
  c.entities.push(entity(r, [0, 0, 2], [1, 1, 1], { visible: false }));
  c.steps = [{ op: 'pick', x: 400 + r.int(-20, 20), y: 400 + r.int(-20, 20) }];
  c.checks = ['pick'];
  return c;
}

export const CANARY_KINDS: Record<string, (r: Rng, seed: string) => OracleCase> = {
  coplanar,
  'edge-tie': edgeTie,
  'near-straddle': straddle,
  'behind-camera': behind,
  'hidden-offscreen': hidden,
  'gpu-driven-elsewhere': gpuElsewhere,
  'name-tie': nameTie,
  'pick-margin': pickEdge,
  'pick-hidden': pickHidden,
};
