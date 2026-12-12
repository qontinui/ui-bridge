/**
 * Typed reads of what the bridge serves, for tests that drive it through the
 * in-process handlers or the registry. The core types leave some of it open on
 * purpose — `getElementState` answers `APIResponse<unknown>`, a component
 * action's `result` is `unknown`, and the `scenes` snapshot key is added at run
 * time by this package's enricher — so each read here CHECKS the shape it
 * returns and throws naming what was missing, rather than asserting it.
 */
import type { SceneEntry } from '../types';

/** A plain object's own fields, each still unknown. */
export type Fields = Record<string, unknown>;

export function isFields(value: unknown): value is Fields {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** `value` as fields, or a thrown error naming `what`. */
export function fieldsOf(value: unknown, what: string): Fields {
  if (!isFields(value)) throw new Error(`${what} is not an object: ${String(value)}`);
  return value;
}

function isSceneEntry(value: unknown): value is SceneEntry {
  return isFields(value) && typeof value.sceneId === 'string' && Array.isArray(value.entities);
}

/**
 * The `scenes` key of a snapshot (a registry's own, or the `data` of
 * `getControlSnapshot`): `undefined` when the snapshot carries none, and a
 * thrown error when it carries something that is not a list of scene entries.
 */
export function scenesKeyOf(snapshot: unknown): SceneEntry[] | undefined {
  const scenes = fieldsOf(snapshot, 'the snapshot').scenes;
  if (scenes === undefined) return undefined;
  if (!Array.isArray(scenes) || !scenes.every(isSceneEntry)) {
    throw new Error('the snapshot `scenes` key is not a list of scene entries');
  }
  return scenes;
}

/** The `scenes` key of a snapshot, or a thrown error when it carries none. */
export function scenesOf(snapshot: unknown): SceneEntry[] {
  const scenes = scenesKeyOf(snapshot);
  if (!scenes) throw new Error('the snapshot carried no scenes');
  return scenes;
}
