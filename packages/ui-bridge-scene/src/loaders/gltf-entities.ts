/**
 * `useGltfEntities`: register the nodes of a loaded glTF that opt in through
 * `extras.bridge` as scene entities.
 *
 * GLTFLoader copies a node's glTF `extras` into its `userData`, and keeps the
 * node's original glTF name in `userData.name`. A node whose
 * `userData.bridge` is an object becomes an entity, with `registration:
 * 'auto'`; every other node is left alone. Which nodes carry extras, and the
 * ids authors write, are the asset convention's to decide, not this hook's.
 *
 * An asset is untrusted input: an authored id must match the id grammar and
 * is refused (never replaced) when it does not, labels are sanitised, and
 * only `effect: 'read'` actions may be attached. Ids never use three.js's
 * `id` or `uuid`, or a child index, so they are the same across reloads.
 */
import { useLayoutEffect, useState, useSyncExternalStore } from 'react';
import type { Object3D } from 'three';
import { useSceneRuntime } from '../react/SceneBridge';
import type { SceneRuntime } from '../registry/scene-runtime';
import type { SceneEntityAction, SceneRegistrationRefusal } from '../types';

/** The grammar of an auto-registered entity id, and of `assetId`. No `:` or `/`. */
export const GLTF_ENTITY_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,127}$/;

/** The default cap on the entities one hook call registers. */
export const DEFAULT_GLTF_ENTITY_CAP = 256;

/** The longest label served, in characters. */
const MAX_LABEL_LENGTH = 200;

/** The longest `path` or refused `id` an issue carries, in characters. */
const MAX_ISSUE_TEXT_LENGTH = 256;

/** A node that opted in, as an `actions` function receives it. */
export interface GltfEntityNode {
  /** The entity id the node registers under. */
  id: string;
  object: Object3D;
  /** The node's `userData.bridge` (an empty object for a `select`ed node without one). */
  bridge: Readonly<Record<string, unknown>>;
}

export interface GltfEntitiesOptions {
  /**
   * The app's own name for the asset, prefixing every generated id
   * (`<assetId>.<path>`). Must match the entity id grammar
   * `^[a-z0-9][a-z0-9._-]{0,127}$`; a bad one throws.
   */
  assetId: string;
  /** The most entities this call registers. Default 256; the rest are refused. */
  cap?: number;
  /**
   * Read actions attached to every auto entity: a list, or a function of the
   * node. Any action whose effect is not `read` throws.
   */
  actions?: readonly SceneEntityAction[] | ((node: GltfEntityNode) => readonly SceneEntityAction[]);
  /**
   * Which nodes are candidates. Default: those whose `userData` has a
   * `bridge` key. A selected node's `userData.bridge` must be an object, or
   * absent (then read as `{}`).
   */
  select?: (object: Object3D) => boolean;
}

export interface GltfEntitiesResult {
  /**
   * The entity ids this call registered, in walk order, less those a later
   * registration of the same id has replaced. An id that other code
   * unregisters stays listed, also once the freed id is registered again:
   * neither is a replacement, so neither is reported.
   */
  entityIds: readonly string[];
  /**
   * What it refused. The scene entry's `registrationIssues` carries the same
   * issues, grouped by source with any other source's. An id another
   * registration takes after the walk joins them as `duplicate_entity_id`,
   * appended here after the walk's own issues, and in `registrationIssues`
   * after this hook's other issues, so not necessarily last there.
   */
  issues: readonly SceneRegistrationRefusal[];
}

const EMPTY_RESULT: GltfEntitiesResult = { entityIds: [], issues: [] };

/**
 * The hook's last walk, held outside React: the walk runs in a layout effect
 * and publishes here, and the hook reads it with `useSyncExternalStore`.
 */
class ResultStore {
  private value: GltfEntitiesResult = EMPTY_RESULT;
  private readonly listeners = new Set<() => void>();
  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  readonly get = (): GltfEntitiesResult => this.value;
  set(value: GltfEntitiesResult): void {
    this.value = value;
    for (const listener of this.listeners) listener();
  }
}

