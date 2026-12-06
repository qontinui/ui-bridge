/**
 * Where an entity's projected bounds fall in the readback's render target.
 *
 * `projectedBounds` is in viewport CSS pixels. The render target is the
 * drawing buffer, origin at the top-left corner, and the scene fills it as it
 * fills the canvas: a CSS x maps to x times the buffer's width over the
 * canvas's CSS width, and a y likewise by the heights ({@link bufferScale}).
 * That scale is read off the buffer itself, never taken from the framework's
 * reported dpr, which an app that sets its renderer's pixel ratio itself
 * leaves stale. So the region is the bounds taken relative to the canvas and
 * multiplied by that scale, widened outward to whole pixels (a partly covered
 * pixel is in) and clipped to the target.
 */
import type { SceneReadbackRegion, ScreenRect } from '../types';

/** A coordinate this close to a whole pixel is that pixel: float noise never widens a region. */
const SNAP = 1e-6;

const down = (v: number) => Math.floor(v + SNAP);
const up = (v: number) => Math.ceil(v - SNAP);

/** Device pixels of the drawing buffer per CSS pixel of the canvas, on each axis. */
export interface BufferScale {
  x: number;
  y: number;
}

/**
 * The drawing buffer's device pixels per CSS pixel of the canvas, on each
 * axis, or `null` when no one pixel ratio sizes this buffer from this CSS
 * size (or either size has no pixels).
 *
 * three.js sizes the buffer `floor(css x ratio)` on each axis, so a ratio
 * `p` gives `buffer` iff `p` lies in `[b / c, (b + 1) / c)` on both axes, and
 * the two ratios read off the buffer can differ by that flooring alone. A
 * buffer for which no such `p` exists was not sized from this canvas at one
 * pixel ratio (a canvas resized since, or a renderer sized apart from it).
 */
export function bufferScale(
  canvas: { width: number; height: number },
  buffer: { width: number; height: number }
): BufferScale | null {
  if (!(canvas.width > 0 && canvas.height > 0 && buffer.width > 0 && buffer.height > 0)) {
    return null;
  }
  const lowest = Math.max(buffer.width / canvas.width, buffer.height / canvas.height);
  const highest = Math.min((buffer.width + 1) / canvas.width, (buffer.height + 1) / canvas.height);
  if (!(lowest < highest)) return null;
  return { x: buffer.width / canvas.width, y: buffer.height / canvas.height };
}

/**
 * The render-target region of `bounds`: their left and top edges rounded down
 * to whole pixels and their right and bottom edges rounded up, so a partly
 * covered pixel is in, then clipped to the target. Before rounding, an edge
 * within {@link SNAP} device px of a pixel edge is moved onto it when that
 * shrinks the region, so float noise never widens one: a sliver inside one
 * pixel is that pixel, unless it lies within {@link SNAP} of one of that
 * pixel's edges. `null` when no pixel is left: no part of the bounds lies
 * inside the target, or the part that does lies, on either axis, within
 * {@link SNAP} of one line along pixel edges; or `scale` is not a positive
 * number on both axes.
 */
export function targetRegion(
  bounds: ScreenRect,
  canvas: { left: number; top: number },
  scale: BufferScale,
  target: { width: number; height: number }
): SceneReadbackRegion | null {
  if (!(scale.x > 0 && scale.y > 0)) return null;
  const x0 = Math.max(0, down((bounds.x - canvas.left) * scale.x));
  const y0 = Math.max(0, down((bounds.y - canvas.top) * scale.y));
  const x1 = Math.min(target.width, up((bounds.x + bounds.width - canvas.left) * scale.x));
  const y1 = Math.min(target.height, up((bounds.y + bounds.height - canvas.top) * scale.y));
  if (!(x1 > x0 && y1 > y0)) return null;
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}
