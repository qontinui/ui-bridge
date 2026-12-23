/**
 * Test-only: a scene's host canvas and the geometry readings of the entities
 * drawn in it (plan `2026-12-05-ui-bridge-scene-adapter-for-webgl-worlds`,
 * Phase 1).
 *
 * Every entity of a scene registers on the ONE canvas it is drawn in, so no
 * read may take anything about an entity off that canvas. The host built here
 * makes every such read visible: its own reads are all DISTINCTIVE (an 800x600
 * rect, role `img`, `aria-label` "Scene", a title, test id `scene-canvas`,
 * class `play-area`, id `scene`, `aria-disabled`), and no entity carries any
 * of them. A read that falls through to the host shows up as one of these
 * values in a literal assertion.
 */

import type { ElementState, GeometryReading } from '../types';

/** The host canvas's own rect: anything read off the host reads as this. */
export const HOST_RECT = { x: 0, y: 0, width: 800, height: 600 } as const;

/** The default {@link reading}'s rect as the eight-field `ElementState` rect. */
export const READING_STATE_RECT: ElementState['rect'] = {
  x: 100,
  y: 50,
  width: 40,
  height: 30,
  top: 50,
  right: 140,
  bottom: 80,
  left: 100,
};

/**
 * A canvas whose own DOM reads are all distinctive, appended to `parent`. Its
 * `getBoundingClientRect` reports {@link HOST_RECT} (jsdom has no layout).
 */
export function makeSceneHost(parent: HTMLElement = document.body): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.setAttribute('data-testid', 'scene-canvas');
  canvas.setAttribute('aria-label', 'Scene');
  canvas.setAttribute('title', 'Scene title');
  canvas.setAttribute('role', 'img');
  canvas.setAttribute('aria-disabled', 'true');
  canvas.className = 'play-area';
  canvas.id = 'scene';
  canvas.getBoundingClientRect = () =>
    new DOMRect(HOST_RECT.x, HOST_RECT.y, HOST_RECT.width, HOST_RECT.height);
  parent.appendChild(canvas);
  return canvas;
}

/** A geometry reading: a visible, in-viewport 40x30 entity at (100, 50), plus `overrides`. */
export function reading(overrides: Partial<GeometryReading> = {}): GeometryReading {
  return {
    rect: { x: 100, y: 50, width: 40, height: 30 },
    visible: true,
    inViewport: true,
    ...overrides,
  };
}

/**
 * A geometry reader that answers `value`, or, given `null`, throws as a scene
 * that has not rendered the entity would: the element then reads `unmeasured`.
 */
export function readerOf(value: GeometryReading | null): () => GeometryReading {
  return () => {
    if (value === null) throw new Error('the scene has no reading for this entity');
    return value;
  };
}
