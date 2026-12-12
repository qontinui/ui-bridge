/**
 * The page's smoke API, `window.SceneSmoke`: what the in-page fixture app
 * (`app.tsx`) exposes and the node-side helpers (`page.ts`) call. Types and
 * literal ids only, so both sides share one shape and neither loads the other.
 */
import type { ControlActionRequest } from '@qontinui/ui-bridge';
import type { SceneEntry, ScreenRect } from '../../types';

/**
 * Which three.js renderer draws the fixture: `webgl` is `WebGLRenderer`, React
 * Three Fiber's default; `webgpu` is `WebGPURenderer` on its WebGPU backend;
 * `webgpu-gl` is `WebGPURenderer` forced onto its WebGL2 backend.
 */
export type LegId = 'webgl' | 'webgpu' | 'webgpu-gl';

/** The executor's answer to a component action (core hoists a refusal's `code`). */
export interface ActionAnswer {
  success: boolean;
  result?: unknown;
  error?: string;
  code?: string;
  failureDetails?: { errorCode?: string; context?: Record<string, unknown> };
}

/** The element-state route's answer for one element. */
export interface ElementStateAnswer {
  success: boolean;
  error?: string;
  data?: { visible: boolean; visibilityReason?: string; occludedBy?: string };
}

/** The freeze smoke's probe entities (`app.tsx` `TimeProbes`). */
export const TIME_PROBES = {
  /** Coloured from an app-owned uniform set from the loop clock, on every leg. */
  uniform: 'uniform-probe',
  /** Coloured from TSL `time`, on the two `WebGPURenderer` legs only. */
  tslTime: 'tsl-time-probe',
} as const;

/**
 * The gpu-driven smoke's probe (`app.tsx` `GpuDrivenProbe`, `WebGPURenderer`
 * legs only): a box whose TSL `positionNode` adds `shift` world units along x
 * to every vertex, so the GPU draws it away from where its CPU geometry, and
 * so the raycast, places it.
 */
export const GPU_DRIVEN_PROBE = {
  id: 'gpu-driven-probe',
  /** Where its CPU geometry stands, clear of every other entity in pose A. */
  position: [1, 3.5, 0] as [number, number, number],
  /** The world units its `positionNode` moves it along x at mount. */
  shift: 3,
} as const;

export interface MountOptions {
  /** R3F's frameloop: `demand` (the default) renders only when something changed. */
  frameloop?: 'always' | 'demand' | 'never';
  /** Add the freeze smoke's probes ({@link TIME_PROBES}). */
  timeProbes?: boolean;
  /** Where the fixture's wall stands (`ten-boxes.tsx` `WALL_POSITION` by default). */
  wallPosition?: [number, number, number];
  /**
   * Add the gpu-driven smoke's probe ({@link GPU_DRIVEN_PROBE}), undeclared and
   * moved by its full shift. `WebGPURenderer` legs only: a mount on `webgl`
   * refuses it.
   */
  gpuDrivenProbe?: boolean;
  /**
   * Add the pointer smoke's interceptor ({@link INTERCEPTOR}): a box declared
   * `gpuDriven`, drawn with a plain material (so on every leg), in front of
   * `plot-3` in pose A, whose R3F `onClick` records itself and stops the
   * event. `centre-half` covers the half of `plot-3` that holds its centre,
   * `whole` all of it.
   */
  interceptor?: 'centre-half' | 'whole';
}

/**
 * The pointer smoke's interceptor (`app.tsx` `Interceptor`): a box 10 units
 * from the pose-A camera, 2 units in front of `plot-3`, over x from `left` to
 * 6.6 and y from 0 to 1.8. `plot-3`'s centre is at x 6 there; `centre-half`
 * starts just left of it, so it covers the centre and the grid's right
 * columns and leaves the two left ones clear, and `whole` starts left of all
 * of `plot-3`. By three.js's projection of pose A on the 640 x 400 canvas,
 * `centre-half`'s left edge falls at canvas x 317.6, `plot-3`'s centre at 320
 * and the next grid column left at 311.7.
 */
export const INTERCEPTOR = {
  id: 'interceptor',
  left: { 'centre-half': 5.95, whole: 5.4 },
  right: 6.6,
  z: 2,
} as const;

/** What {@link SceneSmokeApi.gpuProbe} changes; an absent field is left as it is. */
export interface GpuProbeChange {
  /** The world units its `positionNode` moves it along x. */
  shift?: number;
  /** Whether the app declares it `gpuDriven`. */
  declared?: boolean;
}

/**
 * One R3F pointer event a fixture mesh received (`ten-boxes.tsx`
 * `FixtureEvent`): the handler (`onClick`, `onPointerOver`, …), the object it
 * fired on, and the world point R3F's raycast hit.
 */
export interface RecordedEvent {
  type: string;
  object: string;
  point: [number, number, number];
}

