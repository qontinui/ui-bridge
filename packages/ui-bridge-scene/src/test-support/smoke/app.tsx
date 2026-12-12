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
 * The loop runs on demand by default, so the page renders only when something
 * changed and the software rasteriser is not kept busy between steps; a mount
 * may ask for another frameloop.
 *
 * The time control is on, the way an app's dev build turns it on: core's
 * dev-controls opt-in, then `enableSceneTimeControl` over the fixture clock.
 * The bundle defines `process.env.NODE_ENV` as `"test"`, so its dev body is
 * kept. A mount with `timeProbes` adds the freeze smoke's two probes
 * (`TimeProbes`); one with `gpuDrivenProbe` adds the gpu-driven smoke's probe
 * (`GpuDrivenProbe`); one with `interceptor` adds the pointer smoke's
 * interceptor (`Interceptor`).
 */
import { useMemo, useSyncExternalStore } from 'react';
import { createRoot } from 'react-dom/client';
import { Canvas, useFrame, type RootState, type ThreeEvent } from '@react-three/fiber';
import { ShaderMaterial, type Material, type Mesh, type MeshBasicMaterial } from 'three';
import { MeshBasicNodeMaterial, WebGPURenderer } from 'three/webgpu';
import { float, fract, positionLocal, time, uniform, vec3 } from 'three/tsl';
import { createActionExecutor, enableDevControls, getGlobalRegistry } from '@qontinui/ui-bridge';
import { createHandlers } from '@qontinui/ui-bridge/server/handlers';
import { pollUntilReported, raceUntilReported } from '../loss-report-wait';
import { executeCommand, type RelayBridgeAccess } from './relay';
// The WebSocket handler's own module, not the server index (`core-source.d.ts`).
import {
  UIBridgeWSHandler,
  type WebSocketLike,
} from '@qontinui/ui-bridge/server/websocket-handler';
import { enableSceneTimeControl } from '../../dev';
import { POSE_A, TenBoxes, createFixtureClock } from '../../fixtures/ten-boxes';
import { useSceneEntity } from '../../react/useSceneEntity';
import type { SceneEntry } from '../../types';
import { fieldsOf, isFields, scenesKeyOf, type Fields } from '../../__fixtures__/bridge-reads';
import {
  GPU_DRIVEN_PROBE,
  INTERCEPTOR,
  TIME_PROBES,
  type ActionAnswer,
  type ElementActionAnswer,
  type ElementStateAnswer,
  type RecordedEvent,
  type LegId,
  type MountOptions,
  type RecordedClick,
  type SceneSmokeApi,
} from './smoke-api';

enableDevControls('explicit');
const clock = createFixtureClock(0);
const timeControl = enableSceneTimeControl('city', clock);
if (!timeControl.enabled) throw new Error(`the time control is off: ${timeControl.error}`);

/** Every `requestAnimationFrame` callback the page has run since it loaded. */
let rafTicks = 0;
const countRaf = () => {
  rafTicks += 1;
  requestAnimationFrame(countRaf);
};
requestAnimationFrame(countRaf);

// The global registry: the relay door resolves elements there, as it does in
// an app whose provider registers there.
const registry = getGlobalRegistry();
const handlers = createHandlers(registry, createActionExecutor(registry));
const EMPTY_BRIDGE: RelayBridgeAccess = {
  elements: [],
  getElement: () => undefined,
  components: [],
  workflows: [],
};

/** Every R3F pointer event the fixture's meshes received (`ten-boxes.tsx` `onPointerEvent`). */
let recorded: RecordedEvent[] = [];
const recordEvent = (event: RecordedEvent) => {
  recorded.push(event);
};

/**
 * How fast each probe's red and green cycle, per second of its clock. Each
 * period (about 1.82 s and 2.7 s) is longer than the gap between two compared
 * readbacks, and the two share no common period shorter than 100 s, so two
 * captures a real gap apart never hash alike by wrapping round. One 1/60 s
 * step moves red by about 2.3 8-bit levels before output encoding, and by at
 * least one level after sRGB encoding at any phase (the encoding's smallest
 * slope, at full brightness, is about 0.44), so a single step always changes
 * red; green moves by about 1.6 levels before encoding.
 */
