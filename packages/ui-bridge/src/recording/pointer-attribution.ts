/**
 * Pointer attribution: which geometry row a human's click on a canvas lands on.
 *
 * Every entity of a 3D scene is a geometry row whose `element` is the shared
 * host canvas, and `findByDOMElement` skips geometry rows by design, so the
 * interceptor's DOM-ancestor walk resolves a canvas click to the host's own
 * registration or to an ancestor, never to an entity. A producer that draws
 * entities registers a point resolver on its host
 * (`UIBridgeRegistry.registerPointResolver`); this asks it first.
 *
 * Its answer is accepted only when it names a registered GEOMETRY row drawn
 * in that host (the row's host is the resolver's host or holds it), so a
 * resolver cannot attribute input to a DOM row or to another host's entity.
 * A click on a registered DOM control inside the host keeps that control's
 * attribution. A `null`, a throw or any other
 * id falls through to the DOM walk. A throw is counted, never rethrown into
 * the page; a recording reports its session's count as `pointResolverErrors`.
 *
 * An event whose target IS a geometry row's own host and holds the resolver's
 * host (a wrapper passed as a scene's host, on which the SDK's pointer verbs
 * dispatch) asks the resolvers registered inside it whose host holds the
 * point, and accepts only a row whose `element` is that target: so an SDK verb on an entity records the
 * entity whichever node the app made the scene's host, while a click on DOM
 * the wrapper holds and the scene does not draw stays the DOM walk's.
 */

import type { UIBridgeRegistry } from '../core/registry';
import { isGeometryElement } from '../core/geometry-element';
import { findNearestRegisteredElement } from '../core/element-fingerprint';

/** A click attributed to a geometry row. */
export interface PointerAttribution {
  elementId: string;
  /** The row's `element`: its host node. */
  element: HTMLElement | SVGElement;
  /**
   * The click in CSS px from the border box of the row's `element` (its host):
   * the origin the row's pointer verbs and `params.position` measure from, so a
   * replay passes it back unchanged.
   */
  point: { x: number; y: number };
}

const resolverErrors = new WeakMap<UIBridgeRegistry, number>();

/** How many times a point resolver on `registry` threw while attributing a click. */
export function getPointResolverErrorCount(registry: UIBridgeRegistry): number {
  return resolverErrors.get(registry) ?? 0;
}

/**
 * The geometry row a pointer event lands on, or `null` when the event is not
 * a `MouseEvent`, its target sits inside no host with a resolver, or the
 * resolver answers nothing a geometry row is registered under.
 */
export function resolvePointerTarget(
  event: Event,
  registry: UIBridgeRegistry
): PointerAttribution | null {
  if (typeof MouseEvent === 'undefined' || !(event instanceof MouseEvent)) return null;
  const target = event.target;
  if (typeof Node === 'undefined' || !(target instanceof Node)) return null;
  const found = registry.getPointResolverFor(target);
  if (found) {
    // A registered DOM control inside the host (a HUD button over the canvas)
    // keeps its own attribution: the resolver speaks only for what the host
    // draws, never for the DOM it also holds.
    if (target !== found.host && target instanceof HTMLElement) {
      const nearest = findNearestRegisteredElement(target, registry);
      if (nearest && nearest.element !== found.host && found.host.contains(nearest.element)) {
        return null;
      }
    }
    return attribute(event, registry, found, null);
  }
  // No resolver host holds the target. When the target is itself a geometry
  // row's host holding resolver hosts (a scene's wrapper), ask those whose
  // host the point lies in, and accept only a row drawn on exactly that
  // target. Any other container above a canvas asks nothing.
  const inners = registry.getPointResolversWithin(target);
  if (inners.length === 0 || !isGeometryHost(registry, target)) return null;
  for (const inner of inners) {
    if (!holdsPoint(inner.host, event.clientX, event.clientY)) continue;
    const attributed = attribute(event, registry, inner, target);
    if (attributed) return attributed;
  }
  return null;
}

/** Whether some registered geometry row's `element` is `node`. */
function isGeometryHost(registry: UIBridgeRegistry, node: Node): boolean {
  return registry.getAllElements().some((row) => isGeometryElement(row) && row.element === node);
}

/** Whether a client point lies in `el`'s border box (a resolver answers only for its host). */
function holdsPoint(el: HTMLElement, x: number, y: number): boolean {
  const box = el.getBoundingClientRect();
  return x >= box.left && x < box.right && y >= box.top && y < box.bottom;
}

/**
 * Ask one resolver, and accept its answer only when it names a geometry row
 * drawn in its host (and, with `rowElement`, whose `element` is that node).
 */
function attribute(
  event: MouseEvent,
  registry: UIBridgeRegistry,
  found: { host: HTMLElement; resolve: (x: number, y: number) => string | null },
  rowElement: Node | null
): PointerAttribution | null {
  let id: string | null;
  try {
    id = found.resolve(event.clientX, event.clientY);
  } catch {
    resolverErrors.set(registry, getPointResolverErrorCount(registry) + 1);
    return null;
  }
  if (typeof id !== 'string') return null;
  const row = registry.getElement(id);
  if (!isGeometryElement(row)) return null;
  // The row must be drawn in this host (its host is the resolver's, or holds
  // it): a resolver cannot attribute a click to another host's entity, whose
  // redaction verdict is read from a different node.
  if (!row.element.contains(found.host)) return null;
  if (rowElement !== null && row.element !== rowElement) return null;

  const box = row.element.getBoundingClientRect();
  return {
    elementId: row.id,
    element: row.element,
    point: { x: event.clientX - box.left, y: event.clientY - box.top },
  };
}
