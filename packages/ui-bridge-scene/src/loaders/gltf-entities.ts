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
  /** The entity ids this call registered, in walk order. */
  entityIds: readonly string[];
  /** What it refused, as the scene entry's `registrationIssues` also carries. */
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

/** What one walk registered: the public result plus the object behind each id. */
export interface GltfEntitiesRegistration extends GltfEntitiesResult {
  /** The object each registered id was registered with, for ownership at cleanup. */
  objects: ReadonlyMap<string, Object3D>;
}

/** One node the walk will register, fully resolved before anything registers. */
interface PlannedEntity {
  id: string;
  kind: string;
  label: string;
  object: Object3D;
  actions: readonly SceneEntityAction[];
}

/**
 * Walk `root` and register every opted-in node on `runtime`. Returns what it
 * registered and refused. Exported for the hook and its tests; apps use
 * {@link useGltfEntities}.
 *
 * The walk resolves and validates every node first and registers only after,
 * so anything that throws (a bad option, a `select` or `actions` function, a
 * non-read action) leaves nothing registered.
 */
export function registerGltfEntities(
  runtime: SceneRuntime,
  root: Object3D,
  options: GltfEntitiesOptions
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
      const issue: SceneRegistrationRefusal = { code: 'duplicate_entity_id', id };
      if (issuePath !== undefined) issue.path = issuePath;
      issues.push(issue);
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
    });
    plannedIds.add(id);
  }

  const objects = new Map<string, Object3D>();
  for (const entity of planned) {
    runtime.registerEntity({ ...entity, registration: 'auto' });
    objects.set(entity.id, entity.object);
  }
  if (overCap > 0) issues.push({ code: 'entity_cap_exceeded', count: overCap });
  return { entityIds: planned.map((e) => e.id), issues, objects };
}

/**
 * Remove the entities a walk registered from `runtime`. An id is removed only
 * while the runtime still holds it as the SAME object, registered `auto`: an
 * id a declared entity has since taken over is left alone, wherever its object
 * lives, and a node moved out of the root after the walk is still removed.
 */
export function unregisterGltfEntities(
  runtime: SceneRuntime,
  registration: GltfEntitiesRegistration
): void {
  for (const [id, object] of registration.objects) {
    const held = runtime.entityInfo(id);
    if (held && held.object === object && held.registration === 'auto') {
      runtime.unregisterEntity(id);
    }
  }
}

/**
 * Register the opted-in nodes of `root` (a loaded glTF's `scene`) with the
 * nearest `<SceneBridge>`. The walk runs once per `(root, assetId)`; `cap`,
 * `actions` and `select` are read at that walk. Unmounting, or a new root or
 * asset id, unregisters everything it registered. Returns what the last walk
 * registered and refused (empty before the first walk, or outside a
 * `<SceneBridge>`, or while `root` is nullish).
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
    const walked = registerGltfEntities(runtime, root, { ...box.current, assetId });
    runtime.setRegistrationIssues(source, walked.issues);
    store.set({ entityIds: walked.entityIds, issues: walked.issues });
    return () => {
      unregisterGltfEntities(runtime, walked);
      runtime.setRegistrationIssues(source, []);
      store.set(EMPTY_RESULT);
    };
  }, [runtime, root, assetId, box, store]);

  return result;
}
