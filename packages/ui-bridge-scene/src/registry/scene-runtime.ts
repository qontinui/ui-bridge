/**
 * One mounted scene: its entities, their element rows, its component and its
 * snapshot entry. Framework-free — `<SceneBridge>` supplies a {@link SceneView}
 * and a {@link SceneLoop} read off React Three Fiber's store.
 *
 * Each entity is the element `scene:<sceneId>:<entityId>`: a geometry-backed
 * row whose host is the scene's canvas and whose rect and visibility come from
 * the reader, never from the canvas (core `core/geometry-element.ts`).
 */
import {
  REDACTED_VALUE,
  describeOccluder,
  verdictOf,
  type GeometryPointerTarget,
  type GeometryPointerVerb,
  type GeometryReading,
  type UIBridgeRegistry,
} from '@qontinui/ui-bridge';
import type { Camera, Object3D } from 'three';
import { pickAt, type PickResult } from '../geometry/picking';
import {
  pointerTargetActions,
  pointerTargetFor,
  type PointerRefusal,
  type ScenePointerTarget,
} from '../geometry/pointer-target';
import { isWithin, updateWorld, type CanvasFrame } from '../geometry/scene-graph';
import {
  measureEntity,
  type DomProbe,
  type EntityMeasurement,
  type MeasureContext,
} from '../geometry/visibility';
import {
  cameraProvenance,
  kernelHashReading,
  rendererIdentity,
  worldClockReading,
  worldTransform,
} from '../provenance/provenance';
import { watchGpu, type GpuWatch } from '../readback/gpu';
import { drawnHealth, type ReadbackOutcome } from '../readback/health';
import { readback, readbackAvailable } from '../readback/readback';
import type {
  SceneEntityAction,
  SceneEntityEntry,
  SceneEntityRegistration,
  SceneEntityState,
  SceneEntry,
  SceneHealth,
  SceneRegistrationRefusal,
  SceneSharedObjectIssue,
  SceneVisibilityMethod,
  SceneWorldClock,
} from '../types';
import { cameraFrameActions } from './camera-frame';
import { storeEntityState, type StoredEntityState } from './entity-state';
import { SceneActionRefusal, finiteParam, vec3Param } from './refusal';
import { expectActions } from './scene-expect';
import { registerSceneDigest } from './scene-digest';
import { sceneToken, withFreshness } from './scene-freshness';
import { attachSceneIdle, type SceneIdleAttachment } from './scene-idle';
import {
  extensionsFor,
  mountScene,
  unmountScene,
  type MountedScene,
  type SceneComponentAction,
  type SceneExtension,
} from './runtimes';

export type Frameloop = 'always' | 'demand' | 'never';

/** The scene as the renderer holds it right now. */
export interface SceneView {
  scene: Object3D;
  camera: Camera;
  /** The canvas size in CSS pixels. */
  size: { width: number; height: number };
  dpr: number;
  /** The renderer (`gl`): read for its identity, and rendered with by the readback. */
  gl: unknown;
  /** R3F's default controls, when the app made some the default. */
  controls: unknown;
  /** The canvas element the scene draws into. */
  canvas: HTMLElement;
}

/** The render loop, as the time control drives it. */
export interface SceneLoop {
  frameloop(): Frameloop;
  setFrameloop(frameloop: Frameloop): void;
  /** Run one frame now: every frame subscriber, then a render. `timestamp` in seconds. */
  advance(timestamp: number): void;
  /** The loop clock's elapsed time, in seconds. */
  elapsed(): number;
  /** Ask for a render in `demand` mode. */
  invalidate(): void;
}

export interface SceneRuntimeOptions {
  sceneId: string;
  registry: UIBridgeRegistry;
  /**
   * The element every entity row is registered against (the canvas by
   * default), and whose redaction verdict covers the scene. Its position is
   * never read: geometry is placed by the canvas's own rect.
   */
  host: HTMLElement;
  view: () => SceneView;
  loop: SceneLoop;
  world: () => SceneWorldClock | undefined;
}

export interface EntityRegistration {
  id: string;
  kind: string;
  label: string;
  object: Object3D;
  actions?: readonly SceneEntityAction[];
  /** `declared` (the default) or `auto`, as the scenes block serves it. */
  registration?: SceneEntityRegistration;
  /** The app's domain state (D12); change it later with `setEntityState`. */
  state?: SceneEntityState;
  /**
   * A shader moves what is drawn (a TSL `positionNode`, a vertex shader, or
   * skinning or instance transforms computed on the GPU), so the CPU geometry
   * is not where the entity is drawn. The entity's own row is then never
   * raycast and reads `unmeasured`, and its CPU geometry is not a surface for
   * any other ray either (`drawnElsewhere`): it occludes no other entity, and
   * `pick` and the click recorder pass through it to the next surface.
   */
  gpuDriven?: boolean;
  /**
   * Called with the entity's id when a later registration of the same id
   * replaces this one, once the replacing entity and its element row are
   * registered. Core emits `element:registered` inside that row's
   * registration, and a listener there that registers the id again replaces
   * the replacement first: that one's callback is then called before this
   * one, which reads the listener's entity. It is called too when the
   * replacement's registration throws after this entity was removed, or when
   * this entity's own removal throws (a throwing core `onEvent` hook, for
   * one), before `registerEntity` rethrows. Never called when the entity is
   * unregistered. Re-registering
   * the same id replaces the entity, so it is also called when the same caller
   * re-registers it: pass it only where a replacement should be heard. What it
   * throws is logged with `console.error` and goes no further: the replacing
   * entity stays registered, and the caller of `registerEntity` never sees the
   * error. A callback that registers the id again replaces the replacement,
   * whose own callback is then called in turn. One `registerEntity` call and
   * every call nested in it replace at most `MAX_HOLDERS_REPLACED` (16)
   * holders of an id between them, so a callback or a registry listener that
   * registers the id again on every replacement stops there: the call that
   * would replace one more calls this for each holder it removed and throws
   * without registering its entity, and the id stays with the holder
   * registered last. A throw inside a callback is logged as any callback's
   * throw. `useGltfEntities` passes one with each auto
   * entity, so its result reports an id a declared entity takes after the
   * walk, as it reports one the walk finds taken.
   */
  onDisplaced?: (id: string) => void;
  /**
   * Who registered the entity: any object, compared by identity. The runtime
   * keeps it to itself: no read returns it, so a registration built from what
   * the runtime serves cannot carry it. Code that registered an entity asks
   * `entityHeldBy(id, owner)` before it removes the id, so it removes only an
   * entity it registered. Another registration under the same id, even with
   * the same object, carries its own `owner` or none. `useGltfEntities`
   * registers each walk's entities under one new owner, and its cleanup
   * removes only what that owner still holds.
   */
  owner?: object;
}

