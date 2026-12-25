/**
 * Visibility from raycasts.
 *
 * - Hidden: the object, or an ancestor, has `visible = false`.
 * - Offscreen: the camera frustum misses the entity's world bounds, or its
 *   projection lies wholly outside the canvas.
 * - Sub-pixel: its projection fits inside one CSS pixel.
 * - Offscreen too: the browser viewport is measured (the canvas has a layout)
 *   and the projected rect does not intersect it — a canvas scrolled below the
 *   fold. Its `projectedBounds` are kept: they were measured.
 * - Otherwise a 5 x 5 grid of points (cell centres) is laid over the projected
 *   rect, one ray per point. A ray that misses the entity is not counted,
 *   whatever it hits: the ground behind a box is not an occluder. The first
 *   surface a ray meets in front of the entity occludes it, whatever its
 *   material (a transparent pane too, as in the DOM), unless it or an ancestor
 *   is marked `userData.occludes = false` (`occludes`): a marked surface is
 *   seen through, and the next surface in front decides. Otherwise the point
 *   is visible.
 * - When no grid ray meets the entity (a silhouette thinner than the grid
 *   spacing), rays are cast again through the centroids of its triangles.
 * - When none of those meets it either, the entity is `unmeasured`: nothing was
 *   measured, so nothing is claimed. Core's DOM rule reads an unsampled
 *   element as visible (`core/element-state.ts`); that rule is not copied.
 * - An entity the app declared `gpuDriven` (a shader moves what is drawn, so
 *   the CPU geometry a ray meets is not where it is drawn) is never raycast.
 *   Unless hidden, it reads `unmeasured`, sampled by no ray, with the CPU
 *   geometry's projected bounds where it has them and `inViewport` false:
 *   neither says where it was drawn. Readback is the arbiter of what it drew.
 *   Its CPU geometry is no surface for any other entity's rays either
 *   (`castThrough` drops its hits, by `MeasureContext.drawnElsewhere`): it
 *   occludes nothing, and does not count as the surface of a group it sits in.
 *
 * `inViewport` is true only when the browser viewport was measured and the
 * projected rect intersects it. Without a layout (no canvas rect, no window)
 * it is `false`: an unknown is never reported as in view.
 *
 * In a browser, each visible point is also hit-tested against the DOM, so a
 * panel over the canvas occludes too. Without a layout the entry says
 * `domOcclusion: 'not-measured'`.
 */
import { Matrix4, Raycaster, Vector3, type Camera, type Intersection, type Object3D } from 'three';
import type { DomOcclusion, ScreenRect, SceneVisibility } from '../types';
import { inFrustum, projectBoxToCanvas, projectPoint, toViewport, worldBounds } from './projection';
import {
  castThrough,
  effectivelyVisible,
  isSurface,
  isWithin,
  occludes,
  type CanvasFrame,
} from './scene-graph';
import { isCastWider } from './wide-raycast';

/** Grid points per axis. */
export const GRID = 5;

/** The most triangle centroids the fallback casts through, per entity. */
export const MAX_CENTROIDS = 256;

/**
 * The DOM's answer at a viewport point: clear (the canvas is on top), covered
 * by a named element, or `null` when the point could not be measured.
 */
export type DomProbe = (
  x: number,
  y: number
) => { covered: false } | { covered: true; by: string } | null;

export interface MeasureContext {
  scene: Object3D;
  camera: Camera;
  frame: CanvasFrame;
  /** The name a blocking object is reported by. Never ''. */
  nameOf: (object: Object3D) => string;
  /**
   * Whether `object` is not drawn where the CPU has it: it belongs to an
   * entity declared `gpuDriven`. `castThrough` drops its hits, so it occludes
   * no other entity and is not its own entity's surface either.
   */
  drawnElsewhere: (object: Object3D) => boolean;
  /** The DOM hit-test, or `null` where there is no layout. */
  domProbe: DomProbe | null;
  /**
   * The browser viewport in CSS px, or `null` where it cannot be measured (the
   * canvas has no layout, or there is no window).
   */
  viewport: { width: number; height: number } | null;
}

export interface EntityMeasurement {
  visibility: SceneVisibility;
  /**
   * Viewport CSS px, clipped to the canvas. `null` when `hidden`, `unmeasured`
   * with no box, or `offscreen` outside the frustum or with no rect on the
   * canvas; `offscreen` only by the viewport keeps its bounds. A `gpuDriven`
   * entity's are its CPU geometry's, `null` when that is outside the frustum
   * or has no rect on the canvas.
   */
  projectedBounds: ScreenRect | null;
  occludedBy?: string;
  occludedPct?: number;
  domOcclusion: DomOcclusion;
  /** True only when the viewport was measured and the projected rect intersects it. */
  inViewport: boolean;
  /** Which rays measured it: the grid, the triangle centroids, or none. Not in the snapshot. */
  sampled: 'grid' | 'centroids' | 'none';
}

/**
 * What a ray through one canvas point says about an entity. Where the entity
 * is visible there, `hit` is its own nearest hit, so a caller that needs it
 * (the pointer target's R3F check, `interceptorAt`) does not cast again.
 */
