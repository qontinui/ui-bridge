/**
 * Where a pointer verb on an entity lands (plan
 * `2026-12-06-game-bridge-followups-scene-adapter` D5).
 *
 * The candidates, in order:
 * 1. the centre of the entity's projected bounds;
 * 2. the visibility grid's 25 cell centres (`gridPoints`), nearest the centre
 *    first;
 * 3. for an entity measured by its triangle centroids, those centroids.
 *
 * A candidate is taken when it passes two checks:
 * - the visibility rule (`classifyPoint`): the entity's own surface is hit
 *   there and no occluding surface is nearer, so an entity that reads
 *   `visible` is clickable at a visible point. A transparent surface occludes
 *   too, unless it or an ancestor is marked `userData.occludes = false`
 *   (`occludes`, in `./scene-graph`): a click passes through a marked
 *   surface as the snapshot's rays do. The entity's own surface must be one
 *   three.js's own cast meets, since R3F delivers by that cast. It drops part
 *   of a mesh under shear, which the snapshot's rays do not
 *   (`./wide-raycast`), so there an entity can read `visible` and have no
 *   point to click;
 * - the DOM probe: no page element covers the point. A dispatched event
 *   reaches the canvas under an HTML overlay where a user's click would not,
 *   so a covered point is skipped. Where the DOM cannot be probed (no
 *   `document`, a canvas with no layout) or the probe answers nothing at a
 *   point, that point is `dom: 'not-measured'`, never clear.
 *
 * The visibility rule must also hold where a click at the point is read:
 * at the whole client pixel up and left of it, since the recorder reads the
 * click's `clientX` and `clientY` and a browser may floor them (Chromium
 * does); and at the nearest whole canvas pixel, since R3F raycasts at the
 * click's `offsetX` and `offsetY`, which Chromium rounds. The DOM is probed
 * at the point alone: a dispatched event is not hit-tested, and a trusted
 * click is hit-tested at the fractional point.
 *
 * R3F must also hand the verb's events to the entity first at every read
 * (`./r3f-delivery`). The visibility rule passes through the CPU geometry of
 * an entity declared `gpuDriven`, a surface marked `occludes = false`, and
 * anything that is not a surface (an invisible mesh); R3F's own raycast meets
 * them all, and calls the handlers of each hit and its ancestors, nearest
 * first, with `e.object` the object hit. So a candidate is skipped where,
 * before R3F's ray meets an object of the entity's own that it calls a
 * handler for, it meets another object whose first handler the verb's events invoke (`onClick`,
 * `onPointerDown` …; for a hover `onPointerOver` …; with no verb, any of them)
 * is not the entity's own: a shared ancestor, such as a `<group onClick>`
 * around the whole world, counts, since R3F calls it with `e.object` the
 * object in front. The entity's own handler, around a nested `gpuDriven`
 * child, does not, and nor does a handler R3F calls through the entity's own
 * object (its own invisible hit-area, say), since R3F then calls it with
 * `e.object` the entity's own. An own object whose chain carries no handler
 * the verb fires is passed over: R3F calls nothing for it.
 * Another object's handler met at the entity's own distance counts too: R3F's
 * order at a tie is not the bridge's to know. R3F's cast is modelled at its
 * defaults (layer 0, `near` 0, `far` Infinity), and an object whose `raycast`
 * answers nothing is never met.
 *
 * Every point here, the client point included, takes the canvas's top-left as
 * `getBoundingClientRect` gives it, its border box. A canvas draws inside its
 * CSS border and padding, so on a canvas with either every point is off what
 * is drawn there by that inset; and R3F measures `offsetX` and `offsetY` from
 * the padding edge, so a border alone also puts R3F's read off the rounded one
 * by the border's width.
 *
 * The refusals are read from the entity's measurement first, and nothing is
 * dispatched on any of them: `entity_hidden`, `entity_offscreen`,
 * `entity_sub_pixel`, `entity_unmeasured`; and, when no candidate passes,
 * `entity_occluded` with `by` naming what covers it (what covers the centre
 * or a pixel a click there is read at, else the measurement's occluder, else
 * the first thing found covering any candidate: the nearest 3D blocker, else
 * the covering DOM element; else a surface over the entity at a read after a
 * candidate's first miss), or `entity_unclickable` when nothing was found
 * covering any candidate at any pixel a click there is read at, every one
 * failing because such a pixel misses the entity, with `dom: 'not-measured'`
 * when the page could not be probed at a candidate that showed the entity.
 * Between the two, when nothing was found covering any candidate and R3F
 * would hand the events to another object first at some, `entity_intercepted`,
 * with `by` naming that object (the centre's, else the first found) and
 * `through` the object its hit met.
 */