const RED_RATE = 0.55;
const GREEN_RATE = 0.37;

const PROBE_VERTEX = `
void main() {
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;

const PROBE_FRAGMENT = `
uniform float uTime;
void main() {
  gl_FragColor = vec4(fract(uTime * ${RED_RATE.toFixed(2)}), fract(uTime * ${GREEN_RATE.toFixed(2)}), 0.7, 1.0);
}`;

/**
 * The material of the uniform-driven probe: its colour reads an app-owned
 * uniform, never TSL `time` (the archipolis CP2 shader rule). GLSL on
 * `WebGLRenderer`, a node material on `WebGPURenderer`, which runs no GLSL.
 * `set` writes the uniform.
 */
function uniformMaterial(leg: LegId): { material: Material; set(seconds: number): void } {
  if (leg === 'webgl') {
    const material = new ShaderMaterial({
      uniforms: { uTime: { value: 0 } },
      vertexShader: PROBE_VERTEX,
      fragmentShader: PROBE_FRAGMENT,
    });
    return { material, set: (seconds) => void (material.uniforms.uTime.value = seconds) };
  }
  const uTime = uniform(0);
  const material = new MeshBasicNodeMaterial();
  material.colorNode = vec3(fract(uTime.mul(RED_RATE)), fract(uTime.mul(GREEN_RATE)), float(0.7));
  return { material, set: (seconds) => void (uTime.value = seconds) };
}

/** The TSL `time` probe's material (`WebGPURenderer` only): the leak plan D6 measures. */
function tslTimeMaterial(): Material {
  const material = new MeshBasicNodeMaterial();
  material.colorNode = vec3(fract(time.mul(RED_RATE)), fract(time.mul(GREEN_RATE)), float(0.7));
  return material;
}

/**
 * The freeze smoke's probes, above the plots in pose A, clear of each other
 * and of every other entity's region.
 *
 * `uniform-probe`: its uniform is set in `useFrame` from the loop clock's
 * elapsed time, so it moves only when a frame runs.
 */
function UniformProbe({ leg }: { leg: LegId }) {
  const probe = useMemo(() => uniformMaterial(leg), [leg]);
  const ref = useSceneEntity<Mesh>({
    id: TIME_PROBES.uniform,
    kind: 'probe',
    label: 'Uniform-driven probe',
  });
  useFrame((s) => probe.set(s.clock.elapsedTime));
  return (
    <mesh ref={ref} position={[2, 3, 0]} material={probe.material}>
      <boxGeometry args={[1, 1, 1]} />
    </mesh>
  );
}

/** `tsl-time-probe` (`WebGPURenderer` legs): its colour reads TSL `time`, which the renderer advances itself. */
function TslTimeProbe() {
  const material = useMemo(() => tslTimeMaterial(), []);
  const ref = useSceneEntity<Mesh>({
    id: TIME_PROBES.tslTime,
    kind: 'probe',
    label: 'TSL time probe',
  });
  return (
    <mesh ref={ref} position={[8, 3, 0]} material={material}>
      <boxGeometry args={[1, 1, 1]} />
    </mesh>
  );
}

function TimeProbes({ leg }: { leg: LegId }) {
  return (
    <>
      <UniformProbe leg={leg} />
      {leg === 'webgl' ? null : <TslTimeProbe />}
    </>
  );
}

/**
 * The gpu-driven probe's shader shift, in world units along x: a TSL uniform,
 * so the smoke can set it between renders.
 */
const gpuShift = uniform(GPU_DRIVEN_PROBE.shift);

/** Whether the app declares the gpu-driven probe `gpuDriven`, as an external store. */
const gpuDeclaration = {
  declared: false,
  listeners: new Set<() => void>(),
  set(declared: boolean) {
    gpuDeclaration.declared = declared;
    for (const listener of gpuDeclaration.listeners) listener();
  },
  subscribe(listener: () => void) {
    gpuDeclaration.listeners.add(listener);
    return () => void gpuDeclaration.listeners.delete(listener);
  },
};

/**
 * `gpu-driven-probe` (`WebGPURenderer` legs): a box whose TSL `positionNode`
 * adds {@link gpuShift} along x to every vertex. The GPU draws it there; its
 * CPU geometry, which the raycast meets, stays at its `position`. Declared
 * `gpuDriven` while {@link gpuDeclaration} says so; a changed declaration
 * re-registers its row.
 */
function GpuDrivenProbe() {
  const declared = useSyncExternalStore(gpuDeclaration.subscribe, () => gpuDeclaration.declared);
  const material = useMemo(() => {
    const m = new MeshBasicNodeMaterial();
    m.colorNode = vec3(1, 0.55, 0);
    m.positionNode = positionLocal.add(vec3(gpuShift, 0, 0));
    return m;
  }, []);
  const ref = useSceneEntity<Mesh>({
    id: GPU_DRIVEN_PROBE.id,
    kind: 'probe',
    label: 'GPU-driven probe',
    gpuDriven: declared,
  });
  return (
    <mesh ref={ref} position={GPU_DRIVEN_PROBE.position} material={material}>
      <boxGeometry args={[1, 1, 1]} />
    </mesh>
  );
}

/**
 * The pointer smoke's interceptor ({@link INTERCEPTOR}): a box declared
 * `gpuDriven`, so the visibility rule passes through it, with a plain
 * material, so every leg draws it. Its R3F `onClick` records
 * `onClick(interceptor)` and stops the event, as a game's selection handler
 * may: R3F raycasts it with no surface filter and calls it before `plot-3`
 * behind it.
 */
function Interceptor({ cover }: { cover: 'centre-half' | 'whole' }) {
  const ref = useSceneEntity<Mesh>({
    id: INTERCEPTOR.id,
    kind: 'probe',
    label: 'Interceptor',
    gpuDriven: true,
  });
  const left = INTERCEPTOR.left[cover];
  const onClick = (e: ThreeEvent<MouseEvent>) => {
    e.stopPropagation();
    recordEvent({
      type: 'onClick',
      object: INTERCEPTOR.id,
      point: [e.point.x, e.point.y, e.point.z],
    });
  };
  return (
    <mesh
      ref={ref}
      position={[(left + INTERCEPTOR.right) / 2, 0.9, INTERCEPTOR.z]}
      onClick={onClick}
    >
      <boxGeometry args={[INTERCEPTOR.right - left, 1.8, 0.1]} />
      <meshBasicMaterial color="#00ffcc" />
    </mesh>
  );
}

/**
 * A recording session as an app reaches core's `RecordingSessionManager`: the
 * WebSocket handler's `recording:start` / `recording:stop`, over an in-page
 * socket that keeps what the handler sends.
 */
function recordingChannel() {
  const sent: string[] = [];
  const ws: WebSocketLike = {
    readyState: 1,
    send: (data) => void sent.push(data),
    close: () => {},
    onmessage: null,
    onclose: null,
    onerror: null,
  };
  new UIBridgeWSHandler({}, { recording: { registry } }).handleConnection(ws, 'scene-smoke');
  return async (type: 'recording:start' | 'recording:stop'): Promise<unknown> => {
    const id = `${type}-${sent.length}`;
    ws.onmessage?.({ data: JSON.stringify({ id, type, timestamp: Date.now() }) });
    for (let i = 0; i < 200; i++) {
      for (const raw of sent) {
        const msg = JSON.parse(raw) as {
          type: string;
          requestId?: string;
          payload: { success: boolean; data?: unknown; error?: string };
        };
        if (msg.type !== 'response' || msg.requestId !== id) continue;
        if (!msg.payload.success) throw new Error(`${type} failed: ${msg.payload.error}`);
        return msg.payload.data;
      }
      await new Promise((done) => setTimeout(done, 5));
    }
    throw new Error(`no response to ${type}`);
  };
}

let recording: ReturnType<typeof recordingChannel> | null = null;
let mountedLeg: LegId | null = null;
let rootState: RootState | null = null;
let panel: HTMLElement | null = null;
let stopFlicker: (() => void) | null = null;
const restoreDraw: Array<() => void> = [];
/** Whether the canvas has fired `webglcontextlost` since mount (the WebGL legs). */
let contextLostSeen = false;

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
  const response = await handlers.getControlSnapshot({ skipSettle: true });
  const scenes = response.success && response.data ? scenesKeyOf(response.data) : undefined;
  if (!scenes) {
    throw new Error(`the snapshot route answered no scenes: ${response.error ?? 'no data'}`);
  }
  return scenes;
}

async function mount(
  leg: LegId,
  {
    frameloop = 'demand',
    timeProbes = false,
    wallPosition,
    gpuDrivenProbe = false,
    interceptor,
  }: MountOptions = {}
): ReturnType<SceneSmokeApi['mount']> {
  if (mountedLeg !== null) return { ok: false, error: `already mounted on ${mountedLeg}` };
  if (gpuDrivenProbe && leg === 'webgl') {
    return {
      ok: false,
      error: 'the gpu-driven probe needs a WebGPURenderer leg (a TSL positionNode)',
    };
  }
  gpuShift.value = GPU_DRIVEN_PROBE.shift;
  gpuDeclaration.set(false);
  const stage = document.getElementById('stage');
  if (!stage) return { ok: false, error: 'the page has no #stage' };
  // The ten-boxes fixture's 11 entities, plus a probe on every leg and the
  // TSL probe on the WebGPURenderer legs, plus the gpu-driven probe, plus the
  // interceptor.
  const entityCount =
    11 +
    (timeProbes ? (leg === 'webgl' ? 1 : 2) : 0) +
    (gpuDrivenProbe ? 1 : 0) +
    (interceptor ? 1 : 0);
  try {
    const created = new Promise<RootState>((done) => {
      createRoot(stage).render(
        <Canvas gl={rendererFor(leg)} frameloop={frameloop} onCreated={done}>
          <TenBoxes
            registry={registry}
            pose={POSE_A}
            clock={clock}
            onPointerEvent={recordEvent}
            wallPosition={wallPosition}
          >
            {timeProbes ? <TimeProbes leg={leg} /> : null}
            {gpuDrivenProbe ? <GpuDrivenProbe /> : null}
            {interceptor ? <Interceptor cover={interceptor} /> : null}
          </TenBoxes>
        </Canvas>
      );
    });
    rootState = await created;
    contextLostSeen = false;
    rootState.gl.domElement.addEventListener('webglcontextlost', () => {
      contextLostSeen = true;
    });
    mountedLeg = leg;
    // The scene mounts in effects after the root is created: wait for its
    // entities and a rendered frame.
    for (let i = 0; i < 300; i++) {
      await nextFrame();
      const city = (await scenes()).find((s) => s.sceneId === 'city');
      if (city && city.entities.length === entityCount && city.provenance.frame > 0) {
        return { ok: true, leg };
      }
      rootState.invalidate();
    }
    return { ok: false, error: `the scene never reported its ${entityCount} entities and a frame` };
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

/**
 * The renderer's backend. R3F types `RootState.gl` as `WebGLRenderer`, but on
 * the two `WebGPURenderer` legs it holds the renderer `rendererFor` built, so
 * it is read as an unknown value and checked.
 */
function backendFields(): Fields | undefined {
  const gl: unknown = state().gl;
  if (!isFields(gl) || !isFields(gl.backend)) return undefined;
  return gl.backend;
}

/** The handle on a WebGPU device this smoke uses (`three`'s backend types do not declare it). */
interface GpuDeviceHandle {
  destroy(): void;
  lost: Promise<unknown>;
}

/** The WebGPU backend's device, checked to carry `destroy` and `lost`. */
function gpuDevice(): GpuDeviceHandle | undefined {
  const device = backendFields()?.device;
  if (!isFields(device) || !(device.lost instanceof Promise)) return undefined;
  const { destroy, lost } = device;
  if (typeof destroy !== 'function') return undefined;
  return { destroy: () => void Reflect.apply(destroy, device, []), lost };
}

/** The WebGL2 backend's context, on the `webgpu-gl` leg. */
function backendGlContext(): WebGL2RenderingContext | undefined {
  const context = backendFields()?.gl;
  return context instanceof WebGL2RenderingContext ? context : undefined;
}

function loseGpu(): string {
  if (mountedLeg === 'webgpu') {
    const device = gpuDevice();
    if (!device) throw new Error('the WebGPU backend has no device to destroy');
    device.destroy();
    return 'WebGPU device destroyed';
  }
  const context = mountedLeg === 'webgl' ? state().gl.getContext() : backendGlContext();
  const extension = context?.getExtension('WEBGL_lose_context');
  if (!context || !extension) throw new Error('no WEBGL_lose_context on the renderer context');
  extension.loseContext();
  return `WebGL context lost (isContextLost: ${String(context.isContextLost())})`;
}

/** The element-state route's answer, its `data` checked to carry a boolean `visible`. */
function elementStateAnswer(
  response: Awaited<ReturnType<typeof handlers.getElementState>>
): ElementStateAnswer {
  const answer: ElementStateAnswer = { success: response.success };
  if (response.error !== undefined) answer.error = response.error;
  if (response.data === undefined) return answer;
  const data = fieldsOf(response.data, 'the element state');
  if (typeof data.visible !== 'boolean') {
    throw new Error(`the element state carries no boolean \`visible\`: ${JSON.stringify(data)}`);
  }
  answer.data = { visible: data.visible };
  for (const key of ['visibilityReason', 'occludedBy'] as const) {
    const value = data[key];
    if (value === undefined) continue;
    if (typeof value !== 'string') {
      throw new Error(`the element state's \`${key}\` is not a string: ${JSON.stringify(data)}`);
    }
    answer.data[key] = value;
  }
  return answer;
}