/**
 * Strip control characters (Cc), bidi controls (U+202A-U+202E,
 * U+2066-U+2069, U+200E/U+200F, U+061C) and invisible zero-width marks
 * (U+200B, U+2060, U+FEFF), and cut to `max` characters (whole code points).
 * ZWJ and ZWNJ stay: scripts and emoji sequences need them.
 */
export function sanitizeText(value: string, max: number): string {
  const stripped = value.replace(
    /[\p{Cc}\u202a-\u202e\u2066-\u2069\u200e\u200f\u061c\u200b\u2060\ufeff]/gu,
    ''
  );
  const chars = Array.from(stripped);
  return chars.length > max ? chars.slice(0, max).join('') : stripped;
}

/** One name lowered and slugified to `[a-z0-9_-]`; an empty result reads `_`. */
function slug(name: string): string {
  const s = name
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return s === '' ? '_' : s;
}

/**
 * A node's original glTF name: `userData.name`, else its `name`; `''` when it
 * has none. GLTFLoader assigns `extras` after `userData.name`, so an asset's
 * `extras.name` takes its place.
 */
function originalName(object: Object3D): string {
  const fromUserData = (object.userData as { name?: unknown } | undefined)?.name;
  if (typeof fromUserData === 'string' && fromUserData !== '') return fromUserData;
  return object.name ?? '';
}

/**
 * The slugified name path from `root` (exclusive) down to `object`
 * (inclusive). Unnamed nodes are skipped; `null` when nothing on the path,
 * the node included, has a name.
 */