import { Raycaster, type Intersection, type Object3D } from 'three';
import type { GeometryPointerVerb } from '@qontinui/ui-bridge';
import { SceneActionRefusal } from '../registry/refusal';
import type { SceneComponentAction } from '../registry/runtimes';
import type { ScreenRect } from '../types';
import {
  R3F_HANDLERS_BY_VERB,
  interceptorAt,
  isPointerVerb,
  sceneHasReceivers,
  type Interception,
} from './r3f-delivery';
import {
  centroidPoints,
  classifyPoint,
  gridPoints,
  type EntityMeasurement,
  type MeasureContext,
} from './visibility';

/**
 * Where a pointer verb on an entity lands: the point, how it was chosen, and
 * what the DOM said there. The read action `pointerTarget({ entityId })`
 * answers it, and an entity row's pointer verb reports it as the response's
 * `pointerTarget.detail`.
 */
export interface ScenePointerTarget {
  /** The point in CSS px from the canvas's top-left. */
  canvas: { x: number; y: number };
  /**
   * The point in viewport CSS px (`clientX` / `clientY`): what a trusted-input
   * vehicle such as Playwright's `page.mouse` clicks at.
   */
  client: { x: number; y: number };
  /** The scene's frame counter when the point was chosen. */
  frame: number;
  /** Which candidate won: the bounds' centre, a grid point, or a triangle centroid. */
  sample: 'centre' | 'grid' | 'centroid';
  /**
   * The winning candidate's index: 0 for the centre; the grid cell, row by
   * row (0-24), for a grid point; the centroid's place in the sampled list.
   */
  index: number;
  /** `clear` when the DOM was probed and nothing covered the point; `not-measured` when it could not be probed. */
  dom: 'clear' | 'not-measured';
}

/** Why no point was chosen: a {@link SceneActionRefusal}'s code, message and fields. */
export interface PointerRefusal {
  code: string;
  message: string;
  fields: Record<string, unknown>;
}

/** The point an entity's pointer verb lands on, without `frame` (the runtime stamps it), or why there is none. */
export type PointerTargetResult =
  | { ok: true; target: Omit<ScenePointerTarget, 'frame'> }
  | { ok: false; refusal: PointerRefusal };

interface Candidate {
  point: { x: number; y: number };
  sample: ScenePointerTarget['sample'];
  index: number;
}