interface EntityRecord extends Omit<EntityRegistration, 'state'> {
  elementId: string;
  /** The app's state as stored (capped); absent when the app passed none. */
  stored?: StoredEntityState;
  /**
   * The reader its element row was registered with. Removing this record passes
   * it as `expectedGeometry`, so that removal never takes a row something else
   * has since put under the same element id (a second runtime with this scene
   * id, say), and a change of its state writes `enabled` onto the row only
   * while the row carries it. A registration of the same entity id in this
   * runtime replaces the record itself, and the cleanups of the package's two
   * registering hooks check what the id holds before they remove it.
   * `useSceneEntity`'s passes
   * `unregisterEntity` the object it registered, and with it
   * `unregisterEntity` removes nothing while the id holds another object;
   * `useGltfEntities`' calls `unregisterEntity(id)` only while
   * `entityHeldBy(id, owner)` answers true for its walk's `owner`.
   */
  geometry: () => GeometryReading;
}

/** The element id of entity `entityId` in scene `sceneId`. */
export function entityElementId(sceneId: string, entityId: string): string {
  return `scene:${sceneId}:${entityId}`;
}

/** The component id of scene `sceneId`. */
export function sceneComponentId(sceneId: string): string {
  return `scene:${sceneId}`;
}

/** The entry's `visibilityMethod` for each measurement's `sampled`. */
const VISIBILITY_METHOD: Record<EntityMeasurement['sampled'], SceneVisibilityMethod> = {
  grid: 'raycast-grid',
  centroids: 'raycast-centroids',
  none: 'none',
};

/** One frame at 60 fps, the step `advance` takes, in seconds. */
export const FRAME_SECONDS = 1 / 60;

/**
 * The most holders of one id that one `registerEntity` call and every call
 * nested in it replace between them. A holder past the first was registered
 * under the id by code its predecessor's replacement ran: a core
 * `element:unregistered` listener, the predecessor's `onDisplaced`, or an
 * `element:registered` listener inside the predecessor's own row
 * registration, which replaces the predecessor before it is heard. Code
 * that does that on every replacement would never let the id go free, and one
 * total over the whole nest bounds the two together, which separate bounds
 * would multiply.
 */
const MAX_HOLDERS_REPLACED = 16;

/**
 * The measurements of one read batch: the context they are measured against
 * (fixed once per batch) and each entity's reading, filled lazily.
 */
interface MeasurementSet {
  frame: CanvasFrame;
  /** The host's content verdict the set was opened under; a change drops the set. */
  redacted: boolean;
  ctx: MeasureContext;
  m: Map<string, EntityMeasurement>;
}

/**
 * The browser viewport in CSS px, or `null` when it cannot be measured: the
 * canvas has no layout (it is not in a rendered document), or there is no
 * window.
 */
function browserViewport(canvas: HTMLElement): { width: number; height: number } | null {
  if (typeof window === 'undefined') return null;
  const layout = canvas.getBoundingClientRect();
  if (!(layout.width > 0 && layout.height > 0)) return null;
  const { innerWidth, innerHeight } = window;
  if (!(innerWidth > 0 && innerHeight > 0)) return null;
  return { width: innerWidth, height: innerHeight };
}

export class SceneRuntime implements MountedScene {
  readonly sceneId: string;
  readonly registry: UIBridgeRegistry;
  readonly host: HTMLElement;
  readonly loop: SceneLoop;
  readonly componentId: string;
  private readonly view: () => SceneView;
  private readonly world: () => SceneWorldClock | undefined;
  private readonly entities = new Map<string, EntityRecord>();
  private readonly byObject = new WeakMap<Object3D, string>();
  /**
   * For each id a `registerEntity` call is replacing, how many such calls are
   * on the stack and how many holders they have replaced between them.
   */
  private readonly replacing = new Map<string, { calls: number; replaced: number }>();
  private readonly extensions = new Map<string, SceneExtension>();
  /** Each auto-registration source's refusals, keyed by the source. */
  private readonly registrationIssues = new Map<object, readonly SceneRegistrationRefusal[]>();
  private mounted = false;
  private measurements: MeasurementSet | null = null;
  /** The last `entry()` of the current synchronous tick (see `batchEntry`). */
  private tickEntry: SceneEntry | null = null;
  /** The host's content verdict `tickEntry` was built under. */
  private tickEntryRedacted = false;
  /** The passive GPU watch health reads, installed at mount (plan D14). */
  private gpuWatch: GpuWatch | null = null;
  /** The last readback that completed since mount, for health. */
  private lastReadback: ReadbackOutcome | null = null;
  /** Counts mounts, so a readback that spans a remount records into neither. */
  private mountGeneration = 0;
  /** The scene's idle signal while mounted (D9). */
  private idle: SceneIdleAttachment | null = null;
  /** Removes the scene's semantic contribution while mounted (D10). */
  private disposeDigest: (() => void) | null = null;
  /** Removes the scene's point resolver while mounted (plan 2026-12-06 Phase 11). */
  private disposePointResolver: (() => void) | null = null;
  /**
   * The entity an SDK pointer verb is dispatching at, and the point, in CSS
   * px from the host's border-box top-left as core's `params.position` is.
   * Its reader's `beforeDispatch` sets it for the event group that follows
   * synchronously, and it is cleared at the next microtask: what the point
   * resolver answers for the verb's own click (see `entityAtPoint`).
   */
  private aim: { entityId: string; hostX: number; hostY: number } | null = null;
  /** The app's `useSceneBusy` holds, kept across a remount; each token is one hold. */
  private readonly busyHolds = new Map<symbol, string>();

  /** Frames this bridge has seen since it mounted. */
  frame = 0;
  /** True while the time control holds the scene frozen. */
  frozen = false;
  private stepping = false;

  constructor(options: SceneRuntimeOptions) {
    this.sceneId = options.sceneId;
    this.registry = options.registry;
    this.host = options.host;
    this.view = options.view;
    this.loop = options.loop;
    this.world = options.world;
    this.componentId = sceneComponentId(options.sceneId);
  }

  // ---------------------------------------------------------------- lifecycle

  /** Join the registry: the scene component, the `scenes` enricher and any extensions. */
  mount(): void {
    if (this.mounted) return;
    mountScene(this);
    // The claim anchor of plan 2026-12-06 Phase 4: the scene's idle signal
    // joins every idle detector over this registry. A refused registration
    // (another signal under this name) leaves the scene unmounted, not half.
    try {
      this.idle = attachSceneIdle(this, this.registry);
    } catch (error) {
      unmountScene(this);
      throw error;
    }
    this.mounted = true;
    // Health's GPU watchers go in at mount, never at the first readback: a
    // snapshot over a lost context or device says so with no readback asked.
    const view = this.view();
    this.gpuWatch = watchGpu(view.gl, view.canvas);
    this.lastReadback = null;
    this.mountGeneration++;
    // Entities registered before the mount (child effects run first) are a
    // registration change the detectors have not yet seen settle.
    if (this.entities.size > 0) this.idle.signal.entitySetChanged();
    this.registry.registerComponent(this.componentId, {
      name: `Scene ${this.sceneId}`,
      description:
        'A 3D scene: its entities are the elements it owns. Pick, move the camera, or read pixels back.',
      actions: this.componentActions(),
      elementIds: [],
      getState: () => ({
        sceneId: this.sceneId,
        frame: this.frame,
        frozen: this.frozen,
        entityCount: this.entities.size,
      }),
      scope: 'route',
    });
    // The scene's digest in the semantic snapshot and its diff (D10).
    this.disposeDigest = registerSceneDigest(this.registry, this.sceneId, () => this.batchEntry());
    // The claim anchor of plan 2026-12-06 Phase 11: a human's click on the
    // canvas is recorded against the entity under the pointer. Registered on
    // the canvas itself, which is the host unless the app passed a wrapper:
    // a wrapper may also hold DOM the scene does not draw, so a click on the
    // canvas is the scene's to attribute, and so is an event dispatched on the
    // wrapper itself (where the entity pointer verbs land). Core measures the
    // recorded `point` from the row's host, the verbs' own origin.
    this.disposePointResolver = this.registry.registerPointResolver(view.canvas, (x, y) =>
      this.entityAtPoint(x, y)
    );
    // Entities may have registered before the scene mounted (child effects
    // run first); publish them now.
    this.publishElementIds();
    this.syncExtensions();
  }

