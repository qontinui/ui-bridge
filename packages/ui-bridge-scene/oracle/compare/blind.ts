/**
 * The non-peeking half of the peeking canary (D10): a stub that knows the case
 * file and nothing computed from it. Were it to score at the ceiling, the cases
 * would be giving their answers away. The peeking half is the ceiling stub.
 */
import { Model } from './model';
import type { Bridge } from './observation';

export const blindBridge: Bridge = {
  name: 'blind',
  async open(c) {
    const model = new Model(c);
    const { left, top, width, height } = c.canvas;
    const canvas = { x: left, y: top, width, height };
    const camera = () => ({
      position: [...model.c.camera.position] as [number, number, number],
      quaternion: [0, 0, 0, 1] as [number, number, number, number],
      fov: model.c.camera.type === 'perspective' ? model.c.camera.fov : undefined,
    });
    return {
      snapshot: async () => ({
        camera: camera(),
        entities: model.c.entities.map((e) => ({
          id: e.id,
          elementId: `scene:${c.sceneId}:${e.id}`,
          kind: e.kind,
          label: e.label,
          bounds: e.visible === false ? null : canvas,
          visibility: e.visible === false ? 'hidden' : e.gpuDriven ? 'unmeasured' : 'visible',
          occludedPct: undefined,
          occludedBy: undefined,
          enabled: e.state ? (e.state.enabled ?? true) : undefined,
          values: e.state ? { ...e.state.values } : undefined,
          position: [...e.transform.position],
        })),
      }),
      pick: async () => ({ entityId: null }),
      async cameraSet(step) {
        model.setCamera(step);
        return { camera: camera() };
      },
      cameraFrame: async () => ({ bounds: canvas, camera: camera() }),
      async entityAction(step) {
        model.applyAction(step);
        return { success: true, handlerCalls: 1, fabricatedPrediction: false };
      },
      async close() {},
    };
  },
};
