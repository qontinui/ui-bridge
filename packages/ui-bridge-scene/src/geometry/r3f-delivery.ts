/**
 * Where React Three Fiber delivers a pointer verb's events at a canvas point
 * (plan
 * `2026-12-11-ui-bridge-scene-pointer-verb-skips-points-r3f-delivers-elsewhere-first`).
 *
 * The visibility rule passes through three kinds of object: the CPU geometry
 * of an entity declared `gpuDriven`, a surface marked `userData.occludes =
 * false`, and anything that is not a surface (an invisible mesh, a hidden
 * material, a non-mesh). R3F's event system knows none of those rules. In R3F
 * 9 (the peer range is `>=9 <10`), `intersect()` raycasts every object that
 * carries pointer handlers, with its subtree, using a default
 * `THREE.Raycaster` (layer 0, `near` 0, `far` Infinity) and no surface filter;
 * it sorts the hits by distance and bubbles each one up its ancestors, keeping
 * every ancestor that carries handlers. `handleIntersects` then calls, entry
 * by entry, the handler for the event being delivered (`onIntersect`'s
 * `handlers[name]`) until one calls `stopPropagation()`. So a handler on a
 * pass-through object, or on an ancestor of one, runs before the entity
 * behind it sees the event, with `e.object` the pass-through object, and may
 * stop it there.
 *
 * `__r3f` is R3F-internal: it is read here alone, through
 * {@link r3fHandlersOf}, and the unit suite pins that the test renderer fills
 * it, so a change in R3F reds that pin rather than silently disabling the
 * check.
 */
import { Raycaster, type Object3D } from 'three';
import type { GeometryPointerVerb } from '@qontinui/ui-bridge';
import { aimRay, castThrough, isWithin } from './scene-graph';
import type { MeasureContext } from './visibility';

const PRESS = ['onPointerDown', 'onPointerUp'] as const;
const CLICK = [...PRESS, 'onClick'] as const;
const HOVER = ['onPointerOver', 'onPointerEnter', 'onPointerMove'] as const;

/**
 * The R3F handlers each pointer verb's events invoke. Core's click
 * dispatches pointerdown, mousedown, pointerup, mouseup and click, and no
 * pointermove; its hover dispatches pointerover, pointerenter and
 * pointermove. A handler no verb fires (`onPointerMissed`, `onWheel`,
 * `onPointerOut`, `onPointerLeave`) is in none of them.
 */
export const R3F_HANDLERS_BY_VERB: Readonly<Record<GeometryPointerVerb, readonly string[]>> = {
  click: CLICK,
  doubleClick: [...CLICK, 'onDoubleClick'],
  rightClick: [...PRESS, 'onContextMenu'],
  middleClick: PRESS,
  hover: HOVER,
  hoverClick: [...HOVER, ...CLICK],
};

/** The handlers any verb invokes: the set for a read that names no verb. */
const ANY_VERB: readonly string[] = [...new Set(Object.values(R3F_HANDLERS_BY_VERB).flat())];

/** Whether `verb` is one of the pointer verbs. */
export function isPointerVerb(verb: unknown): verb is GeometryPointerVerb {
  return typeof verb === 'string' && Object.hasOwn(R3F_HANDLERS_BY_VERB, verb);
}

/**
 * The R3F handlers on `object` (`__r3f.handlers`, filled from its `on…`
 * props), or `undefined` for an object R3F does not manage. The one read of
 * R3F's internals.
 */
function r3fHandlersOf(object: Object3D): Record<string, unknown> | undefined {
  return (object as { __r3f?: { handlers?: Record<string, unknown> } }).__r3f?.handlers;
}

/**
 * The first of `object` and its ancestors whose R3F handlers include one that
 * `verb`'s events invoke (any verb's, without one), or `null`: the object R3F
 * would call first for a hit on `object`. It reads the handlers by name, not
 * `__r3f.eventCount`, which also counts handlers no pointer verb fires.
 */
export function r3fReceiverFor(object: Object3D, verb?: GeometryPointerVerb): Object3D | null {
  const names = verb ? R3F_HANDLERS_BY_VERB[verb] : ANY_VERB;
  for (let o: Object3D | null = object; o; o = o.parent) {
    const handlers = r3fHandlersOf(o);
    if (handlers && names.some((name) => typeof handlers[name] === 'function')) return o;
  }
  return null;
}