export type PointResult =
  | { kind: 'miss' }
  | { kind: 'visible'; hit: Intersection }
  | { kind: 'blocked'; by: Object3D };

/**
 * What a ray through canvas point (`sx`, `sy`) says about `root`. Shared by
 * the visibility measurement and the pointer target (`pointer-target.ts`), so
 * one occlusion rule answers "can it be seen here?" and "can it be clicked
 * here?". The second question also needs R3F to meet the entity, and R3F casts
 * natively: `nativeOwnHit` counts only a surface of the entity's own that
 * three.js's own cast meets, which under shear can be none where the entity is
 * seen (`./wide-raycast`). What blocks it is found the same way for both.
 */
export function classifyPoint(
  ctx: MeasureContext,
  root: Object3D,
  sx: number,
  sy: number,
  raycaster: Raycaster,
  { nativeOwnHit = false }: { nativeOwnHit?: boolean } = {}
): PointResult {
  const cast = (native: boolean) =>
    castThrough(ctx.scene, ctx.camera, ctx.frame, sx, sy, {
      raycaster,
      drawnElsewhere: ctx.drawnElsewhere,
      native,
    });
  const own = (hit: Intersection) => isWithin(hit.object, root);
  const hits = cast(false);
  let ownHit = hits.find(own);
  // The two casts agree on any other object, so only such a hit needs a second.
  if (nativeOwnHit && ownHit && isCastWider(ownHit.object)) ownHit = cast(true).find(own);
  if (!ownHit) return { kind: 'miss' };
  const otherHit = hits.find((hit) => !isWithin(hit.object, root) && occludes(hit.object));
  const blocked = otherHit !== undefined && otherHit.distance < ownHit.distance; // MUTATION-SITE: occluder-filter
  return blocked && otherHit
    ? { kind: 'blocked', by: otherHit.object }
    : { kind: 'visible', hit: ownHit };
}

/** The grid points (cell centres) over a canvas-relative rect, row by row. */
export function gridPoints(rect: ScreenRect): Array<{ x: number; y: number }> {
  const points: Array<{ x: number; y: number }> = [];
  for (let row = 0; row < GRID; row++) {
    for (let col = 0; col < GRID; col++) {
      points.push({
        x: rect.x + ((col + 0.5) / GRID) * rect.width,
        y: rect.y + ((row + 0.5) / GRID) * rect.height,
      });
    }
  }
  return points;
}

interface CentroidSource {
  isMesh?: boolean;
  isInstancedMesh?: boolean;
  count?: number;
  geometry?: {
    index: { count: number; getX(i: number): number } | null;
    attributes: { position?: { count: number } };
  };
  getVertexPosition?: (index: number, target: Vector3) => Vector3;
  getMatrixAt?: (index: number, target: Matrix4) => void;
  matrixWorld: Matrix4;
}

/**
 * Canvas-relative screen positions of the centroids of `root`'s visible
 * triangles, at most {@link MAX_CENTROIDS}, sampled evenly.
 */
export function centroidPoints(
  ctx: MeasureContext,
  root: Object3D
): Array<{ x: number; y: number }> {
  const centroids: Vector3[] = [];
  const a = new Vector3();
  const b = new Vector3();
  const c = new Vector3();
  root.traverseVisible((object) => {
    // A declared child entity's CPU geometry is not this entity's surface.
    if (!isSurface(object) || ctx.drawnElsewhere(object)) return;
    const mesh = object as unknown as CentroidSource;
    const position = mesh.geometry?.attributes.position;
    if (!mesh.geometry || !position || typeof mesh.getVertexPosition !== 'function') return;
    const index = mesh.geometry.index;
    const vertexCount = index ? index.count : position.count;
    const vertexAt = (i: number) => (index ? index.getX(i) : i);
    const instances = mesh.isInstancedMesh ? (mesh.count ?? 0) : 1;
    const instanceMatrix = new Matrix4();
    for (let inst = 0; inst < instances; inst++) {
      if (mesh.isInstancedMesh) mesh.getMatrixAt?.(inst, instanceMatrix);
      for (let i = 0; i + 2 < vertexCount; i += 3) {
        mesh.getVertexPosition(vertexAt(i), a);
        mesh.getVertexPosition(vertexAt(i + 1), b);
        mesh.getVertexPosition(vertexAt(i + 2), c);
        const centroid = new Vector3().add(a).add(b).add(c).divideScalar(3);
        if (mesh.isInstancedMesh) centroid.applyMatrix4(instanceMatrix);
        centroids.push(centroid.applyMatrix4(mesh.matrixWorld));
      }
    }
  });
  const stride = Math.max(1, Math.ceil(centroids.length / MAX_CENTROIDS));
  const points: Array<{ x: number; y: number }> = [];
  for (let i = 0; i < centroids.length; i += stride) {
    const p = projectPoint(centroids[i], ctx.camera, ctx.frame);
    if (p) points.push(p);
  }
  return points;
}

