/**
 * The ten-boxes fixture's literals: the canvas, the colours and the two camera
 * poses with their expected lists. Plain data with no import, so a test that
 * runs outside the page (the real-browser smokes, in node) can read the same
 * literals the fixture mounts with.
 */

/** The test renderer's canvas, in CSS pixels. */
export const CANVAS = { width: 1280, height: 800 } as const;

/**
 * One unlit colour per surface, no two alike: ten plots, the wall and the
 * ground. A real renderer's readback sees each entity against what is behind
 * it, so no entity may share a colour with its background.
 */
export const COLORS = {
  plots: [
    '#e6194b',
    '#3cb44b',
    '#ffe119',
    '#4363d8',
    '#f58231',
    '#911eb4',
    '#46f0f0',
    '#f032e6',
    '#bcf60c',
    '#fabebe',
  ],
  wall: '#808080',
  ground: '#2f4f2f',
} as const;

export interface CameraPose {
  position: [number, number, number];
  target: [number, number, number];
  fov: number;
}

export const POSE_A = {
  position: [6, 3, 12],
  target: [6, 0.5, 0],
  fov: 45,
  expected: {
    visible: [
      'occluder-wall',
      'plot-0',
      'plot-1',
      'plot-2',
      'plot-3',
      'plot-4',
      'plot-5',
      'plot-6',
    ],
    occluded: ['plot-7'],
    offscreen: ['plot-8', 'plot-9'],
  },
} as const satisfies CameraPose & { expected: Record<string, readonly string[]> };

export const POSE_B = {
  position: [14, 3, 8],
  target: [14, 0.5, 0],
  fov: 50,
  expected: {
    visible: ['occluder-wall', 'plot-4', 'plot-5', 'plot-6', 'plot-7', 'plot-8', 'plot-9'],
    occluded: [],
    offscreen: ['plot-0', 'plot-1', 'plot-2', 'plot-3'],
  },
} as const satisfies CameraPose & { expected: Record<string, readonly string[]> };

/**
 * A wall placement (the fixture's `wallPosition`) that, in pose A, covers
 * `plot-5`'s centre and part of it, and leaves the rest of `plot-5` and every
 * other plot uncovered: the pointer target's centre is blocked and a grid
 * point beside it is not (plan 2026-12-06-game-bridge-followups-scene-adapter
 * Phase 1, P-4).
 */
export const WALL_OVER_PLOT_5_CENTRE: [number, number, number] = [10.4, 1.5, 1];
