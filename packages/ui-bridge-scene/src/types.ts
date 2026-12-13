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
  /**
   * The simulation kernel's hash of its own state, served as
   * `provenance.kernelHash`. Optional: a clock without it (or one answering
   * `null`) reads `kernelHash: null` with `kernelHashReason: 'no-kernel-hash'`.
   */
  stateHash?(): string | null;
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

/** One app value an entity carries (see {@link SceneEntityState}). */
export type SceneEntityValue = string | number | boolean | null;

/**
 * An entity's domain state, read from the app state the component renders
 * from: a value, never a reader callback (plan 2026-12-06 D12). Passed as
 * `useSceneEntity({ state })`; each commit that changes it updates the row
 * without re-registering it.
 *
 * - `enabled: false` marks the entity unavailable: its element row reads
 *   `enabled: false` / `disabled: true`, and every door refuses its custom
 *   actions and pointer verbs as disabled before a handler runs. Absent reads
 *   as enabled.
 * - `values` are served as `scenes[].entities[].state.values`, at most
 *   {@link SCENE_ENTITY_STATE_MAX_KEYS} keys with strings of at most
 *   {@link SCENE_ENTITY_STATE_MAX_STRING} characters; anything past a cap is
 *   cut, and the entry says `truncated: true`.
 */
export interface SceneEntityState {
  enabled?: boolean;
  values?: Readonly<Record<string, SceneEntityValue>>;
}

/** The most keys {@link SceneEntityState.values} keeps. */
export const SCENE_ENTITY_STATE_MAX_KEYS = 32;

/** The most characters (code points) a key or string value in {@link SceneEntityState.values} keeps. */
export const SCENE_ENTITY_STATE_MAX_STRING = 256;

/**
 * An entity's state as the scenes block serves it: present only for an entity
 * whose app passed a `state`. Inside a `data-bridge-redact` host, `values`
 * reads `[REDACTED]` (the same verdict as `kind` and `label`); `enabled` is
 * not content and is served as the element row serves it.
 */
export interface SceneEntityStateEntry {
  enabled: boolean;
  values: Readonly<Record<string, SceneEntityValue>> | '[REDACTED]';
  /** Present when a cap cut the app's values (see {@link SceneEntityState}). */
  truncated?: true;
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
  /**
   * World transform, rounded to 1e-6. For an object scaled to 0 on some axis,
   * or under an ancestor that is (its world matrix, or that of an ancestor
   * it is derived from, has a column of zeros; the walk up the ancestors
   * stops at a `matrixWorldAutoUpdate` other than true, even on an object
   * from an older second copy of three that derives the world matrix
   * whatever the flag), or whose world matrix's
   * determinant computes to exactly 0, `quaternion` is the identity and
   * `scale` is the world matrix's column lengths: the length in the world of
   * each of the object's local axes. Beyond a size or a stretch of about
   * 1e9, rounding noise in those lengths can reach the 1e-6 grid. Any other
   * world matrix is served as three.js's `decompose` reads it, including one
   * made singular some other way, such as by hand, whose determinant
   * computes to noise, so its reading carries that noise. Under an
   * ancestor scaled close to 0, but not to 0, on some axis, a turn below that
   * scale that tilts the axis leaves rounding noise in that reading, which
   * reaches the 1e-6 grid from a scale of about 1e-11; an object's own axis
   * scaled close to 0, and turns about that axis, leave none, down to a
   * scale of about 1e-158. Below that, the length of a column loses
   * precision, so (when not served as the identity) the rotation read from a
   * column that short drifts, more as it shrinks, and from about 2e-162 is
   * not finite (null in JSON). A matrix holding NaN or Infinity, or an entry
   * above about 1e154 in magnitude, can serve values that are not finite
   * too, and wrong values beside them.
   */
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
   * its bounds. A {@link SceneEntityEntry.gpuDriven} entity's are its CPU
   * geometry's, not the drawn extent.
   */
  projectedBounds: ScreenRect | null;
  visibility: SceneVisibility;
  occludedBy?: string;
  occludedPct?: number;
  domOcclusion: DomOcclusion;
  /**
   * How `visibility` was measured: `raycast-grid` by rays through a 5 x 5
   * grid over the projected bounds, `raycast-centroids` by rays through the
   * entity's triangle centroids (no grid ray met it), or `none` when no ray
   * measured it — `hidden`, `offscreen`, `sub-pixel`, `unmeasured`, and every
   * {@link SceneEntityEntry.gpuDriven} entity.
   */
  visibilityMethod: SceneVisibilityMethod;
  /**
   * Present only when the app declared the entity GPU-driven (`gpuDriven:
   * true` on `useSceneEntity` or `registerEntity`): a shader moves what is
   * drawn, so the CPU geometry the raycast sees is not where it is drawn. Such
   * an entity is never raycast and reads `unmeasured` with
   * `visibilityMethod: 'none'`; its `projectedBounds` are the CPU geometry's,
   * not the drawn extent. Readback is the arbiter of what it drew. Its CPU
   * geometry is no surface for other entities' rows either: it occludes none
   * of them, and `pick` and recorded clicks pass through it.
   */
  gpuDriven?: true;
  /**
   * How the entity was registered: `declared` by the app's `useSceneEntity`,
   * or `auto` by `useGltfEntities` from a loaded asset's `extras.bridge`.
   */
  registration: SceneEntityRegistration;
  /** The app's domain state for the entity; absent when the app passed none. */
  state?: SceneEntityStateEntry;
}