/** An element action's answer: the action response, unwrapped from the route envelope on the executor door. */
export interface ElementActionAnswer {
  success: boolean;
  error?: string;
  code?: string;
  pointerTarget?: { x: number; y: number; detail?: Record<string, unknown> };
  failureDetails?: { errorCode?: string; context?: Record<string, unknown> };
}

/** One interaction a recording session recorded (`RecordedInteraction`, the fields the smoke reads). */
export interface RecordedClick {
  actionType: string;
  targetElementId: string | null;
  targetFingerprint: string | null;
  point?: { x: number; y: number };
}

export type MountResult = { ok: true; leg: LegId } | { ok: false; error: string };

export interface SceneSmokeApi {
  /** Mount the fixture on `leg`'s renderer and wait until its first frame is measured. */
  mount(leg: LegId, options?: MountOptions): Promise<MountResult>;
  /** The snapshot route's `scenes` key (`getControlSnapshot`). */
  scenes(): Promise<SceneEntry[]>;
  /** The element-state route (`getElementState`). */
  elementState(id: string): Promise<ElementStateAnswer>;
  /** The component-action route (`invokeComponentAction`), unwrapped to the executor's answer. */
  invoke(
    componentId: string,
    actionId: string,
    params?: Record<string, unknown>
  ): Promise<ActionAnswer>;
  /** An element action through the executor door (`executeElementAction` route). */
  act(id: string, request: ControlActionRequest): Promise<ElementActionAnswer>;
  /** An element action through the relay door (core's `executeCommand('executeElementAction', …)`). */
  relay(id: string, request: Record<string, unknown>): Promise<ElementActionAnswer>;
  /** Every R3F pointer event the fixture's meshes received since the last {@link clearEvents}, in order. */
  events(): RecordedEvent[];
  clearEvents(): void;
  /** Start a recording session (core's `RecordingSessionManager`) over the fixture's registry. */
  startRecording(): Promise<void>;
  /**
   * Wait until the session's settle window has passed, stop it, and answer
   * what it recorded.
   */
  stopRecording(): Promise<RecordedClick[]>;
  /** Put an opaque DOM panel, `data-ui-bridge-id="info-panel"`, over `rect` (viewport CSS px). */
  openPanel(rect: ScreenRect): void;
  closePanel(): void;
  /**
   * Make the mesh named `meshName` change colour at every render of the scene
   * (`null` restores it): a scene that never renders the same twice.
   */
  flicker(meshName: string | null): void;
  /**
   * Make the mesh named `meshName` draw nothing while staying a surface to the
   * raycast: its material's `colorWrite` and `depthWrite` go `false`, and its
   * `visible` flags stay as they were, so the snapshot still calls it visible
   * (`null` restores every suppressed mesh). The health smoke's undrawn entity.
   */
  suppressDraw(meshName: string | null): void;
  /**
   * Make the renderer's GPU unreadable the way the leg can lose it: a WebGL
   * context lost through `WEBGL_lose_context`, or the WebGPU device destroyed.
   * Answers what was done.
   */
  loseGpu(): string;
  /**
   * Wait, up to `timeoutMs`, until the browser has reported a {@link loseGpu}
   * loss: on the WebGPU leg, until the device's `lost` promise settles, which
   * it does on the content timeline after `destroy()` returns; on the WebGL
   * legs, until the canvas has fired `webglcontextlost`, which Chromium fires
   * from a task queued by `loseContext()`. Answers, as soon as it is reported,
   * whether it was. How fast that is depends on the host's load, so callers
   * pass a deadline (`../loss-report-wait.ts` `lossReportBudgetMs`), not an
   * expectation of how fast.
   */
  gpuLossReported(timeoutMs: number): Promise<boolean>;
  /**
   * Change the gpu-driven probe ({@link GPU_DRIVEN_PROBE}): its shader's shift,
   * or the app's `gpuDriven` declaration. Resolves once the snapshot's row
   * reads the declaration asked for, or rejects when it never does.
   */
  gpuProbe(change: GpuProbeChange): Promise<void>;
  /** How many `requestAnimationFrame` callbacks the page has run since it loaded. */
  rafTicks(): number;
  /**
   * A `readback` of `entityId` that loses the GPU ({@link loseGpu}) inside the
   * readback's own first render, from `scene.onBeforeRender`: the context or
   * device is readable when the readback starts and is not by the time it
   * reads. `during` is where the loss happened: `render-target` when the
   * renderer was drawing into an offscreen target, as the readback does.
   */
  loseGpuDuringReadback(
    entityId: string
  ): Promise<{ lost: string; during: 'render-target' | 'canvas' | 'never'; answer: ActionAnswer }>;
}

declare global {
  interface Window {
    SceneSmoke: SceneSmokeApi;
  }
}
