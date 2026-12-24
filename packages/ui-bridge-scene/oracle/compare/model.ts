/**
 * The world as it stands after the steps so far: the case, changed only by what
 * the world itself says each step does (never by what the bridge reports, except
 * a `camera.frame` pose, which the contract leaves to the bridge).
 */
import type { OracleCase, Step, Vec3 } from '../case/schema';
import tolerances from '../tolerances.json';
import { world, type Margins, type World } from '../truth/replica';
import type { ObservedCamera } from './observation';

export const REGISTER = tolerances.register;

export const MARGINS: Margins = {
  sampleEdge: REGISTER['vis.sample_edge_tie'],
  depthRel: REGISTER['vis.depth_tie_rel'],
  pickInterior: REGISTER['pick.interior_margin'],
};

/** The view direction of a camera with orientation `q` (it looks down local -z). */
export function forwardOf([x, y, z, w]: [number, number, number, number]): Vec3 {
  return [-2 * (x * z + w * y), -2 * (y * z - w * x), -(1 - 2 * (x * x + y * y))];
}

export class Model {
  c: OracleCase;

  constructor(c: OracleCase) {
    this.c = structuredClone(c);
  }

  world(): World {
    return world(this.c, MARGINS);
  }

  setCamera(step: Extract<Step, { op: 'camera.set' }>): void {
    const cam = this.c.camera;
    cam.position = step.position;
    cam.target = step.target;
    if (step.fov !== undefined && cam.type === 'perspective') cam.fov = step.fov;
  }

  adoptCamera(observed: ObservedCamera): void {
    const cam = this.c.camera;
    const forward = forwardOf(observed.quaternion);
    cam.position = observed.position;
    cam.target = observed.position.map((p, i) => p + forward[i]) as Vec3;
    if (observed.fov !== undefined && cam.type === 'perspective') cam.fov = observed.fov;
  }

  /** Applies the declared effect of an action to the world. */
  applyAction(step: Extract<Step, { op: 'entityAction' }>): void {
    const e = this.c.entities.find((x) => x.id === step.entity)!;
    const rule = e.actions!.find((a) => a.id === step.action)!.rule;
    if (rule.type === 'setValue') {
      e.state = { ...e.state, values: { ...e.state?.values, [rule.key]: rule.value } };
    } else if (rule.type === 'setEnabled') {
      e.state = { ...e.state, enabled: rule.value };
    } else if (rule.type === 'move') {
      e.transform.position = e.transform.position.map((p, i) => p + rule.by[i]) as Vec3;
    }
  }
}