/** How an entity's visibility was measured (see {@link SceneEntityEntry.visibilityMethod}). */
export type SceneVisibilityMethod = 'raycast-grid' | 'raycast-centroids' | 'none';

/** How an entity was registered (see {@link SceneEntityEntry.registration}). */
export type SceneEntityRegistration = 'declared' | 'auto';

/**
 * Why an auto-registration source (`useGltfEntities`) reports a node it does
 * not hold: it refused the node at the walk, or a later registration replaced
 * the entity the walk registered for it. An id other code unregisters is not
 * reported.
 */
export type SceneRegistrationRefusalCode =
  | 'duplicate_entity_id'
  | 'entity_cap_exceeded'
  | 'invalid_bridge_extras';

/**
 * One node an auto-registration source does not hold: a node it refused at
 * the walk, or a node the walk registered that a later registration replaced.
 * `id` is the entity id the node has, or would have had (sanitised, when it
 * came from the asset), `path` the node's slugified name path, and `count` how
 * many nodes one `entity_cap_exceeded` refusal stands for.
 */
export interface SceneRegistrationRefusal {
  code: SceneRegistrationRefusalCode;
  id?: string;
  path?: string;
  count?: number;
}

/**
 * One object two or more entities, declared or auto, are registered with:
 * `ids` names every one of them, sorted.
 */
export interface SceneSharedObjectIssue {
  code: 'shared_object';
  ids: string[];
}

/** One of a scene entry's `registrationIssues`, told apart by its `code`. */
export type SceneRegistrationIssue = SceneRegistrationRefusal | SceneSharedObjectIssue;

/** Every code a registration issue can carry. */
export type SceneRegistrationIssueCode = SceneRegistrationIssue['code'];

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
   * The freshness token: a hash of the scene id, `frame`, `worldTick` and the
   * camera pose. Pass it back as `ifToken` on any scene component action
   * (`camera.set`, `time.step`, …) and the action is refused
   * `scene_token_stale`, before it acts, when the scene has moved since. On a
   * scene that renders continuously it changes every frame: freeze first.
   */
  token: string;
  /**
   * The world clock's `stateHash()`, or `null` with `kernelHashReason`:
   * `no-kernel-hash` when there is no clock, it has no `stateHash`, or it
   * answers `null`; `kernel-hash-unreadable` when it throws or answers
   * something that is not a string.
   */
  kernelHash: string | null;
  kernelHashReason?: 'no-kernel-hash' | 'kernel-hash-unreadable';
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

/**
 * Whether the scene's GPU can draw: `ok`, `lost` (with `gpuReason`), or
 * `unknown` when the renderer is not one the bridge watches (a renderer that
 * is neither a three.js `WebGLRenderer` nor a `WebGPURenderer`, a
 * `WebGPURenderer` with no device yet when the scene mounted, or a canvas that
 * takes no event listener), or the scene is not mounted.
 */
export type SceneGpuHealth = 'ok' | 'lost' | 'unknown';

/**
 * Why `gpu` reads what it does:
 * - `context-lost`: the canvas fired `webglcontextlost` (a `WebGLRenderer`, or
 *   a `WebGPURenderer` on its WebGL2 backend), and no `webglcontextrestored`
 *   since;
 * - `device-lost`: the WebGPU device's `lost` promise settled (a loss, or a
 *   `destroy()`); a WebGPU device is never restored;
 * - `unwatched-renderer`: `gpu` is `unknown`: nothing is watching this
 *   renderer (one the bridge does not watch, or a scene not mounted).
 */
export type SceneGpuReason = 'context-lost' | 'device-lost' | 'unwatched-renderer';