/**
 * Whether any object in `scene` carries an R3F handler that `verb`'s events
 * invoke (any verb's, without one). With none, R3F calls nothing for the verb
 * anywhere in the scene, and no point can be intercepted.
 */
export function sceneHasReceivers(scene: Object3D, verb?: GeometryPointerVerb): boolean {
  const names = verb ? R3F_HANDLERS_BY_VERB[verb] : ANY_VERB;
  let found = false;
  scene.traverse((o) => {
    if (found) return;
    const handlers = r3fHandlersOf(o);
    if (handlers && names.some((name) => typeof handlers[name] === 'function')) found = true;
  });
  return found;
}

/** Who R3F would hand a verb's events to first: the receiver's name, and the name of the object its hit met. */
export interface Interception {
  by: string;
  through: string;
}

/**
 * The raycasters {@link interceptorAt} reuses: `camera` for the entity's own
 * hit (`castThrough` sets its layers and near/far), `r3f` for R3F's cast
 * (left at a raycaster's defaults, which nothing here changes).
 */
export interface InterceptorRays {
  camera: Raycaster;
  r3f: Raycaster;
}

/** How far apart two hit distances may be and still be one distance: floating rounding, relative to the distance. */
const TIE = 1e-9;

/**
 * Whether R3F, delivering `verb` at canvas point (`sx`, `sy`), would call
 * another object's handlers before the entity rooted at `root`.
 *
 * The cast is R3F's own: a raycaster aimed like the camera's (`aimRay`), at
 * its defaults (layer 0, `near` 0, `far` Infinity), over the whole scene with
 * no surface filter. The entity's own hit is the visibility rule's
 * (`castThrough`, on the camera's layers). The hits in front of it are walked
 * nearest first:
 * - a hit with no receiver ({@link r3fReceiverFor}) on its chain is passed
 *   over, whoever's object it met, since R3F calls nothing for it;
 * - a hit with a receiver on the entity's own object (within `root`, not
 *   drawn elsewhere), such as its own invisible hit-area, ends the walk with
 *   no interception: R3F's first call is then made with `e.object` the
 *   entity's own object, as it would be at the entity's surface, even when
 *   the receiver is a shared ancestor;
 * - a hit with a receiver on any other object decides: the entity's own
 *   receiver (within `root` and not drawn elsewhere, such as its own handler
 *   around a nested `gpuDriven` child) is no interception, anyone else's is,
 *   named by that receiver and the hit's object.
 *
 * A tie is counted against the entity: R3F sorts hits by distance alone, so
 * the order of two hits at one distance (to within floating rounding) is its
 * own bookkeeping's, and another object's receiver met there may be called
 * first. So when nothing in front decides, any other object met at the
 * entity's own distance whose receiver is not the entity's own intercepts.
 * With no own hit at all, it answers `null`.
 */
export function interceptorAt(
  ctx: MeasureContext,
  root: Object3D,
  sx: number,
  sy: number,
  verb?: GeometryPointerVerb,
  rays: InterceptorRays = { camera: new Raycaster(), r3f: new Raycaster() }
): Interception | null {
  const own = castThrough(ctx.scene, ctx.camera, ctx.frame, sx, sy, {
    raycaster: rays.camera,
    drawnElsewhere: ctx.drawnElsewhere,
  }).find((hit) => isWithin(hit.object, root));
  if (!own) return null;
  const tie = TIE * Math.max(1, own.distance);
  aimRay(rays.r3f, ctx.camera, ctx.frame, sx, sy);
  for (const hit of rays.r3f.intersectObject(ctx.scene, true)) {
    if (hit.distance > own.distance + tie) break;
    const level = hit.distance >= own.distance - tie;
    const receiver = r3fReceiverFor(hit.object, verb);
    if (!receiver) continue;
    const ownObject = isWithin(hit.object, root) && !ctx.drawnElsewhere(hit.object); // MUTATION-SITE: pointer-interceptor-own-hit
    if (ownObject) {
      if (level) continue;
      return null;
    }
    const receiverWithin = isWithin(receiver, root); // MUTATION-SITE: pointer-interceptor
    const receiverDrawnHere = !ctx.drawnElsewhere(receiver); // MUTATION-SITE: pointer-interceptor-gpu-owned
    if (receiverWithin && receiverDrawnHere) {
      if (level) continue;
      return null;
    }
    return { by: ctx.nameOf(receiver), through: ctx.nameOf(hit.object) };
  }
  return null;
}