  /** Leave the registry: every entity row, the component, the extensions. */
  unmount(): void {
    if (!this.mounted) return;
    // The signal goes first: tearing the entities down is not a registration
    // change any detector should see as busy-then-idle.
    this.idle?.dispose();
    this.idle = null;
    for (const id of [...this.entities.keys()]) this.unregisterEntity(id);
    for (const ext of this.extensions.values()) ext.detach?.();
    this.extensions.clear();
    this.disposeDigest?.();
    this.disposeDigest = null;
    this.disposePointResolver?.();
    this.disposePointResolver = null;
    this.registry.unregisterComponent(this.componentId);
    unmountScene(this);
    this.gpuWatch?.dispose();
    this.gpuWatch = null;
    this.mounted = false;
  }

  /** Called once per R3F frame by `<SceneBridge>`'s frame subscriber. */
  onFrame(): void {
    // While frozen, only the frames the time control drives itself count: a
    // frozen loop runs no frames, and a test renderer's simulated frames must
    // not count where a real loop would have run none.
    if (this.frozen && !this.stepping) return;
    this.frame++;
    this.idle?.signal.frameRendered();
  }

  // --------------------------------------------------------------------- idle

  /**
   * A bridge action moved the view or the world: ask for a frame, and read
   * busy until it renders (D9). Marked only while the loop renders by
   * itself. A frozen scene renders only the frames the dev time control's
   * step and set-time actions run inside themselves, before they answer, so
   * a mark there would read busy until the scene is resumed.
   *
   * Every bridge dispatch that moves the view or the world calls this:
   * `camera.set` and `camera.frame` through `setCamera`, the time control's
   * resume, every entity action, and a pointer verb on an entity row (core
   * dispatches it on the canvas, and the R3F handler it reaches may move the
   * world). The pointer verb marks through its reader's `beforeDispatch`,
   * which core calls immediately before each dispatched event group (the
   * hover chain, each press and each release), so a frame the hover's settle
   * or a click's hold waited cannot consume the mark before the release;
   * a refusal, and the `clickable` wait that only asks the reader, dispatch
   * nothing and mark nothing. `pick`, `expect` and the `pointerTarget` read
   * action only read, so they do not.
   * (The time control's action ids never appear in this entry: the
   * production-exclusion test counts them in its bundle.)
   */
  markPendingFrame(): void {
    this.loop.invalidate();
    if (this.loop.frameloop() === 'never') return;
    this.idle?.signal.markPendingFrame();
  }

  /**
   * The loop stopped (the time control froze it): a frame asked for and not
   * yet rendered never will be, so the mark is dropped.
   */
  dropPendingFrame(): void {
    this.idle?.signal.dropPendingFrame();
  }

  /** Whether the loop renders by itself now: R3F's `frameloop` is not `never`. */
  loopRuns(): boolean {
    return this.loop.frameloop() !== 'never';
  }

  /**
   * Hold the scene busy for `reason` until the returned release is called
   * (`useSceneBusy`). A hold taken before the scene mounts counts from the
   * mount. The release is idempotent.
   */
  holdBusy(reason: string): () => void {
    const token = Symbol(reason);
    this.busyHolds.set(token, reason);
    this.idle?.signal.holdsChanged();
    return () => {
      if (!this.busyHolds.delete(token)) return;
      this.idle?.signal.holdsChanged();
    };
  }

  /** The reasons the app holds the scene busy now, in the order taken. */
  busyReasons(): string[] {
    return [...this.busyHolds.values()];
  }

  /**
   * Run `n` frames now, awaiting `beforeEach` before each one (the time
   * control advances its clock there, and a clock may answer later). Each
   * frame runs every frame subscriber and renders, exactly as the loop would.
   * `stepping` is held only around the synchronous `advance`, never across an
   * await, so `onFrame` admits only the frames this call runs.
   */
  async runFrames(n: number, beforeEach: () => void | Promise<void>): Promise<void> {
    for (let i = 0; i < n; i++) {
      await beforeEach();
      this.stepping = true;
      this.invalidateMeasurements();
      try {
        this.loop.advance(this.loop.elapsed() + FRAME_SECONDS);
      } finally {
        this.stepping = false;
      }
    }
  }

  // ----------------------------------------------------------------- entities

  /**
   * Register an entity and its element row. Re-registering an id replaces it,
   * and then calls the replaced registration's `onDisplaced`, once the new one
   * and its row are registered, so code in it that reads the runtime or the
   * registry sees the replacement, unless an `element:registered` listener
   * registered the id again inside the replacement's row registration: that
   * replaces the replacement first, whose callback is called before this
   * one's, and the runtime then holds the listener's entity. If registering
   * `entity` throws, or a holder's removal does, the holders already removed
   * are still heard before the error is rethrown. Core emits `element:unregistered` inside
   * the replaced entity's removal, and a listener there can register the id
   * again before it is free. That holder is replaced too, and its
   * `onDisplaced` is called after the first one's. Each call is isolated as
   * core isolates each event listener: what it throws is logged with
   * `console.error` and never rethrown, so a callback's throw neither undoes
   * the replacement nor escapes this call. A callback that registers the id
   * again nests a call to this inside it. This call and every call nested in
   * it replace at most `MAX_HOLDERS_REPLACED` (16) holders of the id between
   * them. The call that finds the id held once they have calls the callbacks
   * of the holders it removed and throws without registering its entity, and
   * the id stays with the holder registered last; inside a callback, that
   * throw is logged. The cleanups
   * of the package's two registering hooks check what the id holds before
   * they remove it. `useSceneEntity`'s
   * passes `unregisterEntity` the object it registered, and with it
   * `unregisterEntity` removes nothing while the id holds another object;
   * `useGltfEntities`' calls `unregisterEntity(id)` only while
   * `entityHeldBy(id, owner)` answers true for its walk's `owner`.
   * `useSceneEntity`'s state effect passes `setEntityState` the same object,
   * which then changes nothing while the id holds another.
   */
  registerEntity(entity: EntityRegistration): string {
    const episode = this.replacing.get(entity.id) ?? { calls: 0, replaced: 0 };
    this.replacing.set(entity.id, episode);
    episode.calls += 1;
    try {
      const displaced = this.removeHolders(entity.id, episode);
      try {
        return this.addEntity(entity);
      } finally {
        // Heard even when the registration throws: the holders are gone.
        this.notifyDisplaced(displaced, entity.id);
      }
    } finally {
      episode.calls -= 1;
      if (episode.calls === 0) this.replacing.delete(entity.id);
    }
  }

