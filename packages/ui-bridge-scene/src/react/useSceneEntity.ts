/**
 * `useSceneEntity`: make a mesh or a group a UI Bridge element.
 *
 * Returns a ref for the object. On mount the object is registered with the
 * nearest `<SceneBridge>` as the element `scene:<sceneId>:<id>`; on unmount
 * the row goes. Each action's `effect` and `paramSchema` are required by the
 * type: an action with no declared safety class would resolve to unknown, and
 * one with no schema would leave an agent guessing its params.
 *
 * `state` is the entity's domain state, read from the app state the component
 * renders from (plan 2026-12-06 D12). A render that changes it updates the
 * row in place, never re-registering it.
 */
import { useLayoutEffect, useRef, useState, type RefObject } from 'react';
import type { Object3D } from 'three';
import type { SceneEntityAction, SceneEntityState } from '../types';
import { useSceneRuntime } from './SceneBridge';

export interface UseSceneEntityOptions {
  /** The entity id, unique in its scene. */
  id: string;
  /** What the entity is (`plot`, `building`, `vehicle` …). */
  kind: string;
  /** The name a reader knows it by. */
  label: string;
  actions?: readonly SceneEntityAction[];
  /**
   * The entity's domain state: whether it is available (`enabled`) and its
   * app values. A value, not a reader callback; see {@link SceneEntityState}.
   */
  state?: SceneEntityState;
  /**
   * Declare that a shader moves what is drawn (a TSL `positionNode`, a vertex
   * shader, or skinning or instance transforms computed on the GPU): the CPU
   * geometry the raycast would meet is not where the entity is drawn. The
   * entity's own row is then never raycast, and reads `visibility:
   * 'unmeasured'` with `visibilityMethod: 'none'` and `gpuDriven: true`;
   * readback is the arbiter of what it drew. Its CPU geometry is not a surface
   * for any other ray either: it occludes no other entity, and `pick` and
   * recorded clicks pass through it to the next surface. A changed declaration
   * re-registers the row.
   */
  gpuDriven?: boolean;
}

export function useSceneEntity<T extends Object3D = Object3D>({
  id,
  kind,
  label,
  actions,
  state,
  gpuDriven = false,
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

  // The state is read through a box too: a changed state is applied in place
  // by the effect below, so it never joins the registration's dependencies.
  const [stateBox] = useState(() => ({ current: state }));
  stateBox.current = state;
  const stateKey = valueKey(state);

  // The object the registration below registered, while it stands. The state
  // effect passes it to `setEntityState`, which changes nothing once another
  // entity has registered the id.
  const [registered] = useState(() => ({ current: null as Object3D | null }));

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
      state: stateBox.current,
      ...(gpuDriven ? { gpuDriven: true } : {}),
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
    registered.current = object;
    return () => {
      registered.current = null;
      runtime.unregisterEntity(id, object);
    };
  }, [runtime, id, kind, label, gpuDriven, shape, handlers, stateBox, registered]);

  // Declared after the registration, so on a mount it runs second and finds
  // the row registered. A changed state only updates the row (D12), and only
  // while the id holds the object this hook registered.
  useLayoutEffect(() => {
    const object = registered.current;
    if (!runtime || !object) return;
    runtime.setEntityState(id, stateBox.current, object);
  }, [runtime, id, stateKey, stateBox, registered]);

  return ref;
}

/** A state's change key. A state `JSON.stringify` cannot write is keyed by identity. */
function valueKey(value: unknown): string | null {
  if (value === undefined) return null;
  try {
    return JSON.stringify(value) ?? null;
  } catch {
    return schemaKey(value);
  }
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
