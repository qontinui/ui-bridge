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
 * in that host: the row's `element` is the innermost geometry host holding
 * the resolver's host (the first node, walking up from the resolver's host
 * itself, that some geometry row is registered on). So a resolver cannot
 * attribute input to a DOM row or to another host's entity, an outer host's
 * included.
 * A click on a registered DOM control inside the host keeps that control's
 * attribution. A `null`, a throw or any other
 * id falls through to the DOM walk. A throw is counted, never rethrown into
 * the page; a recording reports its session's count as `pointResolverErrors`.
 *
 * An event whose target IS a geometry row's own host and holds the resolver's
 * host (a wrapper passed as a scene's host, on which the SDK's pointer verbs
 * dispatch) asks the resolvers registered inside it whose host holds the
 * point, and accepts only a row whose `element` is that target and is, by the
 * same rule, the innermost geometry host holding the resolver's host. A scene
 * an app hosts on a wrapper registers its entity rows on the wrapper and none
 * on its canvas, so an SDK verb on an entity records the entity whichever
 * node the app made the scene's host; a click on DOM the wrapper holds and the
 * scene does not draw stays the DOM walk's; and neither a canvas carrying rows
 * of its own nor one inside a nested wrapper can name an outer wrapper's
 * entity.
 *
 * What the rule cannot see: a resolver host with no row of its own, inside an
 * outer geometry host, reads like a canvas inside the wrapper its scene was
 * hosted on, so its resolver may name that outer host's entities.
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

/**
 * The registry-wide count lives on the registry instance itself, under a
 * global-registry symbol, rather than in a module-level map: each entry point
 * bundles its own copy of this module, and every copy reads and writes the
 * same slot, so `getPointResolverErrorCount` answers one count whichever entry
 * it was imported from.
 */
const RESOLVER_ERRORS = Symbol.for('@qontinui/ui-bridge/point-resolver-errors@v1');

/**
 * How many times a point resolver on `registry` threw while attributing a
 * click, counted by every interceptor on it and every bundle copy of this
 * module.
 */
export function getPointResolverErrorCount(registry: UIBridgeRegistry): number {
  const count: unknown = Reflect.get(registry, RESOLVER_ERRORS);
  return typeof count === 'number' ? count : 0;
}

function countResolverError(registry: UIBridgeRegistry): void {
  // Non-enumerable, so the slot shows in no key listing or serialisation of the registry.
  try {
    Object.defineProperty(registry, RESOLVER_ERRORS, {
      value: getPointResolverErrorCount(registry) + 1,
      writable: true,
      configurable: true,
      enumerable: false,
    });
  } catch {
    // A frozen registry cannot hold the count; counting never reaches the page.
  }
}

/**
 * Called once per resolver throw with the thrown value's constructor name
 * (`TypeError`, a custom class's name, the `typeof` of a thrown primitive
 * such as `string` or `number`, `null` for a thrown null, `unknown` when it
 * cannot be read). Never the message: a message can carry
 * page content.
 */
export type ResolverErrorCallback = (errorName: string) => void;

/** The thrown value's constructor name, read without touching its message. */
export function resolverErrorName(thrown: unknown): string {
  if (thrown === null) return 'null';
  if (typeof thrown !== 'object' && typeof thrown !== 'function') return typeof thrown;
  try {
    const name: unknown = Object.getPrototypeOf(thrown)?.constructor?.name;
    return typeof name === 'string' && name !== '' ? name : 'unknown';
  } catch {
    // A revoked Proxy, or a prototype getter that throws.
    return 'unknown';
  }
}

/**
 * The geometry row a pointer event lands on, or `null` when the event is not
 * a `MouseEvent`, its target sits inside no host with a resolver, or the
 * resolver answers nothing a geometry row is registered under.
 */