  /**
   * Register `entity` and its element row under an id no entity holds, and
   * return the row's element id. `registerEntity` frees the id first.
   */
  private addEntity(entity: EntityRegistration): string {
    const elementId = entityElementId(this.sceneId, entity.id);
    const { state, ...registration } = entity;
    const geometry = (): GeometryReading => this.reading(entity.id);
    const record: EntityRecord = {
      ...registration,
      elementId,
      geometry,
      ...(state ? { stored: storeEntityState(state) } : {}),
    };
    this.entities.set(entity.id, record);
    this.byObject.set(entity.object, entity.id);
    this.invalidateMeasurements();
    this.idle?.signal.entitySetChanged();
    const customActions = Object.fromEntries(
      (entity.actions ?? []).map((a) => [
        a.id,
        {
          id: a.id,
          label: a.label,
          description: a.description,
          effect: a.effect,
          paramSchema: a.paramSchema,
          handler: (params?: unknown, options?: { signal?: AbortSignal }) =>
            this.afterWorldAction(() => a.handler(params, options)),
        },
      ])
    );
    // Published even when core throws (a throwing onEvent hook): the row may be in.
    try {
      this.registry.registerElement(elementId, this.host, {
        type: 'custom',
        label: entity.label,
        // Passed raw, as `label` is: core scrubs it by the host's verdict
        // wherever it leaves the registry (D12).
        entityKind: entity.kind,
        // No `actions`: with a `pointerTarget` reader, core advertises the six
        // pointer verbs on the row.
        customActions,
        category: 'interactive',
        ownedByComponent: this.componentId,
        geometry,
        pointerTarget: (verb) => this.pointerTarget(entity.id, verb),
      });
      if (record.stored) this.applyEnabled(record);
    } finally {
      this.publishElementIds();
    }
    return elementId;
  }

  /**
   * Remove each entity that holds `id` until the id is free, and return them in
   * the order they were removed, for `registerEntity` to notify once its
   * replacement is registered. A listener of a removal can register the id
   * again, so this removes holders until `episode`, the count this call shares
   * with the `registerEntity` calls it is nested in, reaches
   * `MAX_HOLDERS_REPLACED`. If the id is held after that, it calls the
   * `onDisplaced` of the holders it removed and throws, leaving the id with
   * its newest holder. A holder's removal that throws (a throwing core
   * `onEvent` hook, for one) has already taken it out of the runtime, so this
   * then calls the callbacks of every holder removed so far, that one
   * included, and rethrows.
   */
  private removeHolders(id: string, episode: { replaced: number }): EntityRecord[] {
    const removed: EntityRecord[] = [];
    for (let held = this.entities.get(id); held; held = this.entities.get(id)) {
      if (episode.replaced === MAX_HOLDERS_REPLACED) {
        this.notifyDisplaced(removed, id);
        throw new Error(
          `Entity "${id}" in scene "${this.sceneId}" was registered again each time it was replaced, ${MAX_HOLDERS_REPLACED} times in one registerEntity call and the calls nested in it, so registerEntity did not replace it`
        );
      }
      episode.replaced += 1;
      removed.push(held);
      try {
        this.unregisterEntity(id);
      } catch (error) {
        this.notifyDisplaced(removed, id);
        throw error;
      }
    }
    return removed;
  }

  /**
   * Call the `onDisplaced` of each of `records`, holders of `id` in the order
   * they were replaced. What one throws is logged, as core logs a throwing
   * event listener, and the rest are still called.
   */
  private notifyDisplaced(records: readonly EntityRecord[], id: string): void {
    for (const record of records) {
      if (!record.onDisplaced) continue;
      try {
        record.onDisplaced(id);
      } catch (error) {
        console.error(
          `[ui-bridge-scene] Error in onDisplaced of entity "${id}" in scene "${this.sceneId}":`,
          error
        );
      }
    }
  }

  /**
   * Replace entity `id`'s domain state (D12) without re-registering its row:
   * `enabled` goes to the row through core's state overlay, while that row is
   * the one the entity registered (see `applyEnabled`), and `values` are
   * served by the next snapshot's scenes block. `undefined` clears it, and the
   * row reads enabled again. Given `object`, the object the caller registered
   * under `id`, it changes nothing while `id` holds another object: the state
   * of a registration that has since been replaced is not the replacing
   * entity's. Returns `false` when it changed nothing, because no such entity
   * is registered or `id` holds another object.
   */
  setEntityState(id: string, state: SceneEntityState | undefined, object?: Object3D): boolean {
    const record = this.entities.get(id);
    if (!record) return false;
    if (object !== undefined && record.object !== object) return false;
    if (state) record.stored = storeEntityState(state);
    else delete record.stored;
    this.applyEnabled(record);
    // A scenes entry built earlier in this tick no longer says what the app does.
    this.tickEntry = null;
    return true;
  }

  /**
   * Push `record`'s `enabled` onto its element row (core's `refreshElement`
   * overlay), while the row under its element id is the one it registered,
   * read by its `geometry` reader as `unregisterEntity`'s `expectedGeometry`
   * is. Another registration that has since taken the element id (a second
   * runtime with this scene id, say) keeps its row's state: `refreshElement`
   * would merge into whatever row holds the id.
   */
  private applyEnabled(record: EntityRecord): void {
    if (this.registry.getElement(record.elementId)?.geometry !== record.geometry) return;
    const enabled = record.stored?.enabled ?? true;
    this.registry.refreshElement(record.elementId, { enabled, disabled: !enabled });
  }

  /**
   * Remove an entity and its element row. Given `object`, the object the caller
   * registered under `id`, it removes nothing while `id` holds another object:
   * a registration that has since replaced the caller's is not the caller's to
   * remove. Without `object` it removes whatever `id` holds. When other
   * entities are registered with the same object, `entityOf` answers the last
   * registered of them from then on.
   */
  unregisterEntity(id: string, object?: Object3D): void {
    const record = this.entities.get(id);
    if (!record) return;
    if (object !== undefined && record.object !== object) return;
    this.entities.delete(id);
    if (this.byObject.get(record.object) === id) {
      // `entities` iterates in registration order (a re-registration moves to
      // the end), so the last holder found is the last registered.
      let holder: string | undefined;
      for (const [other, held] of this.entities) {
        if (held.object === record.object) holder = other;
      }
      if (holder === undefined) this.byObject.delete(record.object);
      else this.byObject.set(record.object, holder);
    }
    // Health's `drawn` speaks about a registered entity only: a re-registered
    // one (a glTF re-walk keeps its stable id) has not been read back yet.
    if (this.lastReadback?.entityId === id) this.lastReadback = null;
    this.invalidateMeasurements();
    this.idle?.signal.entitySetChanged();
    // Published even when core throws (a throwing onEvent hook): the row is out.
    try {
      this.registry.unregisterElement(record.elementId, undefined, undefined, {
        skipRemountCache: true,
        expectedGeometry: record.geometry,
      });
    } finally {
      this.publishElementIds();
    }
  }

