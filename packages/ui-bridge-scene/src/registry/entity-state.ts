/**
 * An entity's domain state (plan 2026-12-06 Phase 7, D12): the app's
 * `enabled` flag and its values, capped before they are stored.
 */
import {
  SCENE_ENTITY_STATE_MAX_KEYS,
  SCENE_ENTITY_STATE_MAX_STRING,
  type SceneEntityState,
  type SceneEntityValue,
} from '../types';

/** A state as the runtime stores it: capped, with `enabled` settled. */
export interface StoredEntityState {
  enabled: boolean;
  values: Readonly<Record<string, SceneEntityValue>>;
  truncated: boolean;
}

/** `s` cut to {@link SCENE_ENTITY_STATE_MAX_STRING} code points, so no surrogate pair is split. */
function capString(s: string): { value: string; cut: boolean } {
  // Most strings are short: only one that could exceed the cap is split.
  if (s.length <= SCENE_ENTITY_STATE_MAX_STRING) return { value: s, cut: false };
  const points = Array.from(s);
  if (points.length <= SCENE_ENTITY_STATE_MAX_STRING) return { value: s, cut: false };
  return { value: points.slice(0, SCENE_ENTITY_STATE_MAX_STRING).join(''), cut: true };
}

/**
 * The stored form of the app's `state`. The first
 * {@link SCENE_ENTITY_STATE_MAX_KEYS} keys are kept, in the app's order; a
 * key or string value longer than {@link SCENE_ENTITY_STATE_MAX_STRING} is
 * cut; a value outside the declared types (an untyped caller's object or
 * function) is dropped, and a non-finite number reads `null`, as JSON would
 * serve it. Anything cut or dropped sets `truncated`. The values are frozen.
 */
export function storeEntityState(state: SceneEntityState): StoredEntityState {
  // No prototype: a key such as `__proto__` is stored as a key, never lost to
  // the prototype setter.
  const values: Record<string, SceneEntityValue> = Object.create(null) as Record<
    string,
    SceneEntityValue
  >;
  let truncated = false;
  let kept = 0;
  for (const [rawKey, raw] of Object.entries(state.values ?? {})) {
    if (kept >= SCENE_ENTITY_STATE_MAX_KEYS) {
      truncated = true;
      break;
    }
    let value: SceneEntityValue;
    if (raw === null || typeof raw === 'boolean') {
      value = raw;
    } else if (typeof raw === 'number') {
      value = Number.isFinite(raw) ? raw : null;
    } else if (typeof raw === 'string') {
      const capped = capString(raw);
      value = capped.value;
      if (capped.cut) truncated = true;
    } else {
      truncated = true;
      continue;
    }
    const key = capString(rawKey);
    if (key.cut) truncated = true;
    values[key.value] = value;
    kept++;
  }
  // Frozen: the entry hands this object out by reference, so a caller in the
  // page that wrote to it would otherwise change what the scene serves next.
  return { enabled: state.enabled !== false, values: Object.freeze(values), truncated };
}
