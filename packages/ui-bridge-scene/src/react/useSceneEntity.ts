/**
 * `useSceneEntity`: make a mesh or a group a UI Bridge element.
 *
 * Returns a ref for the object. On mount the object is registered with the
 * nearest `<SceneBridge>` as the element `scene:<sceneId>:<id>`; on unmount
 * the row goes. Each action's `effect` and `paramSchema` are required by the
 * type: an action with no declared safety class would resolve to unknown, and
 * one with no schema would leave an agent guessing its params.
 */
import { useLayoutEffect, useRef, useState, type RefObject } from 'react';
import type { Object3D } from 'three';
import type { SceneEntityAction } from '../types';
import { useSceneRuntime } from './SceneBridge';

export interface UseSceneEntityOptions {
  /** The entity id, unique in its scene. */
  id: string;
  /** What the entity is (`plot`, `building`, `vehicle` …). */
  kind: string;
  /** The name a reader knows it by. */
  label: string;
  actions?: readonly SceneEntityAction[];
}

export function useSceneEntity<T extends Object3D = Object3D>({
  id,
  kind,
  label,
  actions,
}: UseSceneEntityOptions): RefObject<T | null> {
  const ref = useRef<T | null>(null);
  const runtime = useSceneRuntime();

  // Handlers are read through a box, so a re-render with new closures does
  // not re-register the row; the declared shape (ids, labels, effects,
  // schemas) does — a changed schema re-registers the row.
  const [handlers] = useState(() => ({ current: actions ?? [] }));
  handlers.current = actions ?? [];
  const shape = JSON.stringify(
    (actions ?? []).map((a) => [
      a.id,
      a.label ?? null,
      a.description ?? null,
      a.effect,
      schemaKey(a.paramSchema),
    ])
  );

  useLayoutEffect(() => {
    const object = ref.current;
    if (!runtime || !object) return;
    // The fifth slot is only the schema's key; the schema itself is read
    // from `handlers.current` below.
    const declared = JSON.parse(shape) as Array<
      [string, string | null, string | null, SceneEntityAction['effect'], unknown]
    >;
    runtime.registerEntity({
      id,
      kind,
      label,
      object,
      actions: declared.map(([actionId, actionLabel, description, effect]) => ({
        id: actionId,
        label: actionLabel ?? undefined,
        description: description ?? undefined,
        effect,
        // The author's own object, not the `shape` key's JSON copy, so the row
        // serves it verbatim. `shape` is derived from these same actions, so
        // the find always hits; an untyped caller's absent schema stays absent
        // (`undefined`, never `null`).
        paramSchema: handlers.current.find((a) => a.id === actionId)
          ?.paramSchema as SceneEntityAction['paramSchema'],
        handler: (params, options) => {
          const current = handlers.current.find((a) => a.id === actionId);
          if (!current) throw new Error(`action "${actionId}" is no longer declared on "${id}"`);
          return current.handler(params, options);
        },
      })),
    });
    return () => runtime.unregisterEntity(id);
  }, [runtime, id, kind, label, shape, handlers]);

  return ref;
}

/** Stable ids for schemas `JSON.stringify` cannot write, per object. */
const unserialisableSchemaIds = new WeakMap<object, number>();
let nextUnserialisableSchemaId = 0;

/**
 * A schema's part of the re-register key. `JSON.stringify` throws on a cyclic
 * or BigInt-bearing schema, and a throw here would be a throw in render that
 * unmounts the scene; such a schema is keyed by identity instead and still
 * registered, and core's param gate evaluates it (reporting any fault it finds
 * as `UB-VALIDATION-ERROR` under `enforce`) rather than the render dying.
 */
function schemaKey(schema: unknown): string | null {
  if (schema === undefined) return null;
  try {
    return JSON.stringify(schema) ?? null;
  } catch {
    if (typeof schema !== 'object' || schema === null) return '\u0000unserialisable';
    let n = unserialisableSchemaIds.get(schema);
    if (n === undefined) {
      n = nextUnserialisableSchemaId++;
      unserialisableSchemaIds.set(schema, n);
    }
    return `\u0000unserialisable:${n}`;
  }
}