  /**
   * Run an entity action's handler, then mark a pending frame once it has
   * settled (resolved, rejected or thrown): the action may have moved the
   * world, and the frame that shows it has not rendered yet.
   */
  private afterWorldAction(run: () => unknown): unknown {
    let result: unknown;
    try {
      result = run();
    } catch (error) {
      this.markPendingFrame();
      throw error;
    }
    // Any thenable, not only a native Promise: a handler's value from another
    // realm or library is marked when it settles, not before.
    if (result !== null && typeof (result as PromiseLike<unknown>)?.then === 'function') {
      return Promise.resolve(result as PromiseLike<unknown>).finally(() => this.markPendingFrame());
    }
    this.markPendingFrame();
    return result;
  }

  /** True when an entity with id `id` is registered. */
  hasEntity(id: string): boolean {
    return this.entities.has(id);
  }

  /** The object entity `id` is registered with, and how it was registered; `null` when none. */
  entityInfo(id: string): { object: Object3D; registration: SceneEntityRegistration } | null {
    const record = this.entities.get(id);
    if (!record) return null;
    return { object: record.object, registration: record.registration ?? 'declared' };
  }

  /**
   * True when entity `id` is registered with `owner` as its
   * `EntityRegistration.owner`, compared by identity; false when no entity has
   * the id, or it has another owner or none, whatever `owner` is. An owner
   * that is not an object or a function, such as `null` or one a JavaScript
   * caller leaves out, counts as none. Code that registered an entity passes
   * the owner it registered with, before it removes the id.
   */
  entityHeldBy(id: string, owner: object): boolean {
    const held: unknown = this.entities.get(id)?.owner;
    const isOwner = (typeof held === 'object' && held !== null) || typeof held === 'function';
    return isOwner && held === owner;
  }

  /**
   * Record the nodes auto-registration source `source` reports it does not
   * hold, replacing what it reported before: those it refused, and those a
   * later registration replaced (an id other code unregisters is not
   * reported). An empty list clears it. The scenes block serves every
   * source's issues as `registrationIssues`, before its `shared_object` ones.
   */
  setRegistrationIssues(source: object, issues: readonly SceneRegistrationRefusal[]): void {
    if (issues.length === 0) this.registrationIssues.delete(source);
    else this.registrationIssues.set(source, [...issues]);
  }

  /**
   * One `shared_object` issue for each object two or more entities, declared
   * or auto, are registered with, naming them in `ids`, sorted; the issues
   * are ordered by their first id. A pick on such an object answers only one
   * of them (`byObject` keeps the last registration). R3F leaves an object in
   * two entities' refs when it rebuilds an unkeyed element that took the other
   * entity's ref (see `useSceneEntity`), and a declared entity on a node the
   * glTF walk registered under another id shares the node with the auto
   * entity. Read from what is registered when the snapshot is taken, so the
   * issue goes as soon as the object is no longer shared. (A check at
   * registration would also fire on a hand-over: an entity that gives up an
   * object another takes in the same commit is heard a microtask later.)
   */
  private sharedObjectIssues(): SceneSharedObjectIssue[] {
    const holders = new Map<Object3D, string[]>();
    for (const [id, record] of this.entities) {
      const ids = holders.get(record.object);
      if (ids) ids.push(id);
      else holders.set(record.object, [id]);
    }
    return [...holders.values()]
      .filter((ids) => ids.length > 1)
      .map((ids) => ids.sort())
      .sort((a, b) => (a[0] < b[0] ? -1 : 1))
      .map((ids) => ({ code: 'shared_object' as const, ids }));
  }

  private publishElementIds(): void {
    if (!this.mounted) return;
    this.registry.updateComponent(this.componentId, {
      elementIds: [...this.entities.values()].map((e) => e.elementId),
    });
  }

  /**
   * The element id of the entity drawn at a viewport CSS-pixel point, or
   * `null` for the ground, the sky, or a point outside the canvas. The scene's
   * point resolver: what the interaction recorder attributes a click to. The
   * rule is `pick`'s (the nearest surface under the point, where the CPU
   * geometry of an entity declared `gpuDriven` is no surface, so the ray passes
   * through it: `drawnElsewhere`), except that a surface marked
   * `userData.occludes = false` is passed through, as a pointer verb's click
   * is (`pickAt`'s `throughMarked`). A click an SDK pointer verb dispatches at
   * an entity records that entity wherever the verb's click reaches it, marked
   * or not: its reader's `beforeDispatch` remembers the aim for the event group
   * it precedes, and a click within a pixel of that point is answered with it
   * (`pickAt`'s `aimed`): a browser may floor a dispatched `MouseEvent`'s
   * `clientX` and `clientY` (Chromium does), so the click can arrive up to a
   * pixel up and left of the aim. The window is a pixel either side, so a
   * click a browser rounds, or one that float arithmetic between the reader
   * and core puts a hair past the aim, matches too.
   */
  private entityAtPoint(x: number, y: number): string | null {
    const view = this.view();
    updateWorld(view.scene, view.camera);
    const aim = this.aim;
    const host = aim ? this.host.getBoundingClientRect() : null;
    const root =
      aim &&
      host &&
      Math.abs(aim.hostX - (x - host.left)) < 1 &&
      Math.abs(aim.hostY - (y - host.top)) < 1
        ? this.entities.get(aim.entityId)?.object
        : undefined;
    let picked: PickResult;
    try {
      picked = pickAt(
        view.scene,
        view.camera,
        this.canvasFrame(view),
        x,
        y,
        (o) => this.entityOf(o),
        {
          throughMarked: true,
          drawnElsewhere: (o: Object3D) => this.drawnElsewhere(o),
          aimed:
            aim && root
              ? { entityId: aim.entityId, owns: (o: Object3D) => isWithin(o, root) }
              : undefined,
        }
      );
    } catch (error) {
      if (error instanceof SceneActionRefusal && error.code === 'point_outside_canvas') {
        return null;
      }
      throw error;
    }
    return picked.entityId === null ? null : entityElementId(this.sceneId, picked.entityId);
  }

  /** The registered entity `object` belongs to (itself or an ancestor), or `null`. */
  entityOf(object: Object3D): string | null {
    for (let o: Object3D | null = object; o; o = o.parent) {
      const id = this.byObject.get(o);
      if (id !== undefined && this.entities.get(id)?.object === o) return id;
    }
    return null;
  }

  /**
   * Whether `object` is not drawn where the CPU has it: the registered entity
   * it belongs to (`entityOf`, the nearest) is declared `gpuDriven`. Its hits
   * are dropped from every ray (`castThrough`): it occludes no other entity,
   * and `pick` and the point resolver pass through it. An undeclared entity
   * inside a declared group is its own owner and still counts.
   */
  drawnElsewhere(object: Object3D): boolean {
    const id = this.entityOf(object);
    return id !== null && this.entities.get(id)?.gpuDriven === true;
  }

  /**
   * How a blocking object is named: its registered id, then its `name`, then
   * its `type`. Inside a redacting host (`redacted`, the host's content
   * verdict) an object that belongs to no registered entity reads
   * `REDACTED_VALUE`: its `name` comes from the asset, as a label does, and
   * its `type` would still tell the hidden objects apart. A registered
   * entity's id is served inside the boundary, so a registered blocker keeps it.
   * `redacted` defaults to the host's verdict read now, so a caller that does
   * not pass one is never served an asset name inside the boundary; the
   * measurement set passes the verdict it was opened under.
   */
  nameOf(object: Object3D, redacted: boolean = verdictOf(this.host).content): string {
    const id = this.entityOf(object);
    if (id !== null) return id;
    if (redacted) return REDACTED_VALUE;
    if (object.name) return object.name;
    return object.type || 'Object3D';
  }

