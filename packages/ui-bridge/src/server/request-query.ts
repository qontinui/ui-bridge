/**
 * The one reader of a request's query string, for every HTTP adapter: the
 * Express router (`express.ts`), the Next.js adapter (`nextjs.ts`) and the
 * standalone server (`standalone.ts`), and `@qontinui/ui-bridge-server`'s
 * three, which import it from `@qontinui/ui-bridge/server`. Each adapter reads
 * the query once, through {@link readRouteQuery}, before anything uses it —
 * the tab pin it routes by included — so a request reads one way on all of
 * them.
 *
 * A key given once is its string. A key given more than once is REFUSED,
 * naming the key, unless it is one of the list-valued keys
 * ({@link LIST_QUERY_KEYS}), which keep every value, in order:
 * `?properties=hyphens&properties=outline-offset` reaches the handler as
 * `['hyphens', 'outline-offset']`, and each value may itself be a
 * comma-separated list. Before this, a repeated scalar read three ways — the
 * last value (`Object.fromEntries`), the first (`URLSearchParams.get`), or an
 * array (Express's query parser) — so `?since=a&since=b` diffed from one
 * snapshot on one adapter and from another on the next.
 *
 * The reserved caller key (`__callerUserId`, `reserved-caller.ts`) is dropped
 * by name before anything else, so a request can never name its caller
 * through the query, and repeating that key is no refusal: only the adapter
 * writes it, from the verified `X-Caller-User-Id`.
 */

import { PROJECTION_OPTIONS } from '../core/element-projection';
import { RESERVED_CALLER_KEY } from './reserved-caller';

/**
 * The query keys whose value is a list, so a repeated key adds to it: the
 * request-scoped projection of `GET /control/element/:id/state`
 * (`ElementStateQuery` in `types.ts`). The only multi-valued declaration.
 */
export const LIST_QUERY_KEYS: readonly string[] = PROJECTION_OPTIONS;

/** A read query: each key's one value, or every value of a list-valued key. */
export type RouteQuery = Record<string, string | string[]>;

/**
 * What reading the query found: the query, or the refusal to answer with
 * (HTTP 400, `INVALID_REQUEST`, the public `UB-VALIDATION-ERROR`), naming the
 * repeated key. The same shape `readJsonBody` answers for a body.
 */
export type RouteQueryRead =
  | { ok: true; query: RouteQuery }
  | { ok: false; key: string; message: string };

/** The query `searchParams` carries — see the module doc. */
export function readRouteQuery(searchParams: URLSearchParams): RouteQueryRead {
  const values = new Map<string, string[]>();
  for (const [key, value] of searchParams) {
    if (key === RESERVED_CALLER_KEY) continue;
    const seen = values.get(key);
    if (seen) seen.push(value);
    else values.set(key, [value]);
  }
  const entries: Array<[string, string | string[]]> = [];
  for (const [key, given] of values) {
    if (LIST_QUERY_KEYS.includes(key)) {
      entries.push([key, given.length > 1 ? given : given[0]]);
    } else if (given.length > 1) {
      return {
        ok: false,
        key,
        message: `Query parameter "${key}" was given ${given.length} times; it takes one value`,
      };
    } else {
      entries.push([key, given[0]]);
    }
  }
  // Built with `Object.fromEntries`, so a key named `__proto__` stays a plain
  // own property and never becomes a prototype.
  return { ok: true, query: Object.fromEntries(entries) };
}

/**
 * The query string of a request target (`/path?a=1`), as `URLSearchParams`,
 * without resolving the target against any base: what an adapter that holds
 * only the raw target (Express's `req.originalUrl`) hands {@link readRouteQuery}.
 */
export function searchParamsOfTarget(target: string): URLSearchParams {
  const at = target.indexOf('?');
  if (at === -1) return new URLSearchParams();
  const hash = target.indexOf('#', at);
  return new URLSearchParams(target.slice(at + 1, hash === -1 ? undefined : hash));
}

/** The single value of a scalar key, or `undefined` when it is absent. */
export function queryValue(query: RouteQuery, key: string): string | undefined {
  const value = query[key];
  return typeof value === 'string' ? value : undefined;
}
