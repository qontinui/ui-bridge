/**
 * `useSceneEntity`: make a mesh or a group a UI Bridge element.
 *
 * Returns a ref for the object. The object the ref holds is registered with the
 * nearest `<SceneBridge>` as the element `scene:<sceneId>:<id>` in the commit
 * its ref attaches in, and registered again, in the commit that changes it,
 * when another object replaces it (a `key` change, a conditional, a child
 * swapping its element, or R3F rebuilding the instance). Its row goes when the
 * component unmounts, or when its object detaches and nothing takes its place:
 * a detach is heard in a microtask, after the commit that made it, because in
 * a commit that gives an element a new callback ref (an inline one, on every
 * commit of its owner) React calls the old one with `null` (or its cleanup)
 * and attaches the new one with the same object: that pair registers nothing.
 * `ref.current` is always the live object, so `useFrame` can animate through
 * it. Each action's `effect` and `paramSchema` are required by the type: an
 * action with no declared safety class would resolve to unknown, and one with
 * no schema would leave an agent guessing its params.
 *
 * `state` is the entity's domain state, read from the app state the component
 * renders from (plan 2026-12-06 D12). A commit that changes it updates the row
 * in place, never re-registering it.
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

  // What this component's last commit rendered. The registration reads its
  // state, and each action's schema and handler, from here and never from a
  // render: the ref's listener registers a new object in whichever commit
  // attaches it, which this component may not have rendered in, and a render
  // that never committed (a transition that suspended) must not reach the row
  // or run an action. Declared first, so the effects below read this commit's
  // values.
  const [committed] = useState(() => ({ state, actions: actions ?? [] }));
  useLayoutEffect(() => {
    committed.state = state;
    committed.actions = actions ?? [];
  });

  // A new handler alone does not re-register the row; the declared shape
  // (the actions in order, with their ids, labels, descriptions, effects and
  // schemas) does — a changed schema, or a reorder, re-registers it.
  const shape = JSON.stringify(
    (actions ?? []).map((a) => [
      a.id,
      a.label ?? null,
      a.description ?? null,
      a.effect,
      schemaKey(a.paramSchema),
    ])
  );
  // A changed state is applied in place by the effect below, so it never
  // joins the registration's dependencies.
  const stateKey = valueKey(state);

  // Registers the object under the ref, then follows it: the listener
  // unregisters the object it stood on and registers the one that replaced
  // it, under the same id, and the stop unregisters the object it stands on.
  // Given that object, the runtime removes nothing once another entity has
  // registered the id. A changed declaration runs the effect again.
  useLayoutEffect(() => {
    if (!runtime) return;
    // The fifth slot is only the schema's key; the schema itself is read
    // from `committed.actions` below.
    const declared = JSON.parse(shape) as Array<
      [string, string | null, string | null, SceneEntityAction['effect'], unknown]
    >;
    const register = (object: T): void => {
      runtime.registerEntity({
        id,
        kind,
        label,
        object,
        state: committed.state,
        ...(gpuDriven ? { gpuDriven: true } : {}),
        actions: declared.map(([actionId, actionLabel, description, effect]) => ({
          id: actionId,
          label: actionLabel ?? undefined,
          description: description ?? undefined,
          effect,
          // The author's own object, not the `shape` key's JSON copy, so the
          // row serves it verbatim. `shape` is derived from the actions of
          // the commit that ran this effect, and a commit with another shape
          // runs it again, so the find always hits; an untyped caller's
          // absent schema stays absent (`undefined`, never `null`).
          paramSchema: committed.actions.find((a) => a.id === actionId)
            ?.paramSchema as SceneEntityAction['paramSchema'],
          handler: (params, options) => {
            const current = committed.actions.find((a) => a.id === actionId);
            if (!current) throw new Error(`action "${actionId}" is no longer declared on "${id}"`);
            return current.handler(params, options);
          },
        })),
      });
    };
    return cell.follow((next, previous) => {
      if (previous) runtime.unregisterEntity(id, previous);
      if (next) register(next);
    });
  }, [runtime, id, kind, label, gpuDriven, shape, committed, cell]);

  // A changed state only updates the row (D12), and only while the id holds
  // the live object: `setEntityState` changes nothing once another entity has
  // registered the id. A new object needs no run here, because its
  // registration carries the committed state.
  useLayoutEffect(() => {
    const live = cell.ref.current;
    if (!runtime || !live) return;
    runtime.setEntityState(id, committed.state, live);
  }, [runtime, id, stateKey, committed, cell]);

  return cell.ref;
}

/** Hears the object under the ref, and the one it stood on before. */
type ObjectListener<T> = (next: T | null, previous: T | null) => void;

