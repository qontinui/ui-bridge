/**
 * The ceiling stub: a bridge that answers from the replica. It shows the
 * comparator can be satisfied, and is the clean base the degenerate bridges
 * break.
 */
import type { OracleCase, Vec3 } from '../case/schema';
import { camera, project } from '../truth/camera';
import { worldAabbCorners } from '../truth/geometry';
import { entityTruth, pickTruth, placement } from '../truth/replica';
import { Model } from './model';
import type { Bridge, BridgeSession, ObservedCamera } from './observation';

function quaternionOf(c: OracleCase): [number, number, number, number] {
  const cam = camera(c.camera, c.canvas);
  // Columns right, up, back of the rotation matrix.
  const [m00, m10, m20] = cam.right;
  const [m01, m11, m21] = cam.up;
  const [m02, m12, m22] = cam.forward.map((n) => -n) as Vec3;
  const w = Math.sqrt(Math.max(0, 1 + m00 + m11 + m22)) / 2;
  const x = Math.sqrt(Math.max(0, 1 + m00 - m11 - m22)) / 2;
  const y = Math.sqrt(Math.max(0, 1 - m00 + m11 - m22)) / 2;
  const z = Math.sqrt(Math.max(0, 1 - m00 - m11 + m22)) / 2;
  return [m21 - m12 < 0 ? -x : x, m02 - m20 < 0 ? -y : y, m10 - m01 < 0 ? -z : z, w];
}

const observedCamera = (c: OracleCase): ObservedCamera => ({
  position: [...c.camera.position],
  quaternion: quaternionOf(c),
  fov: c.camera.type === 'perspective' ? c.camera.fov : undefined,
});

/** Backs the camera off along its view until the entity's box is inside a 10% inset. */
function frame(model: Model, entity: string): void {
  const c = model.c;
  const body = model.world().bodies.find((b) => b.entity === entity)!;
  const corners = worldAabbCorners(body);
  const centre = corners[0].map((_, i) => (corners[0][i] + corners[7][i]) / 2) as Vec3;
  const cam = camera(c.camera, c.canvas);
  const at = (d: number) => {
    c.camera.position = centre.map((p, i) => p - cam.forward[i] * d) as Vec3;
    c.camera.target = centre;
    const view = camera(c.camera, c.canvas);
    const { left, top, width, height } = c.canvas;
    return corners.every((p) => {
      const depth = p.reduce((s, v, i) => s + (v - view.eye[i]) * view.forward[i], 0);
      if (depth < c.camera.near) return false;
      const [x, y] = project(view, p);
      return (
        x >= left + width * 0.1 &&
        x <= left + width * 0.9 &&
        y >= top + height * 0.1 &&
        y <= top + height * 0.9
      );
    });
  };
  let hi = 1;
  while (!at(hi) && hi < 1e6) hi *= 2;
  let lo = 0;
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2;
    if (at(mid)) hi = mid;
    else lo = mid;
  }
  at(hi);
}

export const ceilingBridge: Bridge = {
  name: 'ceiling',
  async open(c: OracleCase): Promise<BridgeSession> {
    const model = new Model(c);
    return {
      async snapshot() {
        const w = model.world();
        return {
          camera: observedCamera(model.c),
          entities: model.c.entities.map((e) => {
            const body = w.bodies.find((b) => b.entity === e.id)!;
            const t = entityTruth(w, body);
            return {
              id: e.id,
              elementId: `scene:${model.c.sceneId}:${e.id}`,
              kind: e.kind,
              label: e.label,
              bounds: t.bounds.known ? t.bounds.value : null,
              visibility: t.visibility.known ? t.visibility.value : 'unmeasured',
              occludedPct: t.occludedPct.known ? (t.occludedPct.value ?? undefined) : undefined,
              occludedBy: t.occludedBy.known
                ? (t.occludedBy.value ?? undefined)
                : (t.occludedBy.among?.[0] ?? undefined),
              enabled: e.state ? (e.state.enabled ?? true) : undefined,
              values: e.state ? { ...e.state.values } : undefined,
              position: [...body.world.t],
            };
          }),
        };
      },
      async pick(x, y) {
        const t = pickTruth(model.world(), x, y);
        return { entityId: t.known ? t.value : null };
      },
      async cameraSet(step) {
        model.setCamera(step);
        return { camera: observedCamera(model.c) };
      },
      async cameraFrame(entity) {
        frame(model, entity);
        const w = model.world();
        const where = placement(w, w.bodies.find((b) => b.entity === entity)!);
        return {
          bounds: where.kind === 'in' ? where.clipped : null,
          camera: observedCamera(model.c),
        };
      },
      async entityAction(step) {
        model.applyAction(step);
        return { success: true, handlerCalls: 1, fabricatedPrediction: false };
      },
      async close() {},
    };
  },
};