  // -------------------------------------------------------------- measurement

  /**
   * The canvas's CSS frame: R3F's size, at the CANVAS's own place in the
   * viewport. Never the host's: a host wrapping the canvas may sit elsewhere.
   */
  canvasFrame(view: SceneView = this.view()): CanvasFrame {
    const rect = view.canvas.getBoundingClientRect();
    return { width: view.size.width, height: view.size.height, left: rect.left, top: rect.top };
  }

  private domProbe(view: SceneView): DomProbe | null {
    if (typeof document === 'undefined' || typeof document.elementFromPoint !== 'function') {
      return null;
    }
    const layout = view.canvas.getBoundingClientRect();
    if (!(layout.width > 0 && layout.height > 0)) return null;
    const own = [view.canvas, this.host];
    return (x, y) => {
      // A measurement read at snapshot time, never during a React render:
      // this class is framework-free, and the rule cannot tell.
      // eslint-disable-next-line @eslint-react/purity
      const hit = document.elementFromPoint(x, y);
      if (!hit) return null;
      if (own.some((el) => el === hit || el.contains(hit) || hit.contains(el))) {
        return { covered: false };
      }
      return { covered: true, by: describeOccluder(hit) };
    };
  }

  /** Drop the cached measurements: the next read measures again. */
  invalidateMeasurements(): void {
    this.measurements = null;
    this.tickEntry = null;
  }

  /**
   * The current read batch's measurement set, opened on first use. Within one
   * batch every read of an entity shares one reading: the element rows of a
   * synchronous snapshot and its `scenes` entry agree, unless the host's
   * redaction verdict changes between them (a set is never reused under a
   * verdict other than the one it was opened under, so rows read in the clear
   * keep their names while the entry is measured again, redacted). The set is
   * also dropped at the next microtask, so no read
   * in a later task or microtask is served a stale verdict — a DOM panel
   * opened over the canvas, or an unregistered occluder moved, is seen
   * without waiting for a frame, which an idle `demand` loop or a frozen
   * scene never runs. A camera move, a driven frame and an entity change drop
   * it at once. Reads within the same synchronous tick share it while the
   * verdict holds.
   */
  private measurementSet(): MeasurementSet {
    // The host's verdict, read on every use: a set opened under the other
    // verdict is dropped, so a host that turns redacting mid-tick is never
    // served a set whose blockers were named, or whose entry would be scrubbed,
    // under the verdict it no longer has.
    const redacted = verdictOf(this.host).content;
    if (this.measurements?.redacted === redacted) return this.measurements;
    const view = this.view();
    updateWorld(view.scene, view.camera);
    const frame = this.canvasFrame(view);
    // Every blocker this set names (rows, element rows, pointer refusals,
    // `expect`) is named under that verdict.
    const ctx: MeasureContext = {
      scene: view.scene,
      camera: view.camera,
      frame,
      nameOf: (o: Object3D) => this.nameOf(o, redacted),
      drawnElsewhere: (o: Object3D) => this.drawnElsewhere(o),
      domProbe: this.domProbe(view),
      viewport: browserViewport(view.canvas),
    };
    const set: MeasurementSet = { frame, redacted, ctx, m: new Map() };
    this.measurements = set;
    queueMicrotask(() => {
      if (this.measurements === set) this.measurements = null;
    });
    return set;
  }

  /** `record`'s reading in `set`, measuring it only when the set lacks it. */
  private measureIn(set: MeasurementSet, id: string, record: EntityRecord): EntityMeasurement {
    let measurement = set.m.get(id);
    if (!measurement) {
      measurement = measureEntity(set.ctx, record.object, { gpuDriven: record.gpuDriven });
      set.m.set(id, measurement);
    }
    return measurement;
  }

  /**
   * Every entity's reading in the current batch: those already read are
   * reused, only the missing ones are measured. A batched (async) snapshot
   * yields between batches, so each entity row is measured once in its own
   * batch, and the `scenes` entry measures only the entities its own batch
   * has not read.
   */
  private measureAll(): {
    view: SceneView;
    frame: CanvasFrame;
    redacted: boolean;
    m: Map<string, EntityMeasurement>;
  } {
    const set = this.measurementSet();
    for (const [id, record] of this.entities) this.measureIn(set, id, record);
    return { view: this.view(), frame: set.frame, redacted: set.redacted, m: set.m };
  }

  /** Entity `id`'s reading; measures that entity alone (see `measurementSet`). */
  measure(id: string): EntityMeasurement | null {
    const record = this.entities.get(id);
    if (!record) return null;
    return this.measureIn(this.measurementSet(), id, record);
  }

  /** The geometry reading of entity `id`'s element row. */
  reading(id: string): GeometryReading {
    const m = this.measure(id);
    if (!m)
      return { rect: null, visible: false, inViewport: false, visibilityReason: 'unmeasured' };
    return toReading(m);
  }

  /**
   * Where a pointer verb on entity `id` lands now (D5), with the frame it was
   * chosen at, or why it cannot land; `null` when no such entity is
   * registered. `verb` (any verb, when absent) names which R3F handlers count
   * in front of it (`pointerTargetFor`). Reads only: marks nothing.
   */
  locatePointer(
    id: string,
    verb?: GeometryPointerVerb
  ): { ok: true; target: ScenePointerTarget } | { ok: false; refusal: PointerRefusal } | null {
    const record = this.entities.get(id);
    if (!record) return null;
    const set = this.measurementSet();
    const found = pointerTargetFor(
      set.ctx,
      record.object,
      this.measureIn(set, id, record),
      id,
      verb
    );
    if (!found.ok) return found;
    return { ok: true, target: { ...found.target, frame: this.frame } };
  }

  /**
   * The `pointerTarget` reader of entity `id`'s element row: the point core
   * dispatches `verb` at, in CSS px from the HOST's border-box top-left (the
   * origin of core's `params.position`; the host may wrap the canvas), with
   * the {@link ScenePointerTarget} as its `detail`. It reads only: core also
   * calls it for the `clickable` wait, which dispatches nothing. The pending
   * frame is marked by the answer's `beforeDispatch`, which core calls
   * immediately before each dispatched event group (a hover's enter chain,
   * each press and each release of a click), after any frame the hover's
   * settle or a click's hold waited, so the mark always precedes the frame
   * that follows the dispatch; it also remembers the aim for that group, so
   * the verb's own click is recorded as this entity. A refusal dispatches
   * nothing and marks nothing.
   */
  pointerTarget(id: string, verb: GeometryPointerVerb): GeometryPointerTarget {
    const found = this.locatePointer(id, verb);
    if (found === null) {
      return {
        ok: false,
        code: 'entity_not_found',
        message: `no entity "${id}" in this scene`,
        fields: { entityId: id },
      };
    }
    if (!found.ok) return { ok: false, ...found.refusal };
    const host = this.host.getBoundingClientRect();
    const hostX = found.target.client.x - host.left;
    const hostY = found.target.client.y - host.top;
    return {
      ok: true,
      x: hostX,
      y: hostY,
      detail: { ...found.target, verb },
      // Core may call it after the scene is gone (a re-applied hover hold):
      // an unmounted scene has no signal to mark.
      // It also remembers the aim for the group it precedes, which core
      // dispatches synchronously after it, so the recorder attributes the
      // verb's own click to this entity (`entityAtPoint`).
      beforeDispatch: () => {
        const aim = { entityId: id, hostX, hostY };
        this.aim = aim;
        queueMicrotask(() => {
          if (this.aim === aim) this.aim = null;
        });
        if (this.idle) this.markPendingFrame();
      },
    };
  }

