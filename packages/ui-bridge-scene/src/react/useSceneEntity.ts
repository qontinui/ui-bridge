/**
 * `useSceneEntity`: make a mesh or a group a UI Bridge element.
 *
 * Returns a ref for the object. The object the ref holds is registered with the
 * nearest `<SceneBridge>` as the element `scene:<sceneId>:<id>` in the commit
 * its ref attaches in, and registered again, in the commit that changes it,
 * when another object replaces it (a `key` change, a conditional, a child
 * swapping its element, or R3F rebuilding the instance); its row goes when the
 * object detaches or the component unmounts. `ref.current` is always the live
 * object, so `useFrame` can animate through it. Each action's `effect` and
 * `paramSchema` are required by the type: an action with no declared safety
 * class would resolve to unknown, and one with no schema would leave an agent
 * guessing its params.
 *
 * `state` is the entity's domain state, read from the app state the component
 * renders from (plan 2026-12-06 D12). A render that changes it updates the
 * row in place, never re-registering it.
 */
import { useLayoutEffect, useState, type RefObject } from 'react';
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
  // Made once per hook instance: React detaches and re-attaches a new ref
  // object on every commit.
  const [cell] = useState(() => objectRefCell<T>());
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

  // Registers the object under the ref, then follows it: the ref's setter
  // hands each later change of object to the listener, which unregisters the
  // object it replaced and registers the new one under the same id, in the
  // commit that made the change. A changed declaration runs the effect again.
  useLayoutEffect(() => {
    if (!runtime) return;
    // The fifth slot is only the schema's key; the schema itself is read
    // from `handlers.current` below.
    const declared = JSON.parse(shape) as Array<
      [string, string | null, string | null, SceneEntityAction['effect'], unknown]
    >;
    const register = (object: T): void => {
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
          // The author's own object, not the `shape` key's JSON copy, so the
          // row serves it verbatim. `shape` is derived from these same
          // actions, so the find always hits; an untyped caller's absent
          // schema stays absent (`undefined`, never `null`).
          paramSchema: handlers.current.find((a) => a.id === actionId)
            ?.paramSchema as SceneEntityAction['paramSchema'],
          handler: (params, options) => {
            const current = handlers.current.find((a) => a.id === actionId);
            if (!current) throw new Error(`action "${actionId}" is no longer declared on "${id}"`);
            return current.handler(params, options);
          },
        })),
      });
    };
    const attached = cell.ref.current;
    if (attached) register(attached);
    const stop = cell.listen((next, previous) => {
      if (previous) runtime.unregisterEntity(id, previous);
      if (next) register(next);
    });
    return () => {
      stop();
      // Every change of object since this run went through the listener, so
      // the live object is the one registered. Given it, the runtime removes
      // nothing once another entity has registered the id.
      const live = cell.ref.current;
      if (live) runtime.unregisterEntity(id, live);
    };
  }, [runtime, id, kind, label, gpuDriven, shape, handlers, stateBox, cell]);

  // A changed state only updates the row (D12), and only while the id holds
  // the live object: `setEntityState` changes nothing once another entity has
  // registered the id. A new object needs no run here, because its
  // registration carries the state.
  useLayoutEffect(() => {
    const live = cell.ref.current;
    if (!runtime || !live) return;
    runtime.setEntityState(id, stateBox.current, live);
  }, [runtime, id, stateKey, stateBox, cell]);

  return cell.ref;
}

/** Hears each object put under the ref, and the one it replaced. */
type ObjectListener<T> = (next: T | null, previous: T | null) => void;

/** The hook's ref, and the door its registration effect hears the ref through. */
interface ObjectRefCell<T> {
  readonly ref: RefObject<T | null>;
  /** Hands each later change of object to `listener`, until the returned stop runs. */
  listen(listener: ObjectListener<T>): () => void;
}

/**
 * A ref whose `current` is an accessor of its own (React warns on a ref object
 * without one). React attaches and detaches an object ref by assigning
 * `ref.current`, and R3F assigns it itself when it rebuilds the instance (a new
 * `object` on `<primitive>`, or new `args`), so the setter hears every change
 * of object wherever the element is rendered. It hands the change to the
 * listener and renders nothing: a render of the entity's component that made a
 * new object (`object={new Mesh()}`, or `args` holding a new geometry) would
 * have R3F rebuild the instance and assign the ref again, render after render,
 * until React gave up.
 */
function objectRefCell<T>(): ObjectRefCell<T> {
  let live: T | null = null;
  let listener: ObjectListener<T> | null = null;
  return {
    ref: {
      get current(): T | null {
        return live;
      },
      set current(next: T | null) {
        if (next === live) return;
        const previous = live;
        live = next;
        listener?.(next, previous);
      },
    },
    listen(next: ObjectListener<T>): () => void {
      listener = next;
      return () => {
        if (listener === next) listener = null;
      };
    },
  };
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