const api: SceneSmokeApi = {
  mount,
  scenes,
  elementState: async (id) => elementStateAnswer(await handlers.getElementState(id)),
  invoke,
  async act(id, request) {
    const response = (await handlers.executeElementAction(id, request)) as {
      success: boolean;
      data?: ElementActionAnswer;
      error?: string;
    };
    if (!response.data) {
      throw new Error(`executeElementAction failed at the route: ${response.error ?? 'no data'}`);
    }
    return response.data;
  },
  async relay(id, request) {
    return (await executeCommand(
      'executeElementAction',
      { id, request },
      EMPTY_BRIDGE
    )) as ElementActionAnswer;
  },
  events: () => recorded.slice(),
  clearEvents() {
    recorded = [];
  },
  async startRecording() {
    recording = recordingChannel();
    await recording('recording:start');
  },
  async stopRecording(): Promise<RecordedClick[]> {
    if (!recording) throw new Error('no recording session is running');
    // Past the session's settle window (300 ms) for every click it saw.
    await new Promise((done) => setTimeout(done, 800));
    const result = (await recording('recording:stop')) as { interactions: RecordedClick[] };
    recording = null;
    return result.interactions.map((i) => ({
      actionType: i.actionType,
      targetElementId: i.targetElementId,
      targetFingerprint: i.targetFingerprint,
      ...(i.point ? { point: { ...i.point } } : {}),
    }));
  },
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
  suppressDraw(meshName) {
    if (meshName === null) {
      for (const restore of restoreDraw.splice(0)) restore();
      return;
    }
    const mesh = state().scene.getObjectByName(meshName) as Mesh | undefined;
    if (!mesh) throw new Error(`no mesh named "${meshName}"`);
    const material = mesh.material as Material;
    const { colorWrite, depthWrite } = material;
    material.colorWrite = false;
    material.depthWrite = false;
    material.needsUpdate = true;
    restoreDraw.push(() => {
      material.colorWrite = colorWrite;
      material.depthWrite = depthWrite;
      material.needsUpdate = true;
    });
  },
  loseGpu,
  async gpuLossReported(timeoutMs) {
    if (mountedLeg !== 'webgpu') {
      // The canvas fires `webglcontextlost` from a task queued by `loseContext()`.
      return pollUntilReported(() => contextLostSeen, timeoutMs);
    }
    const device = gpuDevice();
    if (!device) return false;
    return raceUntilReported(device.lost, timeoutMs);
  },
  async gpuProbe({ shift, declared }) {
    if (shift !== undefined) gpuShift.value = shift;
    if (declared === undefined) return;
    gpuDeclaration.set(declared);
    for (let i = 0; i < 300; i++) {
      await nextFrame();
      const city = (await scenes()).find((s) => s.sceneId === 'city');
      const row = city?.entities.find((e) => e.id === GPU_DRIVEN_PROBE.id);
      if (row && (row.gpuDriven === true) === declared) return;
    }
    throw new Error(`the gpu-driven probe's row never read gpuDriven ${String(declared)}`);
  },
  rafTicks: () => rafTicks,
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
