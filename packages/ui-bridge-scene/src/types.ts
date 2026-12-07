/**
 * The public types of `@qontinui/ui-bridge-scene`: what an app passes in (its
 * world clock, its entities' actions) and what the `scenes` snapshot key
 * carries out.
 */
import type { PixelRegionHashRefusal } from '@qontinui/ui-bridge';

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
 * One custom action on a scene entity. `effect` and `paramSchema` are required
 * by the type, so every entity action reaches the wire with its safety class
 * and its parameter contract declared.
 */
export interface SceneEntityAction {
  id: string;
  label?: string;
  description?: string;
  effect: SceneActionEffect;
  /**
   * JSON Schema for the action's params. Required: an agent reads it on the
   * entity's row (`GET /control/element/scene:<sceneId>:<entityId>`), and every
   * door that dispatches the action validates the call against it before the
   * handler runs, in the host's `paramValidation` mode (core's
   * `gateActionParams`). A parameterless action declares
   * `{ type: 'object', properties: {}, additionalProperties: false }`.
   */
  paramSchema: Record<string, unknown>;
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
  /**
   * Screen rect of the world bounds, clipped to the canvas, viewport CSS px.
   * `null` when the entity is `hidden`, `unmeasured` with no box, or
   * `offscreen` outside the camera's frustum or with no rect on the canvas. An
   * entity `offscreen` only because its rect lies outside the viewport keeps
   * its bounds.
   */
  projectedBounds: ScreenRect | null;
  visibility: SceneVisibility;
  occludedBy?: string;
  occludedPct?: number;
  domOcclusion: DomOcclusion;
  /**
   * How the entity was registered: `declared` by the app's `useSceneEntity`,
   * or `auto` by `useGltfEntities` from a loaded asset's `extras.bridge`.
   */
  registration: SceneEntityRegistration;
}

/** How an entity was registered (see {@link SceneEntityEntry.registration}). */
export type SceneEntityRegistration = 'declared' | 'auto';

/** Why an auto-registration source left a node unregistered. */
export type SceneRegistrationIssueCode =
  | 'duplicate_entity_id'
  | 'entity_cap_exceeded'
  | 'invalid_bridge_extras';

/**
 * One node an auto-registration source (`useGltfEntities`) refused. `id` is
 * the entity id it would have had (sanitised, when it came from the asset),
 * `path` the node's slugified name path, and `count` how many nodes one
 * `entity_cap_exceeded` issue stands for.
 */
export interface SceneRegistrationIssue {
  code: SceneRegistrationIssueCode;
  id?: string;
  path?: string;
  count?: number;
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
  /**
   * True while the dev time control holds the scene frozen: R3F's frameloop
   * is `never` and the world clock has been asked to freeze (an asynchronous
   * clock may still be acknowledging). It certifies the bridge's clock
   * and the frameloop, not the app's shaders: a material that reads TSL `time`
   * still moves (README "Freezing").
   */
  frozen: boolean;
  /**
   * The render loop clock's elapsed time, in seconds (R3F's
   * `clock.elapsedTime`): what a `useFrame` reading the loop clock sees. Held
   * while frozen; each `time.step` frame advances it by exactly 1/60.
   */
  sceneTime: number;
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
  /** What the scene's auto-registration sources refused; empty when nothing was. */
  registrationIssues: SceneRegistrationIssue[];
}

/**
 * A rectangle of the readback's render target, in whole pixels, origin at the
 * target's TOP-LEFT corner: the entity's `projectedBounds`, taken relative to
 * the canvas and multiplied by the drawing buffer's device pixels per CSS
 * pixel on each axis (its size over the canvas's CSS size, not the viewport's
 * reported `dpr`), widened to whole pixels and clipped to the target.
 */
export interface SceneReadbackRegion {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * The stability control: the with-entity state rendered a second time, after
 * the ablation, and hashed again.
 */
export interface SceneReadbackStability {
  /** `true` when the second with-entity render hashed exactly as the first. */
  stable: boolean;
  /** SHA-256 of the region in the second with-entity render. */
  repeatSha256: string;
}

/** What every `readback` answer carries, whatever its verdict. */
export interface SceneReadbackReading {
  entityId: string;
  /** SHA-256 of the region's RGBA bytes (rows top to bottom) with the entity drawn. */
  sha256: string;
  /** SHA-256 of the same region rendered with ONLY the entity hidden: the ablation. */
  backgroundSha256: string;
  region: SceneReadbackRegion;
  /** The render target the region was read from: the drawing buffer's size. */
  target: { width: number; height: number };
  /** The renderer that drew the three renders, as provenance names it. */
  renderer: string;
  backend: 'webgl2' | 'webgpu';
  /** The scene's frame (provenance `frame`) when the readback was taken. */
  frame: number;
  stability: SceneReadbackStability;
}

/**
 * Why the scene component's `readback` action refused `readback_unavailable`:
 * its `reason` field.
 *
 * - `context-lost`: a lost WebGL context, or a lost or destroyed WebGPU
 *   device, before or during the readback. A lost context reads back zeros,
 *   which would hash as `differs: false`. A read on a WebGPU device being
 *   lost can fail before the device reads lost, so after a render or read
 *   failed the readback waits for the device's loss, up to one second; a
 *   loss inside that bound reads `context-lost`.
 * - `render-failed`: the renderer threw drawing the readback's target, and no
 *   loss was seen inside that bound.
 * - `read-failed`: a read rejected, came back the wrong size, or read nothing,
 *   and no loss was seen inside that bound.
 * - `no-drawing-buffer`: the drawing buffer has no pixels.
 * - `scale-mismatch`: no one pixel ratio sizes the drawing buffer from the
 *   canvas's CSS size, so where the entity's bounds fall in it is not known.
 * - a {@link PixelRegionHashRefusal} code: the hash's own refusal
 *   (`sha256_unavailable` where there is no `crypto.subtle`).
 */
export type SceneReadbackUnavailableReason =
  | 'context-lost'
  | 'render-failed'
  | 'read-failed'
  | 'no-drawing-buffer'
  | 'scale-mismatch'
  | PixelRegionHashRefusal;

/**
 * The answer of the scene component's `readback` action.
 *
 * - `verdict: 'differs'`, `differs: true`: the entity put pixels in its region
 *   (its region differs from the ablation).
 * - `verdict: 'equal'`, `differs: false`: the region is the same with and
 *   without it, so it drew nothing there (an entity behind a wall).
 * - `verdict: 'unknown'`, `differs: null`: the same state did not render the
 *   same twice, so no comparison means anything. Both with-entity hashes are
 *   reported (`sha256`, `stability.repeatSha256`). Never read as either answer.
 */
export type SceneReadback =
  | (SceneReadbackReading & { verdict: 'differs'; differs: true })
  | (SceneReadbackReading & { verdict: 'equal'; differs: false })
  | (SceneReadbackReading & { verdict: 'unknown'; differs: null; unknownReason: 'unstable' });
