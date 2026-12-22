/**
 * The clip's wire form. What the clip IS needs a layout, so it is measured in
 * real Chromium: `dom-assertions.smoke.test.ts` and `clip-bundle.smoke.test.ts`.
 */

import { describe, expect, it } from 'vitest';
import type { ClipBounds } from './assertion-eval';
import { wireClipOf } from './clip-measure';

const open: ClipBounds = {
  left: -Infinity,
  top: -Infinity,
  right: Infinity,
  bottom: Infinity,
  byX: '',
  byY: '',
};

describe('wireClipOf', () => {
  it('nothing clips the element: an object with no edge', () => {
    expect(wireClipOf(null)).toEqual({});
  });

  it('sends every bounded edge unrounded, and names each axis', () => {
    expect(
      wireClipOf({ left: 8.5, top: -120, right: 400.25, bottom: 300, byX: 'a', byY: 'b' })
    ).toEqual({ left: 8.5, top: -120, right: 400.25, bottom: 300, by_x: 'a', by_y: 'b' });
  });

  it('leaves an open side out, and an axis with no edge unnamed', () => {
    expect(wireClipOf({ ...open, top: 4, byY: 'b' })).toEqual({ top: 4, by_y: 'b' });
    expect(wireClipOf({ ...open, right: 0, byX: 'a' })).toEqual({ right: 0, by_x: 'a' });
  });

  it('a collapsed box is an empty window at its near edge, never an unreadable clip', () => {
    expect(wireClipOf({ left: 10, top: 20, right: 9.6, bottom: 19, byX: 'a', byY: 'b' })).toEqual({
      left: 10,
      top: 20,
      right: 10,
      bottom: 20,
      by_x: 'a',
      by_y: 'b',
    });
  });

  it('an edge past the range vision-core reads is sent at the end of it', () => {
    expect(wireClipOf({ ...open, left: -3e9, right: 3e9, byX: 'a' })).toEqual({
      left: -2147483648,
      right: 2147483647,
      by_x: 'a',
    });
  });
});