function namePath(root: Object3D, object: Object3D): string | null {
  const segments: string[] = [];
  for (let o: Object3D | null = object; o && o !== root; o = o.parent) {
    const name = originalName(o);
    if (name !== '') segments.unshift(slug(name));
  }
  return segments.length === 0 ? null : segments.join('.');
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function defaultSelect(object: Object3D): boolean {
  return isPlainObject(object.userData) && 'bridge' in object.userData;
}

function assertReadOnly(actions: readonly SceneEntityAction[]): void {
  for (const action of actions) {
    if (action.effect !== 'read') {
      throw new Error(
        `useGltfEntities: action "${action.id}" has effect "${String(action.effect)}"; only 'read' actions may be attached to auto-registered entities`
      );
    }
  }
}

function assertOptions(options: GltfEntitiesOptions): void {
  if (typeof options.assetId !== 'string' || !GLTF_ENTITY_ID_PATTERN.test(options.assetId)) {
    throw new Error(
      `useGltfEntities: assetId ${JSON.stringify(options.assetId)} must match ${String(GLTF_ENTITY_ID_PATTERN)}`
    );
  }
  const cap = options.cap ?? DEFAULT_GLTF_ENTITY_CAP;
  if (!Number.isInteger(cap) || cap < 0) {
    throw new Error(`useGltfEntities: cap must be a non-negative integer, got ${String(cap)}`);
  }
  if (Array.isArray(options.actions)) assertReadOnly(options.actions);
}

/**
 * What one walk registered: its result as it returned it, the object behind
 * each id it registered that no later registration has taken, and the owner
 * of its entities.
 */
export interface GltfEntitiesRegistration extends GltfEntitiesResult {
  /**
   * The ids the walk registered that no registration took while it ran, in
   * walk order. An id other code unregisters stays listed, also once the freed
   * id is registered again. A take after
   * the walk returns leaves this list as it is: it reaches `objects` and
   * `onDisplaced`.
   */
  entityIds: readonly string[];
  /**
   * What the walk refused, then the ids taken while it registered, as it
   * returned them. A take after the walk returns is not appended here: it
   * reaches `onDisplaced`.
   */
  issues: readonly SceneRegistrationRefusal[];
  /**
   * The object behind each id the walk registered that no later registration
   * has taken. An id another registration takes leaves the map, then or later.
   * An id that other code unregisters stays, also once the freed id is
   * registered again.
   */
  objects: ReadonlyMap<string, Object3D>;
  /**
   * The `owner` each of the walk's entities was registered with: a new object
   * for each walk, and the runtime returns no owner, so no other registration
   * can carry it. The cleanup removes an id only while
   * `runtime.entityHeldBy(id, owner)` answers true, so it leaves every entity
   * another registration made, one on the same node included.
   */
  owner: object;
}

/** One node the walk will register, fully resolved before anything registers. */
interface PlannedEntity {
  id: string;
  kind: string;
  label: string;
  object: Object3D;
  actions: readonly SceneEntityAction[];
  /** The node's issue path, for the refusal that reports a later displacement. */
  path: string | undefined;
}

/**
 * The `duplicate_entity_id` refusal of the node at issue path `path` (when it
 * has one) whose id `id` another entity holds: the walk finds it taken, or a
 * registration takes it after the walk.
 */
function duplicateRefusal(id: string, path: string | undefined): SceneRegistrationRefusal {
  const issue: SceneRegistrationRefusal = { code: 'duplicate_entity_id', id };
  if (path !== undefined) issue.path = path;
  return issue;
}

/**
 * Register each planned node on `runtime` as an `auto` entity, in walk order,
 * all under one new `owner`. Returns that owner and the object behind each id
 * it registered that no registration has taken. It also returns the
 * refusals of the ids that a synchronous registry listener took while this
 * ran, before or after the loop registered them (core emits
 * `element:registered` inside each registration). An id another registration
 * takes after this returns leaves `objects`, and its refusal goes to
 * `onDisplaced`.
 */
function registerPlanned(
  runtime: SceneRuntime,
  planned: readonly PlannedEntity[],
  onDisplaced: ((issue: SceneRegistrationRefusal) => void) | undefined
): { objects: Map<string, Object3D>; taken: SceneRegistrationRefusal[]; owner: object } {
  // An id another registration takes leaves `objects`. The walk reads its
  // `entityIds` from `objects` when this returns, so they leave out an id taken
  // while this runs; one taken later stays in them (the hook drops it from its
  // own result).
  const objects = new Map<string, Object3D>();
  const owner = {};
  const taken: SceneRegistrationRefusal[] = [];
  let registering = true;
  try {
    for (const { path, ...entity } of planned) {
      // Checked again: `registerEntity` would replace a holder registered since the plan.
      if (runtime.hasEntity(entity.id)) {
        taken.push(duplicateRefusal(entity.id, path));
        continue;
      }
      // Set first: a listener can take the id inside its own registration.
      objects.set(entity.id, entity.object);
      runtime.registerEntity({
        ...entity,
        registration: 'auto',
        owner,
        onDisplaced: (id) => {
          objects.delete(id);
          const issue = duplicateRefusal(id, path);
          if (registering) taken.push(issue);
          else onDisplaced?.(issue);
        },
      });
    }
  } catch (error) {
    // A registration threw (a throwing core onEvent hook): take back what this
    // walk registered, so a throw leaves nothing of it, as a throw before the
    // loop does. A removal that throws too is logged, and the first error wins.
    for (const id of objects.keys()) {
      if (!runtime.entityHeldBy(id, owner)) continue;
      try {
        runtime.unregisterEntity(id);
      } catch (cleanup) {
        console.error(
          `[ui-bridge-scene] Error removing entity "${id}" after a failed walk:`,
          cleanup
        );
      }
    }
    throw error;
  } finally {
    registering = false;
  }
  return { objects, taken, owner };
}

/**
 * Walk `root` and register every opted-in node on `runtime`. Returns what it
 * registered and refused. Exported for the hook and its tests; apps use
 * {@link useGltfEntities}.
 *
 * The walk resolves and validates every node first and registers only after,
 * so anything that throws (a bad option, a `select` or `actions` function, a
 * non-read action) leaves nothing registered.
 *
 * When a later registration of the same id replaces an entity this walk
 * registered, the id leaves `objects`, and `onDisplaced` is called with the
 * node's `duplicate_entity_id` refusal, the issue the walk gives a node whose
 * id it finds taken. It is called only after this returns. Core emits
 * `element:registered` inside each registration, so a synchronous registry
 * listener can take an id while the walk is still registering: an id taken
 * then, before or after the walk registers it, is reported in the returned
 * `issues` after the walk's own, has used its `cap` slot, and is in neither
 * `entityIds` nor `objects`. One taken before the walk registers it keeps its
 * holder.
 */
export function registerGltfEntities(
  runtime: SceneRuntime,
  root: Object3D,
  options: GltfEntitiesOptions,
  onDisplaced?: (issue: SceneRegistrationRefusal) => void
): GltfEntitiesRegistration {
  assertOptions(options);
  const cap = options.cap ?? DEFAULT_GLTF_ENTITY_CAP;
  const select = options.select ?? defaultSelect;
  const planned: PlannedEntity[] = [];
  const plannedIds = new Set<string>();
  const issues: SceneRegistrationRefusal[] = [];
  let overCap = 0;

  const candidates: Object3D[] = [];
  root.traverse((object) => {
    if (select(object)) candidates.push(object);
  });

  for (const object of candidates) {
    const path = namePath(root, object);
    const issuePath = path === null ? undefined : sanitizeText(path, MAX_ISSUE_TEXT_LENGTH);
    const invalid = (id?: string) => {
      const issue: SceneRegistrationRefusal = { code: 'invalid_bridge_extras' };
      if (id !== undefined) issue.id = sanitizeText(id, MAX_ISSUE_TEXT_LENGTH);
      if (issuePath !== undefined) issue.path = issuePath;
      issues.push(issue);
    };

    const raw = (object.userData as Record<string, unknown> | undefined)?.bridge;
    if (raw !== undefined && !isPlainObject(raw)) {
      invalid();
      continue;
    }
    const bridge: Record<string, unknown> = raw ?? {};

    let id: string;
    if (bridge.id !== undefined) {
      // An authored id is used as given or refused; never replaced.
      if (typeof bridge.id !== 'string' || !GLTF_ENTITY_ID_PATTERN.test(bridge.id)) {
        invalid(typeof bridge.id === 'string' ? bridge.id : String(bridge.id));
        continue;
      }
      id = bridge.id;
    } else {
      if (path === null) {
        invalid();
        continue;
      }
      id = `${options.assetId}.${path}`;
      if (!GLTF_ENTITY_ID_PATTERN.test(id)) {
        invalid();
        continue;
      }
    }

    // Checked before registering: `registerEntity` replaces an existing id.
    if (plannedIds.has(id) || runtime.hasEntity(id)) {
      issues.push(duplicateRefusal(id, issuePath));
      continue;
    }
    if (planned.length >= cap) {
      overCap++;
      continue;
    }

    const kind = typeof bridge.kind === 'string' ? sanitizeText(bridge.kind, MAX_LABEL_LENGTH) : '';
    const label =
      typeof bridge.label === 'string'
        ? sanitizeText(bridge.label, MAX_LABEL_LENGTH)
        : sanitizeText(originalName(object), MAX_LABEL_LENGTH);
    const node: GltfEntityNode = { id, object, bridge };
    const actions =
      typeof options.actions === 'function' ? options.actions(node) : (options.actions ?? []);
    assertReadOnly(actions);
    planned.push({
      id,
      kind: kind === '' ? 'unclassified' : kind,
      label: label === '' ? id : label,
      object,
      actions,
      path: issuePath,
    });
    plannedIds.add(id);
  }

  const { objects, taken, owner } = registerPlanned(runtime, planned, onDisplaced);
  if (overCap > 0) issues.push({ code: 'entity_cap_exceeded', count: overCap });
  issues.push(...taken);
  return { entityIds: [...objects.keys()], issues, objects, owner };
}

/**
 * Remove the entities a walk registered from `runtime`: each id in `objects`
 * that the runtime still holds under the walk's `owner` (`entityHeldBy`). Any
 * other entity under the id is left alone, whoever registered it and on
 * whichever object: a declared entity, or a later walk's entity on the same
 * node, whether a registration replaced this walk's entity or other code
 * unregistered it. A node moved out of the root after the walk is still
 * removed.
 */
export function unregisterGltfEntities(
  runtime: SceneRuntime,
  registration: GltfEntitiesRegistration
): void {
  // Every id is tried, so one removal that throws (a throwing core onEvent
  // hook) leaves no other entity behind; the first error is rethrown.
  let failed: { error: unknown } | null = null;
  for (const id of registration.objects.keys()) {
    if (!runtime.entityHeldBy(id, registration.owner)) continue;
    try {
      runtime.unregisterEntity(id);
    } catch (error) {
      failed ??= { error };
    }
  }
  if (failed) throw failed.error;
}

/**
 * Register the opted-in nodes of `root` (a loaded glTF's `scene`) with the
 * nearest `<SceneBridge>`. The walk runs once per `(root, assetId)`; `cap`,
 * `actions` and `select` are read at that walk. The hook's cleanup runs on
 * unmount and whenever `root`, the asset id or the scene runtime changes, and
 * unregisters the walk's entities that no other registration has taken.
 * Returns what the last walk registered and refused (empty before the first
 * walk, or outside a `<SceneBridge>`, or while `root` is nullish, which walks
 * nothing). The result follows a later displacement until the hook's cleanup:
 * an id another registration takes after the walk leaves `entityIds`, and its
 * node's `duplicate_entity_id` issue is appended to `issues`, and to this
 * hook's own issues within the scene entry's `registrationIssues`. An id that
 * other code unregisters is not a replacement: it stays in `entityIds` until
 * then, also once the freed id is registered again, and neither is reported.
 */
export function useGltfEntities(
  root: Object3D | null | undefined,
  options: GltfEntitiesOptions
): GltfEntitiesResult {
  // Bad options throw at the call, before any walk.
  assertOptions(options);
  const runtime = useSceneRuntime();
  const [store] = useState(() => new ResultStore());
  const result = useSyncExternalStore(store.subscribe, store.get, store.get);
  // The options are read at the walk through a box, so a re-render with new
  // closures does not walk again.
  const [box] = useState(() => ({ current: options }));
  box.current = options;
  const { assetId } = options;

  useLayoutEffect(() => {
    if (!runtime || !root) return;
    const source = {};
    // Cleared by the cleanup, so a displacement heard during or after it is
    // not published. One heard while the cleanup removes the walk's entities
    // (a listener registering a walked id the cleanup has not reached yet)
    // would be overwritten by the cleanup's last two lines anyway, and one
    // heard after a cleanup that threw partway is not this walk's.
    let live = true;
    let published: GltfEntitiesResult = EMPTY_RESULT;
    const publish = (next: GltfEntitiesResult): void => {
      published = next;
      runtime.setRegistrationIssues(source, next.issues);
      store.set(next);
    };
    // An id another registration takes after the walk leaves `entityIds`, and
    // is reported as one the walk finds taken. This runs only after the walk
    // returns, so only after its result is published below: an id taken while
    // the walk is still registering is reported in `walked` instead.
    const walked = registerGltfEntities(runtime, root, { ...box.current, assetId }, (issue) => {
      if (!live) return;
      publish({
        entityIds: published.entityIds.filter((id) => id !== issue.id),
        issues: [...published.issues, issue],
      });
    });
    publish({ entityIds: walked.entityIds, issues: walked.issues });
    return () => {
      live = false;
      try {
        unregisterGltfEntities(runtime, walked);
      } finally {
        // Cleared even when a removal throws, so no issue outlives its walk.
        runtime.setRegistrationIssues(source, []);
        store.set(EMPTY_RESULT);
      }
    };
  }, [runtime, root, assetId, box, store]);

  return result;
}