  /**
   * The scene's health: the GPU as the watchers last saw it (installed at
   * mount, retried on each read until they bind), and
   * the last completed readback against the snapshot's visibility claim.
   * Reads nothing from the GPU and renders nothing.
   */
  health(): SceneHealth {
    // A renderer unwatchable at mount (a `WebGPURenderer` whose `init()` had
    // not yet produced a device, or one that later fell back to its WebGL2
    // backend) is watched as soon as it can be: retry here, passively, until
    // the watch binds, so a later loss is still reported.
    if (this.mounted && this.gpuWatch?.read().gpuReason === 'unwatched-renderer') {
      const view = this.view();
      const retry = watchGpu(view.gl, view.canvas);
      if (retry.read().gpuReason !== 'unwatched-renderer') {
        this.gpuWatch.dispose();
        this.gpuWatch = retry;
      } else {
        retry.dispose();
      }
    }
    const gpu = this.gpuWatch?.read() ?? {
      gpu: 'unknown' as const,
      gpuReason: 'unwatched-renderer' as const,
    };
    return { ...gpu, drawn: drawnHealth(this.lastReadback) };
  }

  /** The scene's snapshot entry. */
  entry(): SceneEntry {
    const { view, m, redacted } = this.measureAll();
    const identity = rendererIdentity(view.gl);
    // The entry is scrubbed by the host's verdict exactly as each element row
    // is: inside a `data-bridge-redact` boundary no label or kind leaves. It is
    // the measurement set's verdict, the one its blockers were named under, so
    // a row's `kind` and its `occludedBy` never answer to two readings.
    const entities: SceneEntityEntry[] = [];
    for (const [id, record] of this.entities) {
      const measurement = m.get(id) as EntityMeasurement;
      const row: SceneEntityEntry = {
        id,
        elementId: record.elementId,
        kind: redacted ? REDACTED_VALUE : record.kind,
        label: redacted ? REDACTED_VALUE : record.label,
        transform: worldTransform(record.object),
        projectedBounds: measurement.projectedBounds,
        visibility: measurement.visibility,
        domOcclusion: measurement.domOcclusion,
        visibilityMethod: VISIBILITY_METHOD[measurement.sampled],
        registration: record.registration ?? 'declared',
      };
      if (record.gpuDriven) row.gpuDriven = true;
      if (record.stored) {
        // `values` are the app's content, under the same verdict as `kind`
        // and `label`; `enabled` is the row's own state, never content.
        row.state = {
          enabled: record.stored.enabled,
          values: redacted ? REDACTED_VALUE : record.stored.values,
          ...(record.stored.truncated ? { truncated: true as const } : {}),
        };
      }
      if (measurement.occludedBy !== undefined) row.occludedBy = measurement.occludedBy;
      if (measurement.occludedPct !== undefined) row.occludedPct = measurement.occludedPct;
      entities.push(row);
    }
    const world = this.world();
    const clock = worldClockReading(world);
    const camera = cameraProvenance(view.camera);
    const provenance: SceneEntry['provenance'] = {
      renderer: identity.renderer,
      backend: identity.backend,
      frame: this.frame,
      camera,
      ...clock,
      token: sceneToken({
        sceneId: this.sceneId,
        frame: this.frame,
        worldTick: clock.worldTick,
        camera,
      }),
      ...kernelHashReading(world),
      frozen: this.frozen,
      sceneTime: this.loop.elapsed(),
      capturedAt: Date.now(),
    };
    if (identity.rendererReason !== undefined) provenance.rendererReason = identity.rendererReason;
    // The enricher runs last in a snapshot: the batch this set served is over.
    this.invalidateMeasurements();
    const result: SceneEntry = {
      sceneId: this.sceneId,
      provenance,
      viewport: { width: view.size.width, height: view.size.height, dpr: view.dpr },
      capabilities: {
        readback: readbackAvailable(view.gl, identity),
        timeControl: this.extensions.has('time'),
      },
      health: this.health(),
      entities,
      registrationIssues: [
        // A refusal's `id` and `path` come from the asset's names, as a label
        // does, so a redacting host serves only the code and count.
        ...[...this.registrationIssues.values()]
          .flat()
          .map((issue) =>
            redacted
              ? { code: issue.code, ...(issue.count !== undefined ? { count: issue.count } : {}) }
              : issue
          ),
        // A `shared_object` issue's `ids` are entity ids, which every row
        // serves inside a redaction boundary too.
        ...this.sharedObjectIssues(),
      ],
    };
    this.tickEntry = result;
    this.tickEntryRedacted = redacted;
    queueMicrotask(() => {
      if (this.tickEntry === result) this.tickEntry = null;
    });
    return result;
  }

  /**
   * The entry the `scenes` enricher built earlier in this synchronous tick,
   * else a fresh one. A semantic snapshot runs the registry's enrichers and
   * then its contributors in one synchronous call, so the digest reuses the
   * enricher's reading instead of measuring every entity a second time. The
   * entry is dropped at the next microtask, like the measurement set, and is
   * not reused under a verdict other than the one it was built under.
   */
  batchEntry(): SceneEntry {
    if (this.tickEntry && this.tickEntryRedacted === verdictOf(this.host).content) {
      return this.tickEntry;
    }
    return this.entry();
  }

  // ---------------------------------------------------------------- freshness

  /**
   * The scene's freshness token now: what `provenance.token` would read
   * (D10). The camera's world matrix is brought up to date first, as a
   * snapshot does before it reads the camera.
   */
  token(): string {
    const camera = this.view().camera;
    camera.updateWorldMatrix(true, false);
    return sceneToken({
      sceneId: this.sceneId,
      frame: this.frame,
      worldTick: worldClockReading(this.world()).worldTick,
      camera: cameraProvenance(camera),
    });
  }

  // ---------------------------------------------------------------- component

  /**
   * Every action the scene component publishes, built-in and extension, each
   * wrapped once with the freshness check (`ifToken`, D10). The one place the
   * action list is built: `mount` and `syncExtensions` both publish this.
   */
  private componentActions(): SceneComponentAction[] {
    return [...this.baseActions(), ...[...this.extensions.values()].flatMap((e) => e.actions)].map(
      (action) => withFreshness(action, () => this.token())
    );
  }

  /** Re-read the registered extensions for this scene id and republish the actions. */
  syncExtensions(): void {
    if (!this.mounted) return;
    const wanted = new Map(extensionsFor<SceneRuntime>(this.sceneId));
    for (const [name, ext] of this.extensions) {
      if (!wanted.has(name)) {
        ext.detach?.();
        this.extensions.delete(name);
      }
    }
    for (const [name, factory] of wanted) {
      if (!this.extensions.has(name)) this.extensions.set(name, factory(this));
    }
    this.registry.updateComponent(this.componentId, { actions: this.componentActions() });
  }