/** The candidates in order: centre, the grid nearest the centre first, then centroids. */
function candidates(
  ctx: MeasureContext,
  root: Object3D,
  rect: ScreenRect,
  measurement: EntityMeasurement
): Candidate[] {
  const centre = { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
  const distance = (p: { x: number; y: number }) => Math.hypot(p.x - centre.x, p.y - centre.y);
  // A stable sort: cells at the same distance keep row-by-row order.
  const grid = gridPoints(rect)
    .map((point, index) => ({ point, sample: 'grid' as const, index }))
    .sort((a, b) => distance(a.point) - distance(b.point));
  const out: Candidate[] = [{ point: centre, sample: 'centre', index: 0 }, ...grid];
  if (measurement.sampled === 'centroids') {
    centroidPoints(ctx, root).forEach((point, index) =>
      out.push({ point, sample: 'centroid', index })
    );
  }
  return out;
}

function refuse(
  code: string,
  message: string,
  fields: Record<string, unknown>
): PointerTargetResult {
  return { ok: false, refusal: { code, message, fields } };
}

/**
 * The point a pointer verb on entity `entityId` (rooted at `root`) lands on,
 * or why it cannot land: {@link ScenePointerTarget} without its `frame`, or a
 * refusal. `measurement` is the entity's current reading in `ctx`. `verb`
 * names which R3F handlers can take the event first (`./r3f-delivery`); with
 * none, a handler any verb invokes counts.
 */
export function pointerTargetFor(
  ctx: MeasureContext,
  root: Object3D,
  measurement: EntityMeasurement,
  entityId: string,
  verb?: GeometryPointerVerb
): PointerTargetResult {
  const { visibility, projectedBounds } = measurement;
  const base = { entityId, visibility };
  switch (visibility) {
    case 'hidden':
      return refuse('entity_hidden', `entity "${entityId}" is hidden`, base);
    case 'offscreen':
      return refuse('entity_offscreen', `entity "${entityId}" is not on screen`, base);
    case 'sub-pixel':
      return refuse(
        'entity_sub_pixel',
        `entity "${entityId}" is smaller than one CSS pixel on screen`,
        base
      );
    case 'unmeasured':
      return refuse(
        'entity_unmeasured',
        `entity "${entityId}" could not be measured, so no point on it is known`,
        base
      );
  }
  // `visible` and `occluded` both carry bounds; the guard is for the type.
  if (!projectedBounds) {
    return refuse('entity_unmeasured', `entity "${entityId}" has no projected bounds`, base);
  }

  const rect: ScreenRect = {
    x: projectedBounds.x - ctx.frame.left,
    y: projectedBounds.y - ctx.frame.top,
    width: projectedBounds.width,
    height: projectedBounds.height,
  };
  const raycaster = new Raycaster();
  // R3F's cast, only where something in the scene carries a handler the verb
  // fires: with none, R3F calls nothing anywhere.
  const r3f: Raycaster | null = sceneHasReceivers(ctx.scene, verb) ? new Raycaster() : null;
  /** What covers the centre, or a pixel a click there is read at: a 3D blocker, else a DOM element; the first one found. */
  let centreBy: string | undefined;
  /** What covers the first candidate found covered, centre or not. */
  let firstBy: string | undefined;
  /** The reads after the failing one of each candidate whose failing read missed the entity, in candidate order. */
  const unread: { x: number; y: number }[][] = [];
  /** Whether a failing candidate showed the entity at its point while the page could not be probed there. */
  let pageUnmeasured = false;
  /** Who R3F would hand the centre's events to first, at a pixel a click there is read at. */
  let centreIntercept: Interception | undefined;
  /** Who R3F would hand the events to first at the first candidate found intercepted, centre or not. */
  let firstIntercept: Interception | undefined;
  /**
   * The visibility rule at canvas point `c`: `null` when the entity's own
   * surface is hit there first, else what covers it, if anything. Where it is
   * `null`, the entity's own hit is pushed onto `ownHits`, when given, so the
   * R3F check at that read reuses it rather than casting again.
   */
  const blocked = (c: { x: number; y: number }, ownHits?: Intersection[]) => {
    const result = classifyPoint(ctx, root, c.x, c.y, raycaster, { nativeOwnHit: true });
    if (result.kind === 'visible') {
      ownHits?.push(result.hit);
      return null;
    }
    return { by: result.kind === 'blocked' ? ctx.nameOf(result.by) : undefined };
  };
  for (const candidate of candidates(ctx, root, rect, measurement)) {
    const { x, y } = candidate.point;
    const client = { x: x + ctx.frame.left, y: y + ctx.frame.top };
    // A click dispatched at this point is read at other points nearby, each
    // of which must show the entity too: the recorder reads its clientX and
    // clientY, which a browser may floor to the whole pixel up and left
    // (Chromium does); and R3F raycasts at its offsetX and offsetY, which
    // Chromium rounds, so at the nearest whole canvas pixel.
    const reads = [
      { x, y },
      { x: Math.floor(client.x) - ctx.frame.left, y: Math.floor(client.y) - ctx.frame.top },
      { x: Math.round(x), y: Math.round(y) },
    ].filter((c, k, all) => all.findIndex((o) => o.x === c.x && o.y === c.y) === k);
    /** The entity's own hit at each read, in read order, while every read so far shows it. */
    const ownHits: Intersection[] = [];
    const atPoint = blocked(reads[0]!, ownHits);
    // The page is probed at the point alone: a dispatched event is not
    // hit-tested, and a trusted click is hit-tested at the fractional point.
    const dom = atPoint ? null : (ctx.domProbe?.(client.x, client.y) ?? null);
    let failed = atPoint ?? (dom?.covered ? { by: dom.by } : null);
    let next = 1;
    while (!failed && next < reads.length) failed = blocked(reads[next++]!, ownHits);
    if (failed) {
      if (!atPoint && dom === null) pageUnmeasured = true;
      if (candidate.sample === 'centre' && failed.by !== undefined) centreBy = failed.by;
      firstBy ??= failed.by;
      if (failed.by === undefined) unread.push(reads.slice(next));
      continue;
    }
    // The point shows the entity at every read; R3F raycasts a click at
    // these reads too, and must hand its events to the entity first there.
    let intercepted: Interception | null = null;
    // Every read was found visible, each pushing its own hit, in read order.
    if (r3f && ownHits.length !== reads.length) {
      throw new Error(
        'pointerTargetFor: an own hit is missing for a read the visibility rule passed'
      );
    }
    for (let k = 0; r3f && !intercepted && k < reads.length; k++) {
      const read = reads[k]!;
      intercepted = interceptorAt(ctx, root, ownHits[k]!, read.x, read.y, verb, r3f);
    }
    if (intercepted) {
      if (candidate.sample === 'centre') centreIntercept = intercepted;
      firstIntercept ??= intercepted;
      continue;
    }
    return {
      ok: true,
      target: {
        canvas: { x, y },
        client,
        sample: candidate.sample,
        index: candidate.index,
        dom: dom === null ? 'not-measured' : 'clear',
      },
    };
  }
  let by = centreBy ?? measurement.occludedBy ?? firstBy;
  // A miss at one read says nothing of the reads after it. Only when nothing
  // else was found covering the entity, look on through them, so that a
  // candidate a surface covers at a later read is refused as covered, not as
  // unclickable; what is found there is named last of all, since moving it
  // would not make that candidate clickable. The page is not probed there:
  // where the point misses the entity, nothing in the page there covers it.
  for (const rest of unread) {
    for (const c of rest) {
      by ??= blocked(c)?.by;
    }
  }
  if (by === undefined) {
    // Nothing covers the entity, but R3F would hand the events at each point
    // that shows it to another object's handlers first.
    const intercept = centreIntercept ?? firstIntercept;
    if (intercept) {
      return refuse(
        'entity_intercepted',
        `at every point on entity "${entityId}" that shows its own surface, React Three Fiber would hand ${verb ? `a ${verb}'s` : "a pointer verb's"} events to another object's handlers first (${intercept.by}, through ${intercept.through})`,
        { ...base, by: intercept.by, through: intercept.through }
      );
    }
    return refuse(
      'entity_unclickable',
      `no point on entity "${entityId}" shows its own surface to React Three Fiber's raycast at every pixel a click there is read at, and nothing was found covering it`,
      pageUnmeasured ? { ...base, dom: 'not-measured' } : base
    );
  }
  return refuse(
    'entity_occluded',
    `no point on entity "${entityId}" is both its own visible surface and uncovered by the page (covered by ${by})`,
    { ...base, by }
  );
}

/** What the read action needs from its runtime. */
export interface PointerTargetActionDeps {
  /**
   * Entity `id`'s pointer target for `verb` (any verb, when absent) now, or
   * why there is none; `null` when no such entity is registered.
   */
  locate: (
    id: string,
    verb?: GeometryPointerVerb
  ) => { ok: true; target: ScenePointerTarget } | { ok: false; refusal: PointerRefusal } | null;
}

/**
 * The read action `pointerTarget({ entityId, verb? })`: the point an entity's
 * pointer verb would land on, for a trusted-input vehicle such as Playwright's
 * `page.mouse` (click at its `client` point). The same rule as the pointer
 * verbs, for `verb` when given and for any verb's R3F handlers when not; it
 * dispatches nothing, so it never marks a pending frame. Refuses as the verbs
 * do, plus `entity_not_found`, and `invalid_params` for an unknown verb.
 */
export function pointerTargetActions(deps: PointerTargetActionDeps): SceneComponentAction[] {
  return [
    {
      id: 'pointerTarget',
      label: 'Pointer target',
      description:
        "Where a pointer verb on the entity lands: { canvas, client, frame, sample, index, dom }. `client` is the viewport CSS-pixel point a trusted click (Playwright's page.mouse) goes to. Refused as entity_hidden, entity_offscreen, entity_sub_pixel, entity_unmeasured, entity_occluded (with `by`), entity_intercepted (with `by` and `through`: React Three Fiber would hand the events to another object's handlers first at every point that shows the entity), entity_unclickable or entity_not_found. `verb` (one of the pointer verbs) names whose R3F handlers count; without it, any verb's do.",
      effect: 'read',
      paramSchema: {
        type: 'object',
        properties: {
          entityId: { type: 'string' },
          verb: { type: 'string', enum: Object.keys(R3F_HANDLERS_BY_VERB) },
        },
        required: ['entityId'],
        additionalProperties: false,
      },
      handler: (params) => {
        const { entityId, verb } = (params ?? {}) as { entityId?: unknown; verb?: unknown };
        if (typeof entityId !== 'string') {
          throw new SceneActionRefusal('invalid_params', '"entityId" must be a string', {
            param: 'entityId',
          });
        }
        if (verb !== undefined && !isPointerVerb(verb)) {
          throw new SceneActionRefusal(
            'invalid_params',
            `"verb" must be one of ${Object.keys(R3F_HANDLERS_BY_VERB).join(', ')}`,
            { param: 'verb' }
          );
        }
        const found = deps.locate(entityId, verb);
        if (found === null) {
          throw new SceneActionRefusal(
            'entity_not_found',
            `no entity "${entityId}" in this scene`,
            {
              entityId,
            }
          );
        }
        if (!found.ok) {
          throw new SceneActionRefusal(
            found.refusal.code,
            found.refusal.message,
            found.refusal.fields
          );
        }
        return found.target;
      },
    },
  ];
}