/**
 * Whether the last completed readback agrees with what the snapshot said
 * about the entity it read:
 * - `agrees`: the snapshot called it `visible` and it drew in its region, or
 *   `occluded` and it drew nothing there;
 * - `disagrees`: the snapshot called it `visible`, and it drew nothing in its
 *   region (`differs: false`): the view does not show what the snapshot says;
 * - `unknown`: no readback has completed, the readback was unstable (never
 *   `disagrees`), or the snapshot made no claim the reading can check
 *   (`unknownReason`).
 */
export type SceneDrawnAgreement = 'agrees' | 'disagrees' | 'unknown';

/** Why `drawn.agreement` reads `unknown`. */
export type SceneDrawnUnknownReason =
  /** No readback has completed on this scene since it mounted. */
  | 'no-readback'
  /** The readback's own stability control failed (`verdict: 'unknown'`). */
  | 'unstable'
  /**
   * The entity was `occluded` and still drew: occlusion is measured at sample
   * points, so a sliver between them may show, and a drawn pixel does not
   * contradict it.
   */
  | 'occlusion-is-sampled'
  /** The entity was `unmeasured` or `sub-pixel`: the snapshot claimed nothing to check. */
  | 'no-visibility-claim';

/** The last completed readback, as health keeps it. */
export interface SceneDrawnHealth {
  agreement: SceneDrawnAgreement;
  unknownReason?: SceneDrawnUnknownReason;
  /** The entity the readback read; absent before any readback completed. */
  entityId?: string;
  /** The scene's frame (provenance `frame`) the readback was taken at. */
  frame?: number;
  /** What the snapshot called the entity when the readback measured it. */
  visibility?: SceneVisibility;
  /** The readback's `differs`: `true` drawn, `false` undrawn, `null` unstable. */
  differs?: boolean | null;
}

/**
 * Whether the scene's view can be trusted to show what its snapshot says.
 * It is read from passive watchers installed at mount (the canvas's WebGL
 * context events, the WebGPU device's `lost` promise) and from the readbacks
 * an agent asked for: health itself never renders and never reads pixels.
 */
export interface SceneHealth {
  gpu: SceneGpuHealth;
  gpuReason?: SceneGpuReason;
  drawn: SceneDrawnHealth;
}

/** One mounted scene, as the `scenes` snapshot key carries it. */
export interface SceneEntry {
  sceneId: string;
  provenance: SceneProvenance;
  viewport: { width: number; height: number; dpr: number };
  capabilities: { readback: boolean; timeControl: boolean };
  /** GPU loss and undrawn entities (README "Health"). */
  health: SceneHealth;
  entities: SceneEntityEntry[];
  /**
   * The issues of the scene's auto-registration sources, for the nodes each
   * refused at its walk or lost to a later registration, then one
   * `shared_object` issue for each object two or more entities, declared or
   * auto, are registered with; empty when there is neither.
   */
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
 *   failed the readback waits for the device's loss report; a report before
 *   the wait ends reads `context-lost`.
 * - `loss-unsettled`: a WebGPU render threw or a read failed, and the wait for
 *   the device's loss report ended with none, so whether the device is lost
 *   is UNKNOWN: the failure may be the loss, reported late (a starved host
 *   took 5125 ms), or a failure of its own. The wait ends at the caller's
 *   abort (a component action's `timeoutMs`), or at 10 000 ms when there is
 *   none. The refusal carries `failure` (`'render'` or `'read'`: what
 *   failed), `waitedMs` (how long the report was waited for, in ms) and
 *   `ended` (`'ceiling'` or `'aborted'`: which end came first).
 * - `render-failed`: the WebGL renderer (a `WebGLRenderer`, or a
 *   `WebGPURenderer` on its WebGL2 backend) threw drawing the readback's
 *   target, and its context is not lost. A WebGL context reads lost at once,
 *   so this names the failure; a WebGPU render failure is `loss-unsettled`.
 * - `read-failed`: a WebGL read rejected, came back the wrong size, or read
 *   nothing, and its context is not lost; a WebGPU read failure is
 *   `loss-unsettled`.
 * - `no-drawing-buffer`: the drawing buffer has no pixels.
 * - `scale-mismatch`: no one pixel ratio sizes the drawing buffer from the
 *   canvas's CSS size, so where the entity's bounds fall in it is not known.
 * - a {@link PixelRegionHashRefusal} code: the hash's own refusal
 *   (`sha256_unavailable` where there is no `crypto.subtle`).
 */
export type SceneReadbackUnavailableReason =
  | 'context-lost'
  | 'loss-unsettled'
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
