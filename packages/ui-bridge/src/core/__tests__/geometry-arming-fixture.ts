/**
 * Test-only helpers for the Phase 1 arming tests
 * (`../geometry-arming.test.ts`; plan
 * `2026-12-05-ui-bridge-scene-adapter-for-webgl-worlds`, Phase 1).
 *
 * The registration side lives here, in its own file, so each arming test's
 * region names only the entry point its population calls. Every helper is
 * written against the registry API as it exists at the release BEFORE the
 * geometry option (only the option bag grows), so the same helpers run when
 * the change is reverted: there the `geometry` option is ignored and every
 * entity reads as the shared canvas it is drawn in.
 */

import type { GeometryReading, RegisteredElement } from '../types';
import type { UIBridgeRegistry } from '../registry';

/**
 * A scene's host canvas whose own reads are all distinctive: an 800x600 rect,
 * `aria-label` "Scene", and an icon class (`fa-trash`) plus `play-area`.
 */
export function armingHost(): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.setAttribute('aria-label', 'Scene');
  canvas.className = 'play-area fa-trash';
  canvas.id = 'arming-scene';
  canvas.getBoundingClientRect = () =>
    ({
      x: 0,
      y: 0,
      width: 800,
      height: 600,
      top: 0,
      left: 0,
      right: 800,
      bottom: 600,
      toJSON: () => ({}),
    }) as DOMRect;
  document.body.appendChild(canvas);
  return canvas;
}

/** A visible, in-viewport 40x30 entity at (100, 50). */
function entityReading(): GeometryReading {
  return { rect: { x: 100, y: 50, width: 40, height: 30 }, visible: true, inViewport: true };
}

/** Register a geometry-backed entity `id` drawn in `host`. */
export function addEntity(
  registry: UIBridgeRegistry,
  id: string,
  host: HTMLElement,
  label = 'Red cube'
): RegisteredElement {
  return registry.registerElement(id, host, {
    geometry: () => entityReading(),
    label,
  } as Parameters<UIBridgeRegistry['registerElement']>[2]);
}

/** Register `el` as an ordinary DOM row under `id`; returns the row registered. */
export function addDomRow(
  registry: UIBridgeRegistry,
  id: string,
  el: HTMLElement
): RegisteredElement {
  return registry.registerElement(id, el);
}

/** The three arguments `createHandlers` takes, over `registry`. */
export function handlerArgs(registry: UIBridgeRegistry, executor: unknown): [never, never, never] {
  const registryLike = {
    getAllElements: () => registry.getAllElements(),
    getElement: (id: string) => registry.getElement(id),
    getAllComponents: () => registry.getAllComponents(),
    getComponent: (id: string) => registry.getComponent(id),
    createSnapshot: () => registry.createSnapshot(),
  };
  return [registryLike as never, executor as never, { consoleCapture: null } as never];
}

/** Every DOM node a test appended, removed. */
export function clearDom(): void {
  document.body.innerHTML = '';
}
