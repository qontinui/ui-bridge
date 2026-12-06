/**
 * The smoke fixture app, run inside a real Chromium: the ten-boxes fixture in
 * React Three Fiber's real `<Canvas>`, with the in-page bridge handlers over
 * its registry. `fixture-server.ts` bundles it from source (this package and
 * core) with esbuild; the smoke tests drive it only through `window.SceneSmoke`
 * (`smoke-api.ts`), so every reading goes through the bridge's routes.
 *
 * The canvas is 640 x 400 CSS px, the test renderer's 1280 x 800 aspect (so
 * both poses' expected lists hold), at (24, 16) in the page and drawn at the
 * page's device pixel ratio of 2: a readback region is offset AND scaled.
 * The loop runs on demand, so the page renders only when something changed
 * and the software rasteriser is not kept busy between steps.
 */
import { createRoot } from 'react-dom/client';
import { Canvas, type RootState } from '@react-three/fiber';
import type { Mesh, MeshBasicMaterial } from 'three';
import { WebGPURenderer } from 'three/webgpu';
import { UIBridgeRegistry, createActionExecutor } from '@qontinui/ui-bridge';
import { createHandlers } from '@qontinui/ui-bridge/server/handlers';
import { POSE_A, TenBoxes } from '../../fixtures/ten-boxes';
import type { SceneEntry } from '../../types';
import type { ActionAnswer, ElementStateAnswer, LegId, SceneSmokeApi } from './smoke-api';

const registry = new UIBridgeRegistry();
const handlers = createHandlers(registry, createActionExecutor(registry));

let mountedLeg: LegId | null = null;
let rootState: RootState | null = null;
let panel: HTMLElement | null = null;
let stopFlicker: (() => void) | null = null;

const nextFrame = () => new Promise<void>((done) => requestAnimationFrame(() => done()));

function state(): RootState {
  if (!rootState) throw new Error('the fixture is not mounted');
  return rootState;
}

/** The renderer factory for a leg: R3F's default for `webgl`, a WebGPURenderer otherwise. */
function rendererFor(leg: LegId) {
  if (leg === 'webgl') return undefined;
  return async (props: { canvas: unknown }) => {
    const renderer = new WebGPURenderer({
      canvas: props.canvas as HTMLCanvasElement,
      antialias: true,
      alpha: true,
      forceWebGL: leg === 'webgpu-gl',
    });
    await renderer.init();
    return renderer;
  };
}

async function scenes(): Promise<SceneEntry[]> {
  const response = (await handlers.getControlSnapshot({ skipSettle: true })) as unknown as {
    success: boolean;
    data?: { scenes?: SceneEntry[] };
    error?: string;
  };
  if (!response.success || !response.data?.scenes) {
    throw new Error(`the snapshot route answered no scenes: ${response.error ?? 'no data'}`);
  }
  return response.data.scenes;
}

async function mount(leg: LegId): ReturnType<SceneSmokeApi['mount']> {
  if (mountedLeg !== null) return { ok: false, error: `already mounted on ${mountedLeg}` };
  const stage = document.getElementById('stage');
  if (!stage) return { ok: false, error: 'the page has no #stage' };
  try {
    const created = new Promise<RootState>((done) => {
      createRoot(stage).render(
        <Canvas gl={rendererFor(leg)} frameloop="demand" onCreated={done}>
          <TenBoxes registry={registry} pose={POSE_A} />
        </Canvas>
      );
    });
    rootState = await created;
    mountedLeg = leg;
    // The scene mounts in effects after the root is created: wait for its
    // entities and a rendered frame.
    for (let i = 0; i < 300; i++) {
      await nextFrame();
      const city = (await scenes()).find((s) => s.sceneId === 'city');
      if (city && city.entities.length === 11 && city.provenance.frame > 0) {
        return { ok: true, leg };
      }
      rootState.invalidate();
    }
    return { ok: false, error: 'the scene never reported its 11 entities and a frame' };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? (error.stack ?? error.message) : String(error),
    };
  }
}

async function invoke(
  componentId: string,
  actionId: string,
  params?: Record<string, unknown>
): Promise<ActionAnswer> {
  const response = (await handlers.invokeComponentAction(componentId, actionId, params)) as {
    success: boolean;
    data?: ActionAnswer;
    error?: string;
  };
  if (!response.success || !response.data) {
    throw new Error(`invokeComponentAction failed at the route: ${response.error ?? 'no data'}`);
  }
  return response.data;
}

function loseGpu(): string {
  const gl = state().gl as unknown as {
    getContext?: () => WebGL2RenderingContext;
    backend?: { gl?: WebGL2RenderingContext; device?: { destroy(): void } };
  };
  if (mountedLeg === 'webgpu') {
    const device = gl.backend?.device;
    if (!device) throw new Error('the WebGPU backend has no device to destroy');
    device.destroy();
    return 'WebGPU device destroyed';
  }
  const context = mountedLeg === 'webgl' ? gl.getContext?.() : gl.backend?.gl;
  const extension = context?.getExtension('WEBGL_lose_context');
  if (!context || !extension) throw new Error('no WEBGL_lose_context on the renderer context');
  extension.loseContext();
  return `WebGL context lost (isContextLost: ${String(context.isContextLost())})`;
}

const api: SceneSmokeApi = {
  mount,
  scenes,
  elementState: (id) => handlers.getElementState(id) as unknown as Promise<ElementStateAnswer>,
  invoke,
  openPanel(rect) {
    api.closePanel();
    panel = document.createElement('div');
    panel.dataset.uiBridgeId = 'info-panel';
    panel.style.cssText =
      `position: fixed; left: ${rect.x}px; top: ${rect.y}px; width: ${rect.width}px; ` +
      `height: ${rect.height}px; background: #ffffff; z-index: 10;`;
    document.body.appendChild(panel);
  },
  closePanel() {
    panel?.remove();
    panel = null;
  },
  flicker(meshName) {
    stopFlicker?.();
    stopFlicker = null;
    if (meshName === null) return;
    const { scene } = state();
    const mesh = scene.getObjectByName(meshName) as Mesh | undefined;
    if (!mesh) throw new Error(`no mesh named "${meshName}"`);
    const material = mesh.material as MeshBasicMaterial;
    const original = material.color.getHex();
    const previous = scene.onBeforeRender;
    let renders = 0;
    // Five hues in turn: any two renders one or two apart differ.
    scene.onBeforeRender = () => {
      renders += 1;
      material.color.setHSL((renders % 5) / 5, 0.9, 0.5);
    };
    stopFlicker = () => {
      scene.onBeforeRender = previous;
      material.color.setHex(original);
    };
  },
  loseGpu,
  async loseGpuDuringReadback(entityId) {
    const { scene, gl } = state();
    const previous = scene.onBeforeRender;
    let lost = '';
    let during: 'render-target' | 'canvas' | 'never' = 'never';
    scene.onBeforeRender = (...args) => {
      scene.onBeforeRender = previous;
      during = (gl as { getRenderTarget(): unknown }).getRenderTarget()
        ? 'render-target'
        : 'canvas';
      lost = loseGpu();
      previous.apply(scene, args);
    };
    try {
      const answer = await invoke('scene:city', 'readback', { entityId });
      return { lost, during, answer };
    } finally {
      scene.onBeforeRender = previous;
    }
  },
};

window.SceneSmoke = api;
