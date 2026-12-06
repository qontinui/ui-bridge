/**
 * Where an entity's projected bounds fall in the readback's render target.
 *
 * `projectedBounds` is in viewport CSS pixels. The render target is the
 * drawing buffer: the canvas's CSS size times its `dpr`, origin at the top-left
 * corner. So the region is the bounds taken relative to the canvas and
 * multiplied by the `dpr`, widened outward to whole pixels (a partly covered
 * pixel is in) and clipped to the target.
 */
import type { SceneReadbackRegion, ScreenRect } from '../types';

/** A coordinate this close to a whole pixel is that pixel: float noise never widens a region. */
const SNAP = 1e-6;

const down = (v: number) => Math.floor(v + SNAP);
const up = (v: number) => Math.ceil(v - SNAP);

/**
 * The render-target region of `bounds`, or `null` when no whole pixel of the
 * target lies inside it.
 */
export function targetRegion(
  bounds: ScreenRect,
  canvas: { left: number; top: number },
  dpr: number,
  target: { width: number; height: number }
): SceneReadbackRegion | null {
  if (!(dpr > 0)) return null;
  const x0 = Math.max(0, down((bounds.x - canvas.left) * dpr));
  const y0 = Math.max(0, down((bounds.y - canvas.top) * dpr));
  const x1 = Math.min(target.width, up((bounds.x + bounds.width - canvas.left) * dpr));
  const y1 = Math.min(target.height, up((bounds.y + bounds.height - canvas.top) * dpr));
  if (!(x1 > x0 && y1 > y0)) return null;
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}