export function resolvePointerTarget(
  event: Event,
  registry: UIBridgeRegistry,
  onResolverError?: ResolverErrorCallback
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
    return attribute(event, registry, found, null, () => geometryHosts(registry), onResolverError);
  }
  // No resolver host holds the target. When the target is itself a geometry
  // row's host holding resolver hosts (a scene's wrapper), ask those whose
  // host the point lies in, and accept only a row drawn on exactly that
  // target. Any other container above a canvas asks nothing.
  const inners = registry.getPointResolversWithin(target);
  if (inners.length === 0) return null;
  const hosts = geometryHosts(registry);
  if (!isGeometryHost(hosts, target)) return null;
  for (const inner of inners) {
    if (!holdsPoint(inner.host, event.clientX, event.clientY)) continue;
    const attributed = attribute(event, registry, inner, target, () => hosts, onResolverError);
    if (attributed) return attributed;
  }
  return null;
}

/**
 * Every node some registered geometry row's `element` is, read in one pass
 * over the registry: a click reads it at most once, and only when one of the
 * checks below needs it.
 */
function geometryHosts(registry: UIBridgeRegistry): ReadonlySet<Node> {
  const hosts = new Set<Node>();
  for (const row of registry.getAllElements()) {
    if (isGeometryElement(row)) hosts.add(row.element);
  }
  return hosts;
}

/** Whether some registered geometry row's `element` is `node`. */
function isGeometryHost(hosts: ReadonlySet<Node>, node: Node): boolean {
  return hosts.has(node);
}

/**
 * The innermost geometry host holding `node`: the first node, walking up from
 * `node` itself, that some geometry row is registered on, or `null`.
 */
function innermostGeometryHost(hosts: ReadonlySet<Node>, node: Node): Node | null {
  for (let current: Node | null = node; current; current = current.parentNode) {
    if (hosts.has(current)) return current;
  }
  return null;
}

/** Whether a client point lies in `el`'s border box (a resolver answers only for its host). */
function holdsPoint(el: HTMLElement, x: number, y: number): boolean {
  const box = el.getBoundingClientRect();
  return x >= box.left && x < box.right && y >= box.top && y < box.bottom;
}

/**
 * Ask one resolver, and accept its answer only when it names a geometry row
 * drawn in its host: one whose `element` is the innermost geometry host
 * holding the resolver's host (and, with `rowElement`, is that node too).
 * `hostsOf` answers the registry's geometry hosts (`geometryHosts`). It is
 * called only once the resolver has named a geometry row, so any other answer
 * (nothing, a throw, an id no geometry row is registered under) costs no pass
 * over the registry's rows. On the wrapper path it answers the set read to
 * recognise the wrapper, before any resolver was asked, so a geometry row a
 * resolver registers while it is asked counts on the resolver-host path only.
 * A throw is counted on the registry and reported to `onResolverError`, once
 * each, at the throw: a throw inside a click the resolver itself dispatched is
 * reported there, by the call attributing that click, and not again here.
 */
function attribute(
  event: MouseEvent,
  registry: UIBridgeRegistry,
  found: { host: HTMLElement; resolve: (x: number, y: number) => string | null },
  rowElement: Node | null,
  hostsOf: () => ReadonlySet<Node>,
  onResolverError: ResolverErrorCallback | undefined
): PointerAttribution | null {
  let id: string | null;
  try {
    id = found.resolve(event.clientX, event.clientY);
  } catch (thrown) {
    countResolverError(registry);
    if (onResolverError) {
      const name = resolverErrorName(thrown);
      try {
        onResolverError(name);
      } catch {
        // A counting callback never turns a resolver throw into a page error.
      }
    }
    return null;
  }
  if (typeof id !== 'string') return null;
  const row = registry.getElement(id);
  if (!isGeometryElement(row)) return null;
  // The row must be drawn in this host: its `element` is the innermost
  // geometry host holding the resolver's host. A resolver cannot attribute a
  // click to another host's entity, an outer host's included, whose
  // redaction verdict is read from a different node.
  if (row.element !== innermostGeometryHost(hostsOf(), found.host)) return null;
  if (rowElement !== null && row.element !== rowElement) return null;

  const box = row.element.getBoundingClientRect();
  return {
    elementId: row.id,
    element: row.element,
    point: { x: event.clientX - box.left, y: event.clientY - box.top },
  };
}
