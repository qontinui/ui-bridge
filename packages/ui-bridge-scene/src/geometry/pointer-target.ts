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
 *   there and no opaque surface is nearer, so an entity that reads `visible`
 *   is clickable at a visible point;
 * - the DOM probe: no page element covers the point. A dispatched event
 *   reaches the canvas under an HTML overlay where a user's click would not,
 *   so a covered point is skipped. Where the DOM cannot be probed (no
 *   `document`, a canvas with no layout) or the probe answers nothing at a
 *   point, that point is `dom: 'not-measured'`, never clear.
 *
 * The refusals are read from the entity's measurement first, and nothing is
 * dispatched on any of them: `entity_hidden`, `entity_offscreen`,
 * `entity_sub_pixel`, `entity_unmeasured`, and `entity_occluded` when no
 * candidate passes, with `by` naming what covers the centre (the nearest 3D
 * blocker, else the covering DOM element).
 */
import { Raycaster, type Object3D } from 'three';
import { SceneActionRefusal } from '../registry/refusal';
import type { SceneComponentAction } from '../registry/runtimes';
import type { ScreenRect } from '../types';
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
 * refusal. `measurement` is the entity's current reading in `ctx`.
 */
export function pointerTargetFor(
  ctx: MeasureContext,
  root: Object3D,
  measurement: EntityMeasurement,
  entityId: string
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
  /** What covers the centre: a 3D blocker, else a DOM element; the first one found. */
  let centreBy: string | undefined;
  for (const candidate of candidates(ctx, root, rect, measurement)) {
    const { x, y } = candidate.point;
    const result = classifyPoint(ctx, root, x, y, raycaster);
    if (result.kind === 'blocked') {
      if (candidate.sample === 'centre') centreBy = ctx.nameOf(result.by);
      continue;
    }
    if (result.kind === 'miss') continue;
    const client = { x: x + ctx.frame.left, y: y + ctx.frame.top };
    const dom = ctx.domProbe?.(client.x, client.y) ?? null;
    if (dom?.covered) {
      if (candidate.sample === 'centre') centreBy = dom.by;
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
  const by = centreBy ?? measurement.occludedBy ?? 'unknown';
  return refuse(
    'entity_occluded',
    `no point on entity "${entityId}" is both its own visible surface and uncovered by the page (covered by ${by})`,
    { ...base, by }
  );
}

/** What the read action needs from its runtime. */
export interface PointerTargetActionDeps {
  /** Entity `id`'s pointer target now, or why there is none; `null` when no such entity is registered. */
  locate: (
    id: string
  ) => { ok: true; target: ScenePointerTarget } | { ok: false; refusal: PointerRefusal } | null;
}

/**
 * The read action `pointerTarget({ entityId })`: the point an entity's
 * pointer verb would land on, for a trusted-input vehicle such as Playwright's
 * `page.mouse` (click at its `client` point). The same rule as the pointer
 * verbs; it dispatches nothing, so it never marks a pending frame. Refuses as
 * the verbs do, plus `entity_not_found`.
 */
export function pointerTargetActions(deps: PointerTargetActionDeps): SceneComponentAction[] {
  return [
    {
      id: 'pointerTarget',
      label: 'Pointer target',
      description:
        "Where a pointer verb on the entity lands: { canvas, client, frame, sample, index, dom }. `client` is the viewport CSS-pixel point a trusted click (Playwright's page.mouse) goes to. Refused as entity_hidden, entity_offscreen, entity_sub_pixel, entity_unmeasured, entity_occluded (with `by`) or entity_not_found.",
      effect: 'read',
      paramSchema: {
        type: 'object',
        properties: { entityId: { type: 'string' } },
        required: ['entityId'],
        additionalProperties: false,
      },
      handler: (params) => {
        const entityId = (params as { entityId?: unknown } | undefined)?.entityId;
        if (typeof entityId !== 'string') {
          throw new SceneActionRefusal('invalid_params', '"entityId" must be a string', {
            param: 'entityId',
          });
        }
        const found = deps.locate(entityId);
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
