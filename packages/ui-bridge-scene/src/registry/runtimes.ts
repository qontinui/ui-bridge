/**
 * The table of mounted scenes, per registry, and the one `scenes` enricher
 * each registry carries.
 *
 * Core keeps snapshot enrichers in a Map keyed by name, so if every scene
 * registered its own `scenes` enricher a second scene would replace the
 * first's, and the first scene's disposer would then delete the second's. So
 * each registry gets ONE `scenes` registration that lists every mounted scene,
 * taken by the first scene to mount there and disposed by the last to leave.
 *
 * The table lives on `globalThis` under a symbol, so two copies of this
 * package in one page (or the `.` and `./dev` entries of one copy, should a
 * bundler not share their chunk) agree on one table.
 */
import type { UIBridgeRegistry } from '@qontinui/ui-bridge';
import type { SceneEntry } from '../types';

/** One action a scene's component carries. */
export interface SceneComponentAction {
  id: string;
  label?: string;
  description?: string;
  paramSchema?: Record<string, unknown>;
  effect: 'read' | 'write' | 'destructive';
  handler: (params?: unknown, options?: { signal?: AbortSignal }) => unknown | Promise<unknown>;
}

/** What a runtime exposes to the table and to extensions. */
export interface MountedScene {
  readonly sceneId: string;
  readonly registry: UIBridgeRegistry;
  entry(): SceneEntry;
  /** Re-read extensions and republish the component's actions. */
  syncExtensions(): void;
}

/** An extension adds actions to a scene's component (the dev time control is one). */
export interface SceneExtension {
  actions: SceneComponentAction[];
  /** Called when the extension is removed or the scene unmounts. */
  detach?: () => void;
}

export type SceneExtensionFactory<R> = (runtime: R) => SceneExtension;

interface RegistryScenes {
  scenes: Map<string, MountedScene>;
  disposeEnricher: () => void;
}

interface SceneTable {
  registries: Map<UIBridgeRegistry, RegistryScenes>;
  extensions: Map<string, Map<string, SceneExtensionFactory<never>>>;
}

const KEY = Symbol.for('@qontinui/ui-bridge-scene/table');

function table(): SceneTable {
  const holder = globalThis as unknown as Record<symbol, SceneTable | undefined>;
  let t = holder[KEY];
  if (!t) {
    t = { registries: new Map(), extensions: new Map() };
    holder[KEY] = t;
  }
  return t;
}

/** The enricher's top-level key. */
export const SCENES_KEY = 'scenes';

/**
 * Add `scene` to its registry's table; the first scene on a registry
 * registers the `scenes` enricher. Throws when the id is already mounted
 * there: two scenes with one id would share element ids.
 */
export function mountScene(scene: MountedScene): void {
  const { registries } = table();
  let entry = registries.get(scene.registry);
  if (entry?.scenes.has(scene.sceneId)) {
    throw new Error(
      `[ui-bridge-scene] a scene "${scene.sceneId}" is already mounted on this registry; scene ids must be unique per registry`
    );
  }
  if (!entry) {
    const scenes = new Map<string, MountedScene>();
    const disposeEnricher = scene.registry.registerSnapshotEnricher(SCENES_KEY, () => ({
      [SCENES_KEY]: [...scenes.values()].map((s) => s.entry()),
    }));
    entry = { scenes, disposeEnricher };
    registries.set(scene.registry, entry);
  }
  entry.scenes.set(scene.sceneId, scene);
}

/** Remove `scene`; the last scene on a registry disposes the `scenes` enricher. */
export function unmountScene(scene: MountedScene): void {
  const { registries } = table();
  const entry = registries.get(scene.registry);
  if (!entry || entry.scenes.get(scene.sceneId) !== scene) return;
  entry.scenes.delete(scene.sceneId);
  if (entry.scenes.size === 0) {
    entry.disposeEnricher();
    registries.delete(scene.registry);
  }
}

/** Every mounted scene with this id, across registries. */
export function scenesWithId(sceneId: string): MountedScene[] {
  const found: MountedScene[] = [];
  for (const { scenes } of table().registries.values()) {
    const s = scenes.get(sceneId);
    if (s) found.push(s);
  }
  return found;
}

/** The extensions registered for a scene id, keyed by name. */
export function extensionsFor<R>(sceneId: string): Array<[string, SceneExtensionFactory<R>]> {
  const map = table().extensions.get(sceneId);
  return map ? ([...map.entries()] as Array<[string, SceneExtensionFactory<R>]>) : [];
}

/**
 * Register an extension for every scene with `sceneId`, mounted now or later.
 * Returns its disposer. A second registration under the same name replaces
 * the first.
 */
export function registerSceneExtension<R>(
  sceneId: string,
  name: string,
  factory: SceneExtensionFactory<R>
): () => void {
  const { extensions } = table();
  let map = extensions.get(sceneId);
  if (!map) {
    map = new Map();
    extensions.set(sceneId, map);
  }
  map.set(name, factory as SceneExtensionFactory<never>);
  for (const s of scenesWithId(sceneId)) s.syncExtensions();
  return () => {
    const current = extensions.get(sceneId);
    if (current?.get(name) !== factory) return;
    current.delete(name);
    if (current.size === 0) extensions.delete(sceneId);
    for (const s of scenesWithId(sceneId)) s.syncExtensions();
  };
}
