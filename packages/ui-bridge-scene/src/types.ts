/**
 * The public types of `@qontinui/ui-bridge-scene`: what an app passes in (its
 * world clock, its entities' actions) and what the `scenes` snapshot key
 * carries out.
 */

/** A screen rectangle in CSS pixels. */
export interface ScreenRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * The app's world clock, read for provenance: the simulation tick and the sun
 * position that tick implies. An app without one passes none, and the snapshot
 * then reads `worldTick: null` with the reason `no-world-clock`.
 */
export interface SceneWorldClock {
  tick(): number;
  sunPosition(): [number, number, number];
}

/** The safety class of a scene action. Required: an undeclared effect resolves to unknown. */
export type SceneActionEffect = 'read' | 'write' | 'destructive';

/**
 * One custom action on a scene entity. `effect` is required by the type, so
 * every entity action reaches the wire with its safety class declared.
 */
export interface SceneEntityAction {
  id: string;
  label?: string;
  description?: string;
  effect: SceneActionEffect;
  handler: (params?: unknown, options?: { signal?: AbortSignal }) => unknown | Promise<unknown>;
}

/**
 * Where an entity stands this frame.
 *
 * `visible`, `occluded`, `offscreen` and `unmeasured` are the four measured
 * states. Two more are named so that neither is folded into a measured one:
 * `hidden` (the three.js object, or an ancestor, has `visible = false`) and
 * `sub-pixel` (its projection fits inside one CSS pixel). Their element rows
 * read `visibilityReason: 'hidden'` and `'no-layout'`.
 */
export type SceneVisibility =
  | 'visible'
  | 'occluded'
  | 'offscreen'
  | 'unmeasured'
  | 'hidden'
  | 'sub-pixel';

/**
 * Whether the DOM was hit-tested over the entity's visible points. Without a
 * layout (jsdom, no `elementFromPoint`, a zero-size host) nothing was measured
 * and the entry says so rather than reading as clear.
 */
export type DomOcclusion = 'measured' | 'not-measured';

/** One entity's row in a scene entry. */
export interface SceneEntityEntry {
  id: string;
  elementId: string;
  kind: string;
  label: string;
  /** World transform, rounded to 1e-6. */
  transform: {
    position: [number, number, number];
    quaternion: [number, number, number, number];
    scale: [number, number, number];
  };
  /** Screen rect of the world bounds, clipped to the canvas, viewport CSS px; `null` when offscreen or hidden. */
  projectedBounds: ScreenRect | null;
  visibility: SceneVisibility;
  occludedBy?: string;
  occludedPct?: number;
  domOcclusion: DomOcclusion;
}

/** The camera as provenance. Numbers are rounded to 1e-6. */
export interface SceneCameraProvenance {
  type: string;
  position: [number, number, number];
  quaternion: [number, number, number, number];
  fov?: number;
  near: number;
  far: number;
  zoom: number;
}

/** What the snapshot was measured against. */
export interface SceneProvenance {
  /** The unmasked renderer string, or `null` with `rendererReason`. */
  renderer: string | null;
  rendererReason?: string;
  backend: 'webgl2' | 'webgpu' | 'none';
  /** Frames this bridge has seen since it mounted. */
  frame: number;
  camera: SceneCameraProvenance;
  /** `null` with `worldClockReason` when the app has no world clock. */
  worldTick: number | null;
  sunPosition: [number, number, number] | null;
  worldClockReason?: 'no-world-clock' | 'world-clock-unreadable';
  /** Epoch milliseconds. */
  capturedAt: number;
}

/** One mounted scene, as the `scenes` snapshot key carries it. */
export interface SceneEntry {
  sceneId: string;
  provenance: SceneProvenance;
  viewport: { width: number; height: number; dpr: number };
  capabilities: { readback: boolean; timeControl: boolean };
  entities: SceneEntityEntry[];
}
