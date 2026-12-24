/**
 * The answer to `GET <mount>/_routes`: the route table (`UI_BRIDGE_ROUTES`), so
 * an agent can discover the API without reading the source. A listed route whose
 * handler the host did not supply is still refused; the event streams, `/health`
 * and the relay's own routes are not in the table.
 *
 * All three HTTP adapters serve it before route matching, and Express and
 * Next.js after `authenticate` (the standalone server has no such check). It reads no query and needs no handler, so it is not an entry of
 * `UI_BRIDGE_ROUTES` and does not list itself.
 */

import type { APIResponse, RouteDefinition } from './types';
import { UI_BRIDGE_ROUTES } from './types';

export type RouteCatalog = {
  routes: Array<Pick<RouteDefinition, 'method' | 'path'>>;
  count: number;
};

/** The route list, sorted by path and then by method. */
export function routeCatalogResponse(): APIResponse<RouteCatalog> {
  const routes = UI_BRIDGE_ROUTES.map((r) => ({ method: r.method, path: r.path })).sort(
    (a, b) => a.path.localeCompare(b.path) || a.method.localeCompare(b.method)
  );
  return { success: true, data: { routes, count: routes.length }, timestamp: Date.now() };
}