  private baseActions(): SceneComponentAction[] {
    return [
      {
        id: 'pick',
        label: 'Pick',
        description:
          'The entity drawn at a viewport CSS-pixel point: { entityId | null, distance?, point? }.',
        effect: 'read',
        paramSchema: {
          type: 'object',
          properties: { x: { type: 'number' }, y: { type: 'number' } },
          required: ['x', 'y'],
        },
        handler: (params) => {
          const x = finiteParam(params, 'x');
          const y = finiteParam(params, 'y');
          const view = this.view();
          updateWorld(view.scene, view.camera);
          return pickAt(
            view.scene,
            view.camera,
            this.canvasFrame(view),
            x,
            y,
            (o) => this.entityOf(o),
            { drawnElsewhere: (o: Object3D) => this.drawnElsewhere(o) }
          );
        },
      },
      {
        id: 'camera.set',
        label: 'Set camera',
        description:
          'Move the camera to `position`, looking at `target`, with an optional perspective `fov`. Moves the viewport only.',
        // It moves the viewport, as `scroll` does: a read (core action-effect.ts).
        effect: 'read',
        paramSchema: {
          type: 'object',
          properties: {
            position: { type: 'array', items: { type: 'number' } },
            target: { type: 'array', items: { type: 'number' } },
            fov: { type: 'number' },
          },
          required: ['position', 'target'],
        },
        handler: (params) => this.setCamera(params),
      },
      {
        id: 'readback',
        label: 'Read back pixels',
        description:
          "Hash the entity's screen region against an ablation render: { sha256, backgroundSha256, differs, verdict, region, renderer, frame, stability }. `differs` is null (verdict `unknown`) when the same state did not render the same twice.",
        effect: 'read',
        paramSchema: {
          type: 'object',
          properties: { entityId: { type: 'string' } },
          required: ['entityId'],
        },
        handler: (params, options) => {
          const entityId = (params as { entityId?: unknown } | undefined)?.entityId;
          if (typeof entityId !== 'string') {
            throw new SceneActionRefusal('invalid_params', '"entityId" must be a string', {
              param: 'entityId',
            });
          }
          // The one entity asked about is measured, never the whole scene, and
          // the region is scaled by the drawing buffer itself (`region.ts`),
          // never by the view's dpr.
          const view = this.view();
          const generation = this.mountGeneration;
          const asked = this.entities.get(entityId);
          return readback({
            entityId,
            entity: this.measure(entityId) ?? undefined,
            object: asked?.object,
            host: this.host,
            provenance: { ...rendererIdentity(view.gl), frame: this.frame },
            scene: view.scene,
            camera: view.camera,
            gl: view.gl,
            canvas: this.canvasFrame(view),
            // The caller's `timeoutMs` (or its own signal) ends the readback's
            // wait for a WebGPU loss report, and so the render target it holds,
            // when the caller stops waiting.
            signal: options?.signal,
            record: (outcome) => {
              // Only while the entity read is still the one registered: an
              // unregister (or a re-register under the same id, as a glTF
              // re-walk does) during the readback leaves `drawn` as it is.
              if (
                this.mounted &&
                this.mountGeneration === generation &&
                this.entities.get(entityId) === asked
              ) {
                this.lastReadback = outcome;
              }
            },
          });
        },
      },
      ...expectActions({
        entity: (id) => this.entities.get(id),
        measure: (id) => this.measure(id),
        reading: (id) => this.reading(id),
        frame: () => this.frame,
        token: () => this.token(),
        redacted: () => verdictOf(this.host).content,
      }),
      ...cameraFrameActions({
        entity: (id) => this.entities.get(id),
        drawnElsewhere: (o) => this.drawnElsewhere(o),
        camera: () => this.view().camera,
        setCamera: (params) => this.setCamera(params),
        measure: (id) => this.measure(id),
        canvasFrame: () => this.canvasFrame(),
      }),
      ...pointerTargetActions({ locate: (id, verb) => this.locatePointer(id, verb) }),
    ];
  }

  private setCamera(params: unknown): { camera: SceneEntry['provenance']['camera'] } {
    const position = vec3Param(params, 'position');
    const target = vec3Param(params, 'target');
    const hasFov = (params as { fov?: unknown } | undefined)?.fov !== undefined;
    const fov = hasFov ? finiteParam(params, 'fov') : undefined;
    const view = this.view();
    const camera = view.camera as Camera & {
      isPerspectiveCamera?: boolean;
      fov?: number;
      updateProjectionMatrix?: () => void;
    };
    if (fov !== undefined) {
      if (!camera.isPerspectiveCamera) {
        throw new SceneActionRefusal(
          'fov_requires_perspective_camera',
          `the scene's camera is a ${camera.type}, which has no fov`,
          { cameraType: camera.type }
        );
      }
      if (!(fov > 0 && fov < 180)) {
        throw new SceneActionRefusal('invalid_params', '"fov" must be between 0 and 180', {
          param: 'fov',
        });
      }
      camera.fov = fov;
    }
    camera.position.set(...position);
    camera.lookAt(...target);
    camera.updateProjectionMatrix?.();
    camera.updateMatrixWorld();
    this.invalidateMeasurements();
    const controls = view.controls as {
      target?: { set?: (x: number, y: number, z: number) => void };
      update?: () => void;
    } | null;
    if (controls && typeof controls.target?.set === 'function') {
      controls.target.set(...target);
      controls.update?.();
    }
    this.markPendingFrame();
    return { camera: cameraProvenance(camera) };
  }
}

/**
 * The element row's reading for a measurement. `inViewport` is the
 * measurement's own: true only when the browser viewport was measured and the
 * projected rect intersects it, so an unknown never reads as in view (this
 * departs from the plan's mapping table, which wrote `true` for every
 * on-canvas state).
 */
export function toReading(m: EntityMeasurement): GeometryReading {
  const rect = m.projectedBounds;
  const inViewport = m.inViewport;
  switch (m.visibility) {
    case 'visible': {
      const reading: GeometryReading = { rect, visible: true, inViewport };
      if (m.occludedBy !== undefined) reading.occludedBy = m.occludedBy;
      if (m.occludedPct !== undefined) reading.occludedPct = m.occludedPct;
      return reading;
    }
    case 'occluded':
      return {
        rect,
        visible: false,
        inViewport,
        visibilityReason: 'occluded',
        occludedBy: m.occludedBy,
        occludedPct: 100,
      };
    case 'offscreen':
      // `rect` is null for a frustum miss, and the measured rect for an
      // entity whose canvas lies outside the browser viewport.
      return { rect, visible: false, inViewport: false, visibilityReason: 'off-screen' };
    case 'unmeasured':
      return { rect, visible: false, inViewport, visibilityReason: 'unmeasured' };
    case 'sub-pixel':
      return { rect, visible: false, inViewport, visibilityReason: 'no-layout' };
    case 'hidden':
      return { rect: null, visible: false, inViewport: false, visibilityReason: 'hidden' };
  }
}