/** The hook's ref, and the door its registration effect follows the ref through. */
interface ObjectRefCell<T> {
  readonly ref: RefObject<T | null>;
  /**
   * Hands `listener` the object under the ref now, then each object that
   * takes its place, until the returned stop runs, which hands it `null` in
   * place of the object it stands on.
   */
  follow(listener: ObjectListener<T>): () => void;
}

/**
 * A ref whose `current` is an accessor of its own (React warns on a ref object
 * without one). React attaches and detaches an object ref by assigning
 * `ref.current`, and R3F assigns it itself when it rebuilds the instance (a new
 * `object` on `<primitive>`, or new `args`), so the setter hears every change
 * of object wherever the element is rendered. R3F also assigns the rebuilt
 * object to the ref the element had before that render (`setFiberRef` assigns
 * the ref on the element's fiber and on its alternate), so a render that gives
 * the element another entity's ref and rebuilds it leaves the object in both
 * refs, and both entities registered with it: the scene entry reports a
 * `shared_object` registration issue, and the README tells apps to key such
 * elements. The setter hands the change to the listener and renders nothing:
 * a render of the entity's component that made a new object
 * (`object={new Mesh()}`, or `args` holding a new geometry) would have R3F
 * rebuild the instance and assign the ref again, render after render, until
 * React gave up.
 *
 * An attach is heard at once, in the commit that makes it. A detach is heard
 * in a microtask, after the commit that made it, and only if no object has
 * taken its place by then: in a commit that gives an element a new callback
 * ref, React calls the old one with `null` (or its cleanup, which must clear
 * the ref) and attaches the new one with the same object, so an entity merged
 * through an inline callback (`ref={(m) => { ref.current = m; … }}`) would
 * otherwise be unregistered and registered again on every commit of its owner.
 */
function objectRefCell<T>(): ObjectRefCell<T> {
  // The object under the ref, and the object the listener stands on.
  let live: T | null = null;
  let heard: T | null = null;
  let listener: ObjectListener<T> | null = null;
  let settling = false;
  const settle = (): void => {
    if (!listener || live === heard) return;
    const previous = heard;
    heard = live;
    listener(live, previous);
  };
  return {
    ref: {
      get current(): T | null {
        return live;
      },
      set current(next: T | null) {
        if (next === live) return;
        live = next;
        if (next !== null) {
          settle();
        } else if (!settling) {
          settling = true;
          queueMicrotask(() => {
            settling = false;
            settle();
          });
        }
      },
    },
    follow(listen: ObjectListener<T>): () => void {
      listener = listen;
      // A new listener has heard nothing, so settle() hands it the object
      // under the ref, if there is one. React runs the previous stop first,
      // which has left `heard` null already; this covers a follow out of that
      // order, as the stop's guard does.
      heard = null;
      settle();
      return () => {
        // React runs each stop before it follows again, so `listener` is
        // `listen` here; the guard keeps a stop run out of that order from
        // clearing a newer listener.
        if (listener !== listen) return;
        listener = null;
        const previous = heard;
        heard = null;
        if (previous) listen(null, previous);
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
