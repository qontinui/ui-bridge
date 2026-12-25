/** The bridge under test: the real package, driven through its in-process doors. */
import type { ReactElement } from 'react';
import { act, create } from '@react-three/test-renderer';
import { createActionExecutor, UIBridgeRegistry } from '@qontinui/ui-bridge';
import { createHandlers } from '@qontinui/ui-bridge/server/handlers';
import type { SceneEntry } from '../../src/index';
import type { CanvasSpec, OracleCase } from '../case/schema';
import type {
  Bridge,
  BridgeSession,
  Observation,
  ObservedCamera,
  ObservedRect,
  PickAnswer,
} from '../compare/observation';
import { AppStore, World } from './scene';

interface Envelope {
  success: boolean;
  data?: Record<string, unknown>;
  error?: string;
}

const asRecord = (v: unknown): Record<string, unknown> => (v ?? {}) as Record<string, unknown>;

function toCamera(c: SceneEntry['provenance']['camera']): ObservedCamera {
  return { position: c.position, quaternion: c.quaternion, fov: c.fov };
}

function setViewport(width: number, height: number): void {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: height });
}

/** A result with no `entityId` stays `undefined`: it is not "nothing here". */
export const pickAnswer = (result: Record<string, unknown>): PickAnswer => ({
  entityId: result.entityId as string | null | undefined,
});

export interface Mounted {
  handlers: ReturnType<typeof createHandlers>;
  entry(): SceneEntry;
  /** Renders a frame, so a change since the last one is measured. */
  settle(): Promise<void>;
  component(
    action: string,
    params: Record<string, unknown>
  ): Promise<{ refused: string | undefined; result: Record<string, unknown> }>;
  unmount(): Promise<void>;
}

/** Mounts `world(registry)`, holding scene `sceneId`, on a canvas in the viewport. */
export async function mountScene(
  sceneId: string,
  canvasSpec: CanvasSpec,
  world: (registry: UIBridgeRegistry) => ReactElement,
  orthographic = false
): Promise<Mounted> {
  const registry = new UIBridgeRegistry();
  const { left, top, width, height, dpr } = canvasSpec;
  setViewport(left + width, top + height);
  const renderer = await create(world(registry), {
    width,
    height,
    dpr,
    orthographic,
    beforeReturn: (canvas: HTMLCanvasElement) => {
      canvas.getBoundingClientRect = () => new DOMRect(left, top, width, height);
    },
  });
  const handlers = createHandlers(registry, createActionExecutor(registry));
  return {
    handlers,
    entry() {
      const scenes = asRecord(registry.createSnapshot()).scenes as SceneEntry[] | undefined;
      const found = scenes?.find((s) => s.sceneId === sceneId);
      if (!found) throw new Error(`no scene "${sceneId}" in the snapshot`);
      return found;
    },
    async settle() {
      await act(async () => {
        await renderer.advanceFrames(1, 16);
      });
    },
    async component(action, params) {
      let answer: Envelope | undefined;
      await act(async () => {
        answer = (await handlers.invokeComponentAction(`scene:${sceneId}`, action, {
          params,
        })) as Envelope;
      });
      const data = asRecord(answer!.data);
      if (!answer!.success || data.success === false) {
        return {
          refused: String(data.code ?? answer!.error ?? data.error ?? 'failed'),
          result: {},
        };
      }
      return { refused: undefined, result: asRecord(data.result) };
    },
    async unmount() {
      await act(async () => {
        await renderer.unmount();
      });
    },
  };
}

export async function openReal(c: OracleCase): Promise<BridgeSession> {
  const store = new AppStore(c.entities);
  const { handlers, entry, settle, component, unmount } = await mountScene(
    c.sceneId,
    c.canvas,
    (registry) => <World c={c} registry={registry} store={store} />,
    c.camera.type === 'orthographic'
  );

  return {
    async snapshot(): Promise<Observation> {
      await settle();
      const e = entry();
      return {
        camera: toCamera(e.provenance.camera),
        entities: e.entities.map((x) => ({
          id: x.id,
          elementId: x.elementId,
          kind: x.kind,
          label: x.label,
          bounds: x.projectedBounds,
          visibility: x.visibility,
          occludedPct: x.occludedPct,
          occludedBy: x.occludedBy,
          enabled: x.state?.enabled,
          values: x.state && typeof x.state.values === 'object' ? { ...x.state.values } : undefined,
          position: x.transform.position,
        })),
      };
    },
    async pick(x, y) {
      await settle();
      const a = await component('pick', { x, y });
      return a.refused !== undefined ? { refused: a.refused } : pickAnswer(a.result);
    },
    async cameraSet(step) {
      const { position, target, fov } = step;
      const a = await component('camera.set', { position, target, ...(fov ? { fov } : {}) });
      if (a.refused !== undefined) return { refused: a.refused };
      await settle();
      return { camera: toCamera(entry().provenance.camera) };
    },
    async cameraFrame(entity) {
      const a = await component('camera.frame', { entityId: entity });
      if (a.refused !== undefined) return { refused: a.refused };
      await settle();
      return {
        bounds: a.result.projectedBounds as ObservedRect | null,
        camera: toCamera(entry().provenance.camera),
      };
    },
    async entityAction(step) {
      store.calls = 0;
      let answer: Awaited<ReturnType<typeof handlers.executeElementAction>> | undefined;
      await act(async () => {
        answer = await handlers.executeElementAction(`scene:${c.sceneId}:${step.entity}`, {
          action: step.action,
          params: step.params,
          verifyEffect: true,
        });
      });
      const data = asRecord(answer!.data);
      const success = answer!.success && data.success !== false;
      return {
        success,
        refused: success ? undefined : String(data.code ?? answer!.error ?? data.error ?? 'failed'),
        handlerCalls: store.calls,
        fabricatedPrediction: data.effectVerification !== undefined,
      };
    },
    close: unmount,
  };
}

export const realBridge: Bridge = { name: 'real', open: openReal };
