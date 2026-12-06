/**
 * The readback region (`region.ts`): an entity's projected bounds, taken
 * relative to the canvas, times the dpr, widened to whole pixels and clipped
 * to the render target.
 */
import { describe, expect, it } from 'vitest';
import { targetRegion } from './region';

const TARGET = { width: 1280, height: 800 };
const CANVAS = { left: 24, top: 16 };

describe('targetRegion', () => {
  it('takes the bounds relative to the canvas and scales them by the dpr', () => {
    expect(targetRegion({ x: 34, y: 26, width: 10, height: 5 }, CANVAS, 2, TARGET)).toEqual({
      x: 20,
      y: 20,
      width: 20,
      height: 10,
    });
  });

  it('widens a fractional edge outward to the whole pixel it touches', () => {
    // Left 0.3 css px -> 0.6 device px -> pixel 0; right 1.4 -> 2.8 -> 3.
    expect(targetRegion({ x: 24.3, y: 16, width: 1.1, height: 1 }, CANVAS, 2, TARGET)).toEqual({
      x: 0,
      y: 0,
      width: 3,
      height: 2,
    });
  });

  it('does not widen an edge that float noise put a hair off a whole pixel', () => {
    const noise = 1e-9;
    expect(
      targetRegion(
        { x: 34 - noise, y: 26 + noise, width: 10 + 2 * noise, height: 5 - 2 * noise },
        CANVAS,
        2,
        TARGET
      )
    ).toEqual({ x: 20, y: 20, width: 20, height: 10 });
  });

  it('clips to the target', () => {
    expect(targetRegion({ x: 0, y: 400, width: 700, height: 100 }, CANVAS, 2, TARGET)).toEqual({
      x: 0,
      y: 768,
      width: 1280,
      height: 32,
    });
  });

  it('answers null when no whole pixel of the target lies inside the bounds', () => {
    expect(targetRegion({ x: 700, y: 20, width: 10, height: 10 }, CANVAS, 2, TARGET)).toBeNull();
    expect(targetRegion({ x: 30, y: 20, width: 0, height: 10 }, CANVAS, 2, TARGET)).toBeNull();
  });

  it('answers null for a dpr that is not a positive number', () => {
    const bounds = { x: 34, y: 26, width: 10, height: 5 };
    expect(targetRegion(bounds, CANVAS, 0, TARGET)).toBeNull();
    expect(targetRegion(bounds, CANVAS, Number.NaN, TARGET)).toBeNull();
  });
});