/** What the app declared about an entity that changes how it is measured. */
export interface MeasureOptions {
  /** A shader moves what is drawn: the entity is not raycast, and reads `unmeasured`. */
  gpuDriven?: boolean;
}

/** Measure one entity, rooted at `root`. */
export function measureEntity(
  ctx: MeasureContext,
  root: Object3D,
  options: MeasureOptions = {}
): EntityMeasurement {
  const notMeasured = {
    domOcclusion: 'not-measured' as const,
    sampled: 'none' as const,
    inViewport: false,
  };
  if (!effectivelyVisible(root)) {
    return { visibility: 'hidden', projectedBounds: null, ...notMeasured };
  }
  // An undeclared entity's bounds leave out geometry owned by a declared child
  // entity (`drawnElsewhere`); its own meshes are never drawn elsewhere. A
  // declared entity keeps all of its CPU geometry's bounds.
  const box = worldBounds(root, options.gpuDriven ? undefined : ctx.drawnElsewhere);
  if (!box) return { visibility: 'unmeasured', projectedBounds: null, ...notMeasured };
  if (options.gpuDriven) {
    // No ray is cast: the CPU geometry is not where the GPU draws it.
    const cpuRect = inFrustum(box, ctx.camera)
      ? projectBoxToCanvas(box, ctx.camera, ctx.frame)
      : null;
    const projectedBounds = cpuRect ? toViewport(cpuRect, ctx.frame) : null;
    return { visibility: 'unmeasured', projectedBounds, ...notMeasured };
  }
  if (!inFrustum(box, ctx.camera)) {
    return { visibility: 'offscreen', projectedBounds: null, ...notMeasured };
  }
  const canvasRect = projectBoxToCanvas(box, ctx.camera, ctx.frame);
  if (!canvasRect) return { visibility: 'offscreen', projectedBounds: null, ...notMeasured };
  const projectedBounds = toViewport(canvasRect, ctx.frame);
  const inViewport = ctx.viewport !== null && intersects(projectedBounds, ctx.viewport);
  if (ctx.viewport !== null && !inViewport) {
    return { visibility: 'offscreen', projectedBounds, ...notMeasured };
  }
  if (canvasRect.width < 1 && canvasRect.height < 1) {
    return { visibility: 'sub-pixel', projectedBounds, ...notMeasured, inViewport };
  }

  const raycaster = new Raycaster();
  const classify = (points: Array<{ x: number; y: number }>) =>
    points.map((p) => ({ point: p, result: classifyPoint(ctx, root, p.x, p.y, raycaster) }));
  let sampled: 'grid' | 'centroids' = 'grid';
  let samples = classify(gridPoints(canvasRect)).filter((s) => s.result.kind !== 'miss');
  if (samples.length === 0) {
    sampled = 'centroids';
    samples = classify(centroidPoints(ctx, root)).filter((s) => s.result.kind !== 'miss');
  }
  if (samples.length === 0) {
    return { visibility: 'unmeasured', projectedBounds, ...notMeasured, inViewport };
  }

  const blockers = new Map<string, number>();
  let visibleCount = 0;
  let domTested = 0;
  for (const { point, result } of samples) {
    if (result.kind === 'blocked') {
      const name = ctx.nameOf(result.by);
      blockers.set(name, (blockers.get(name) ?? 0) + 1);
      continue;
    }
    const dom = ctx.domProbe?.(point.x + ctx.frame.left, point.y + ctx.frame.top) ?? null;
    if (dom !== null) domTested++;
    if (dom?.covered) {
      blockers.set(dom.by, (blockers.get(dom.by) ?? 0) + 1);
      continue;
    }
    visibleCount++;
  }
  const domOcclusion: DomOcclusion = domTested > 0 ? 'measured' : 'not-measured';
  const counted = samples.length;
  const blocked = counted - visibleCount;
  if (blocked === 0) {
    return { visibility: 'visible', projectedBounds, domOcclusion, sampled, inViewport };
  }

  let occludedBy = '';
  let most = 0;
  for (const [name, count] of blockers) {
    if (count > most) {
      most = count;
      occludedBy = name;
    }
  }
  if (visibleCount === 0) {
    return {
      visibility: 'occluded',
      projectedBounds,
      occludedBy,
      occludedPct: 100,
      domOcclusion,
      sampled,
      inViewport,
    };
  }
  // Partial cover stays visible. Clamped to 1..99 so a partly covered entity
  // never rounds to "fully covered" or "not covered".
  const occludedPct = Math.min(99, Math.max(1, Math.round((blocked / counted) * 100)));
  return {
    visibility: 'visible',
    projectedBounds,
    occludedBy,
    occludedPct,
    domOcclusion,
    sampled,
    inViewport,
  };
}

/** Whether a viewport rect has any area inside a `width` x `height` viewport at the origin. */
function intersects(rect: ScreenRect, viewport: { width: number; height: number }): boolean {
  return (
    rect.x < viewport.width &&
    rect.x + rect.width > 0 &&
    rect.y < viewport.height &&
    rect.y + rect.height > 0
  );
}
