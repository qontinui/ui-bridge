/**
 * The readback region (`region.ts`): an entity's projected bounds, taken
 * relative to the canvas, times the drawing buffer's own device pixels per CSS
 * pixel on each axis, widened to whole pixels and clipped to the render target;
 * and that scale, read off the buffer, refused when no one pixel ratio gives it.
 */
import { describe, expect, it } from 'vitest';
import { bufferScale, targetRegion } from './region';

const TARGET = { width: 1280, height: 800 };
const CANVAS = { left: 24, top: 16 };
const TWICE = { x: 2, y: 2 };

describe('targetRegion', () => {
  it('takes the bounds relative to the canvas and scales them by the buffer scale', () => {
    expect(targetRegion({ x: 34, y: 26, width: 10, height: 5 }, CANVAS, TWICE, TARGET)).toEqual({
      x: 20,
      y: 20,
      width: 20,
      height: 10,
    });
  });

  it('scales each axis by its own scale', () => {
    expect(
      targetRegion({ x: 34, y: 26, width: 10, height: 5 }, CANVAS, { x: 2, y: 1.5 }, TARGET)
    ).toEqual({ x: 20, y: 15, width: 20, height: 8 });
  });

  it('widens a fractional edge outward to the whole pixel it touches', () => {
    // Left 0.3 css px -> 0.6 device px -> pixel 0; right 1.4 -> 2.8 -> 3.
    expect(targetRegion({ x: 24.3, y: 16, width: 1.1, height: 1 }, CANVAS, TWICE, TARGET)).toEqual({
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
        TWICE,
        TARGET
      )
    ).toEqual({ x: 20, y: 20, width: 20, height: 10 });
  });

  it('clips to the target', () => {
    expect(targetRegion({ x: 0, y: 400, width: 700, height: 100 }, CANVAS, TWICE, TARGET)).toEqual({
      x: 0,
      y: 768,
      width: 1280,
      height: 32,
    });
  });

  it('widens a sliver inside one pixel to that pixel', () => {
    // 0.2 x 0.2 css px -> device 0.2..0.6 on each axis: inside pixel (0, 0).
    expect(
      targetRegion({ x: 24.1, y: 16.1, width: 0.2, height: 0.2 }, CANVAS, TWICE, TARGET)
    ).toEqual({ x: 0, y: 0, width: 1, height: 1 });
    // No width, at device x 0.5: inside pixel column 0, so one pixel wide.
    expect(targetRegion({ x: 24.25, y: 16, width: 0, height: 1 }, CANVAS, TWICE, TARGET)).toEqual({
      x: 0,
      y: 0,
      width: 1,
      height: 2,
    });
  });

  it('answers null when the bounds overlap no pixel: wholly outside the target, or a line along pixel edges', () => {
    expect(
      targetRegion({ x: 700, y: 20, width: 10, height: 10 }, CANVAS, TWICE, TARGET)
    ).toBeNull();
    expect(targetRegion({ x: 30, y: 20, width: 0, height: 10 }, CANVAS, TWICE, TARGET)).toBeNull();
  });

  it('moves an edge within 1e-6 device px of a pixel edge onto it, never outward', () => {
    // Device x is (css x - 24) * 2. A sliver at device x 0.9999995..0.9999999,
    // inside pixel 0, lies within 1e-6 of its right edge: no pixel.
    expect(
      targetRegion({ x: 24.49999975, y: 16, width: 0.0000002, height: 1 }, CANVAS, TWICE, TARGET)
    ).toBeNull();
    // So does one at device x 0.0000001..0.0000005, within 1e-6 of its left edge.
    expect(
      targetRegion({ x: 24.00000005, y: 16, width: 0.0000002, height: 1 }, CANVAS, TWICE, TARGET)
    ).toBeNull();
    // Bounds from device x 0.9999995 to 3 cover pixel 0 by 5e-7 only: it is out.
    expect(
      targetRegion({ x: 24.49999975, y: 16, width: 1.00000025, height: 1 }, CANVAS, TWICE, TARGET)
    ).toEqual({ x: 1, y: 0, width: 2, height: 2 });
  });

  it('answers null for a scale that is not a positive number', () => {
    const bounds = { x: 34, y: 26, width: 10, height: 5 };
    expect(targetRegion(bounds, CANVAS, { x: 0, y: 2 }, TARGET)).toBeNull();
    expect(targetRegion(bounds, CANVAS, { x: 2, y: Number.NaN }, TARGET)).toBeNull();
  });
});

describe('bufferScale', () => {
  it("reads the scale off the buffer: an app's own pixel ratio, whatever the framework reports", () => {
    expect(bufferScale({ width: 640, height: 400 }, TARGET)).toEqual(TWICE);
    expect(bufferScale({ width: 1280, height: 800 }, TARGET)).toEqual({ x: 1, y: 1 });
  });

  it('keeps the two axes apart where three.js floored the buffer', () => {
    // 301 x 600 CSS px at ratio 1.5: floor(451.5) = 451 by 900.
    const scale = bufferScale({ width: 301, height: 600 }, { width: 451, height: 900 });
    expect(scale).toEqual({ x: 451 / 301, y: 1.5 });
    // A fractional CSS size, as a measured canvas can have.
    expect(bufferScale({ width: 640.5, height: 400.25 }, { width: 1281, height: 800 })).toEqual({
      x: 2,
      y: 800 / 400.25,
    });
  });

  it('answers null when no one pixel ratio sizes the buffer from the canvas', () => {
    // A canvas resized since its buffer was sized, or a renderer sized apart from it.
    expect(bufferScale({ width: 640, height: 640 }, TARGET)).toBeNull();
    expect(bufferScale({ width: 640, height: 401 }, TARGET)).toBeNull();
  });

  it('answers null when either size has no pixels', () => {
    expect(bufferScale({ width: 0, height: 400 }, TARGET)).toBeNull();
    expect(bufferScale({ width: 640, height: 400 }, { width: 1280, height: 0 })).toBeNull();
    expect(bufferScale({ width: Number.NaN, height: 400 }, TARGET)).toBeNull();
  });
});
