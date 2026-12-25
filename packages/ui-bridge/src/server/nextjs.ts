/**
 * Next.js Adapter
 *
 * Next.js API route handlers for UI Bridge server.
 *
 * Per-tab routing (Item #4)
 * --------------------------
 * When more than one browser tab is connected to the same relay (e.g. two
 * operator machines both pointed at the same Vercel deployment of
 * `demo.staging.qontinui.io`), the default dispatch routes the command to
 * `primaryTabId` — and `primaryTabId` flips to the most-recently-registered
 * tab. That means an element id resolved from tab A's snapshot may be
 * dispatched to tab B and 404 with "Element not found".
 *
 * To pin a command to a specific tab, supply `tabId` in ANY of three places
 * (in order of precedence, highest first):
 *
 *   1. Query string:   ?tabId=<uuid>
 *   2. HTTP header:    X-UI-Bridge-Tab-Id: <uuid>
 *   3. JSON body:      { "tabId": "<uuid>", ... }
 *
 * Discover live tab ids with `GET /tabs` (or `GET /tabs?activeOnly=true` to
 * filter out tabs whose heartbeat has gone stale). If the supplied tabId is
 * not connected, the relay rejects the command with `code: "TAB_NOT_FOUND"`;
 * if the tab is registered but stale, `code: "TAB_STALE"`. Omitting tabId
 * preserves the legacy primary-tab fallback (backward compatible).
 */

import type {
  UIBridgeServerConfig,
  UIBridgeServerHandlers,
  APIResponse,
  HandlerContext,
  RouteDefinition,
  RenderLogQuery,
} from './types';
import { UI_BRIDGE_ROUTES } from './types';
import { safeJsonStringify } from '../core/wire-json';
import { mapInternalErrorCode } from '../diagnostics';
import type { ControlActionRequest, FindRequest, WorkflowRunRequest } from '../control';
import { createHandlers, type RegistryLike, type ActionExecutorLike } from './handlers';
import { SSEManager } from './sse-handler';
import type { CommandRelay } from './command-relay';
import { CommandStreamLease, readStreamClient, STREAM_HIGH_WATER_MARK } from './stream-lease';
import { slotActionForEnd, type CommandStreamHandle } from './stream-slot';
import { CDPTabDiscovery } from './cdp-tabs';
import { queryAndContextArgs, typedRouteQuery, withoutReservedCaller } from './reserved-caller';
import { routeCatalogResponse } from './route-catalog';
import { scopedCallerRefusal } from './scoped-refusal';
import { readJsonBody } from './request-body';
import { queryValue, readRouteQuery, type RouteQuery, type RouteQueryRead } from './request-query';

// Define NextRequest interface locally to avoid requiring next as a dependency
interface NextRequest extends Request {
  nextUrl: URL;
}

/**
 * Next.js specific configuration
 */
export interface NextJSAdapterConfig extends UIBridgeServerConfig {
  /** Runtime for edge/serverless */
  runtime?: 'edge' | 'nodejs';
  /** SSE manager for streaming events to clients */
  sseManager?: SSEManager;
  /** CommandRelay instance for relay route support */
  relay?: CommandRelay;
}

/**
 * Wrap error in API format
 */
function wrapError(error: Error | string, code?: string): APIResponse<never> {
  const message = typeof error === 'string' ? error : error.message;
  return {
    success: false,
    error: message,
    code: mapInternalErrorCode(code, message),
    timestamp: Date.now(),
  };
}

/**
 * Create JSON response
 */
function jsonResponse(data: unknown, status = 200): Response {
  return new Response(safeJsonStringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json',
    },
  });
}

/**
 * The request's query, through the one reader (`request-query.ts`): read off
 * `nextUrl` when Next.js supplies it, else off the request URL. A URL that
 * does not parse carries no query.
 */
function readQueryOf(request: Request): RouteQueryRead {
  const nextUrl = (request as Partial<NextRequest>).nextUrl;
  if (nextUrl) return readRouteQuery(nextUrl.searchParams);
  let searchParams: URLSearchParams;
  try {
    searchParams = new URL(request.url).searchParams;
  } catch {
    searchParams = new URLSearchParams();
  }
  return readRouteQuery(searchParams);
}

/**
 * A read query as `URLSearchParams`, for a reader that takes them
 * (`readStreamClient`): each key's value, every value of a list-valued key.
 */
function queryParams(query: RouteQuery): URLSearchParams {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    for (const item of typeof value === 'string' ? [value] : value) params.append(key, item);
  }
  return params;
}

/** The answer to a query the reader refused: 400 `INVALID_REQUEST`, naming the key. */
function queryRefusal(read: { message: string }): Response {
  return jsonResponse(wrapError(read.message, 'INVALID_REQUEST'), 400);
}

/**
 * The second argument Next.js passes to an App Router route handler.
 *
 * `params` is a PLAIN OBJECT in Next 13.2-14 and a PROMISE from Next 15 onward
 * (v15.0.0-RC made it a Promise; route handlers exist from 13.2). This
 * package's `next` peer range is `>=13.0.0`, so a handler typed against either
 * shape alone fails Next's
 * generated route validator (`.next/types/validator.ts`) on the other half of
 * that range — and `next build` runs the validator, so the build FAILS.
 * Accepting the union, and `await`ing `params` (awaiting a non-Promise is a
 * no-op), is what makes one handler satisfy the whole declared range.
 *
 * The value type is `string | string[]` because a catch-all segment
 * (`[...path]`) yields an array — the catch-all handler below has always
 * branched on `Array.isArray`, so the previous `Record<string, string>`
 * contradicted its own implementation.
 */
export type NextRouteContext<P = Record<string, string | string[]>> = {
  params: P | Promise<P>;
};

/**
 * Route handler factory for Next.js App Router
 */
export type NextRouteHandler = (
  request: NextRequest,
  context: NextRouteContext
) => Promise<Response>;

/**
 * Create Next.js route handlers for UI Bridge
 *
 * Use this to create route handlers for the App Router.
 *
 * @example
 * ```ts
 * // app/api/ui-bridge/[...path]/route.ts
 * import { createNextRouteHandlers } from '@qontinui/ui-bridge/server/nextjs';
 * import { handlers } from '@/lib/ui-bridge';
 *
 * export const { GET, POST, DELETE } = createNextRouteHandlers(handlers);
 * ```
 */
export function createNextRouteHandlers(
  handlers: Partial<UIBridgeServerHandlers>,
  config: NextJSAdapterConfig = {}
): {
  GET: NextRouteHandler;
  POST: NextRouteHandler;
  PUT: NextRouteHandler;
  DELETE: NextRouteHandler;
} {
  const authenticate = config.authenticate;
  const cdp = new CDPTabDiscovery();

  async function handleRequest(request: NextRequest, context: NextRouteContext): Promise<Response> {
    try {
      // Authentication
      if (authenticate) {
        const authenticated = await authenticate(request);
        if (!authenticated) {
          return jsonResponse(wrapError('Unauthorized', 'UNAUTHORIZED'), 401);
        }
      }

      // Extract path from catch-all route. `params` is a Promise on Next
      // >= 15 and a plain object before it; awaiting covers both.
      const path = pathFromCatchAll((await context.params).path);
      const method = request.method;

      // Endpoint discovery (`./route-catalog.ts`).
      if (method === 'GET' && path === '/_routes') return jsonResponse(routeCatalogResponse());

      // The query, read once before anything uses it — the SSE filters, the
      // relay routes and the tab pin included. A repeated scalar key is
      // refused here (`request-query.ts`) — except on `/health` and
      // `/status`, which take no query and answer whatever it holds on every
      // adapter: Express serves them beside the router and the standalone
      // server before it reads the query.
      const read = readQueryOf(request);
      if (!read.ok && !(method === 'GET' && (path === '/health' || path === '/status'))) {
        return queryRefusal(read);
      }
      const routeQuery: RouteQuery = read.ok ? read.query : {};

      // The SSE event streams and the server's CDP tabs name no tab or user:
      // a scoped caller is refused them (see scoped-refusal.ts).
      if (
        relayCallerUserId(request) &&
        ((method === 'GET' &&
          (path === '/control/events/stream' || path === '/control/changes/stream')) ||
          path === '/tabs/cdp' ||
          path.startsWith('/tabs/cdp/'))
      ) {
        return jsonResponse(
          scopedCallerRefusal(
            path.startsWith('/tabs/cdp') ? 'The CDP tab list' : 'This event stream'
          ),
          403
        );
      }

      // Intercept SSE event stream before normal routing
      if (method === 'GET' && path === '/control/events/stream' && config.sseManager) {
        return createSSEStreamResponse(request, routeQuery, config.sseManager);
      }

      // Change observation SSE stream — filters to snapshot:changed events only
      if (method === 'GET' && path === '/control/changes/stream' && config.sseManager) {
        return createSSEStreamResponse(request, routeQuery, config.sseManager, 'snapshot:changed');
      }

      // CDP tab discovery routes (opt-in, works without relay)
      const cdpResponse = await handleCDPRoute(method, path, request, cdp);
      if (cdpResponse) return cdpResponse;

      // Intercept relay routes before normal routing
      if (config.relay) {
        const relayResponse = handleRelayRoute(
          method,
          path,
          request,
          routeQuery,
          config.relay,
          config
        );
        if (relayResponse) return await relayResponse;
      }

      // With no relay to report on, the health check answers what the other two
      // adapters do. A relay's own `/health` was served above.
      if (method === 'GET' && (path === '/health' || path === '/status')) {
        return jsonResponse({ status: 'ok', timestamp: Date.now() });
      }

      // Find matching route
      const route = findMatchingRoute(path, method);
      if (!route) {
        return jsonResponse(wrapError('Not found', 'NOT_FOUND'), 404);
      }

      // Extract URL params
      const params = extractParams(path, route);

      // Get handler
      const handlerName = route.handler as keyof UIBridgeServerHandlers;
      const handler = handlers[handlerName];

      if (!handler) {
        return jsonResponse(wrapError('Handler not found', 'NOT_IMPLEMENTED'), 501);
      }

      // Build arguments
      const args: unknown[] = [];

      // Add URL params
      if (route.params) {
        for (const param of route.params) {
          args.push(params[param]);
        }
      }

      // Item #4 — per-tab routing. Sniff `tabId` from URL query, then the
      // `X-UI-Bridge-Tab-Id` header. If found, we'll splice it into the
      // body / query object below so handlers downstream can route the
      // relay command to a specific tab instead of `primaryTabId`. Body
      // takes lowest precedence — see `extractTabRouting` in relay-handlers.
      const externalTabId = pinnedTabOf(request, routeQuery);

      // Per-user tab scoping (§4.2): the consumer's auth gate populates
      // `X-Caller-User-Id` from the authenticated identity (NEVER from a
      // browser-supplied value). When present, splice it into the payload
      // as `__callerUserId` so `relay-handlers.extractTabRouting` can lift
      // it into `ownerCheck` and the relay enforces per-user dispatch
      // boundaries. Reserved key — do NOT use `callerUserId` to avoid
      // colliding with handler request bodies. A request-supplied
      // `__callerUserId` is stripped from the body and the query first
      // (`reserved-caller.ts`): only this adapter writes that key.
      const callerUserId =
        request.headers.get('x-caller-user-id') ??
        request.headers.get('X-Caller-User-Id') ??
        undefined;

      // Add body when the route declares one. Per-user tab scoping (§4.2):
      // POST routes WITHOUT `bodyRequired:true` are context-only handlers
      // (`captureSnapshot`, `clearConsoleErrors`, `enableChangeBuffer`,
      // …) whose signatures accept just the trailing `context?:
      // HandlerContext`. Pushing a body for those would shift the
      // context to the wrong positional slot. Stick to the route table.
      if (route.bodyRequired) {
        const read = await readJsonBody(request);
        if (!read.ok) {
          return jsonResponse(wrapError(read.message, 'INVALID_REQUEST'), read.status);
        }
        if (read.body !== undefined) {
          const body = withoutReservedCaller(read.body);
          if (
            externalTabId &&
            body !== null &&
            typeof body === 'object' &&
            !Array.isArray(body) &&
            (body as Record<string, unknown>).tabId === undefined &&
            (body as Record<string, unknown>).targetTabId === undefined
          ) {
            (body as Record<string, unknown>).tabId = externalTabId;
          }
          if (callerUserId && body !== null && typeof body === 'object' && !Array.isArray(body)) {
            (body as Record<string, unknown>).__callerUserId = callerUserId;
          }
          args.push(body);
        } else {
          // No body — synthesize one that still carries tabId / callerUserId
          // so per-tab routing + ownership enforcement work on endpoints
          // whose handler signature requires a body but whose caller sent
          // none. A body that is not valid JSON was refused above.
          const synth: Record<string, unknown> = {};
          if (externalTabId) synth.tabId = externalTabId;
          if (callerUserId) synth.__callerUserId = callerUserId;
          args.push(synth);
        }
      }

      // The query object, when the route's handler takes one — EMPTY
      // included, so the context below always lands in the context slot. A
      // route whose handler takes no query never gets one: it would land in
      // that slot, and a query string could then name the caller identity.
      // Per-user tab scoping (§4.2): `__callerUserId` is delivered via the
      // `context` arg (below), never spliced into the searchParams bag. The
      // `tabId` splice stays (it's a payload field many handlers read via
      // `extractTabRouting`). A repeated list-valued key
      // (`?properties=a&properties=b`) arrives as the whole list
      // (`request-query.ts`), and the reader has already dropped any
      // request-supplied `__callerUserId`.
      // A key the route declares in `queryTypes` reaches the handler as its
      // number or boolean, or the request is refused, naming it
      // (`typedRouteQuery`).
      let query: Record<string, unknown> | undefined;
      if (route.queryRequired) {
        const typed = typedRouteQuery<Record<string, unknown>>(route, routeQuery);
        if (!typed.ok) return queryRefusal(typed);
        query = typed.query;
        if (externalTabId && query.tabId === undefined && query.targetTabId === undefined) {
          query.tabId = externalTabId;
        }
      }

      // Per-user tab scoping (§4.2) — the context arg. The adapter ALWAYS
      // supplies it so zero-arg / id-only handlers (captureSnapshot,
      // clearRenderLog, getElementState(id)) — whose signatures don't carry
      // __callerUserId in the body/query — still enforce ownership when
      // X-Caller-User-Id is present. Adds NO overhead when the header is
      // absent (context.callerUserId undefined → relay falls back to
      // primary-tab dispatch). It is the last argument, except on a
      // `queryAfterContext` route, where the query follows it
      // (`queryAndContextArgs`).
      //
      // The pin rides in the context too: most handlers take no body or
      // query (`getStateSummary(context)`, `getComponent(id, context)`), so
      // without it a `?tabId=` on those routes never reached the relay and
      // the command went to whichever tab ranked first (finding 3df6267e).
      args.push(
        ...queryAndContextArgs(route, query, {
          callerUserId,
          ...(externalTabId ? { targetTabId: externalTabId } : {}),
        })
      );

      // Call handler
      const result = await (handler as (...args: unknown[]) => Promise<APIResponse<unknown>>)(
        ...args
      );
      // Honor APIResponse.httpStatus for endpoints that need 4xx semantics
      // on logical failure (Phase 2.1 `/control/element/:id/expect` → 422).
      const httpStatus = typeof result.httpStatus === 'number' ? result.httpStatus : undefined;
      if (httpStatus !== undefined) {
        const { httpStatus: _omit, ...body } = result;
        return jsonResponse(body, httpStatus);
      }
      return jsonResponse(result);
    } catch (error) {
      console.error('UI Bridge error:', error);
      return jsonResponse(wrapError(error as Error, 'INTERNAL_ERROR'), 500);
    }
  }

  return {
    GET: handleRequest,
    POST: handleRequest,
    PUT: handleRequest,
    DELETE: handleRequest,
  };
}

/**
 * Rebuild the request path from the catch-all's `path` param.
 *
 * Next hands the segments over DECODED, so one can hold a literal `/` (or `%`).
 * Each is encoded again before the join, so it stays one segment for the route
 * match; whoever reads a segment out of the path decodes it (`extractParams`).
 */
function pathFromCatchAll(param: string | string[] | undefined): string {
  const segments = Array.isArray(param) ? param : String(param).split('/');
  return '/' + segments.map(encodeURIComponent).join('/');
}

/**
 * Find a matching route definition
 */
function findMatchingRoute(path: string, method: string): RouteDefinition | null {
  for (const route of UI_BRIDGE_ROUTES) {
    if (route.method !== method) continue;

    // Convert route path to regex
    const routeRegex = route.path.replace(/:[^/]+/g, '([^/]+)').replace(/\//g, '\\/');

    const regex = new RegExp(`^${routeRegex}$`);
    if (regex.test(path)) {
      return route;
    }
  }
  return null;
}

/**
 * Extract params from URL path based on route definition
 */
function extractParams(path: string, route: RouteDefinition): Record<string, string> {
  const params: Record<string, string> = {};
  if (!route.params) return params;

  // Extract param values from path
  const routeParts = route.path.split('/');
  const pathParts = path.split('/');

  for (let i = 0; i < routeParts.length; i++) {
    const routePart = routeParts[i];
    if (routePart.startsWith(':')) {
      const paramName = routePart.slice(1);
      params[paramName] = decodeURIComponent(pathParts[i]);
    }
  }

  return params;
}

/**
 * What a named helper below reads off its request before anything else: the
 * query (through the one reader, as the catch-all reads it) and the context
 * the catch-all passes every handler — the caller identity the consumer's
 * auth gate verified (`X-Caller-User-Id`), or none (the unscoped, admin
 * mode), and the tab the request is pinned to. So a route mounted through a
 * named helper keeps per-user tab scoping (§4.2), and a query the reader
 * refuses comes back as the 400 to answer with. A helper called with no
 * request reads an empty query and an unscoped context.
 */
function requestOf(request?: Request): { query: RouteQuery; context: HandlerContext } | Response {
  if (!request) return { query: {}, context: { callerUserId: undefined } };
  const read = readQueryOf(request);
  if (!read.ok) return queryRefusal(read);
  const callerUserId =
    request.headers.get('x-caller-user-id') ?? request.headers.get('X-Caller-User-Id') ?? undefined;
  const targetTabId = pinnedTabOf(request, read.query);
  return { query: read.query, context: { callerUserId, ...(targetTabId ? { targetTabId } : {}) } };
}

/**
 * The tab a request is pinned to: `?tabId=` (or `?targetTabId=`) from its
 * read query, then the `X-UI-Bridge-Tab-Id` header. The catch-all and the
 * named helpers read it here, so both read the same three spellings.
 */
function pinnedTabOf(request: Request, query: RouteQuery): string | undefined {
  return (
    queryValue(query, 'tabId') ||
    queryValue(query, 'targetTabId') ||
    request.headers.get('x-ui-bridge-tab-id') ||
    undefined
  );
}

/**
 * A JSON body without any request-supplied `__callerUserId`; `{}` when there
 * is none. A body that is not valid JSON comes back as the refusal to answer with
 * (see `readJsonBody`), so a malformed request never reaches a handler as `{}`.
 */
async function bodyOf<T>(request: Request): Promise<T | Response> {
  const read = await readJsonBody(request);
  if (!read.ok) return jsonResponse(wrapError(read.message, 'INVALID_REQUEST'), read.status);
  return read.body === undefined ? ({} as T) : withoutReservedCaller(read.body as T);
}

const RENDER_LOG_ROUTE = UI_BRIDGE_ROUTES.find(
  (route) => route.method === 'GET' && route.path === '/render-log'
)!;

/**
 * Individual route handler creators for more granular control. Each one
 * passes the handler the verified caller context, exactly as the catch-all
 * does, so it is safe to mount on a relay shared by several users.
 */
export function createRenderLogHandlers(handlers: UIBridgeServerHandlers) {
  return {
    async GET(request: NextRequest): Promise<Response> {
      const read = requestOf(request);
      if (read instanceof Response) return read;
      // The catch-all's reading: numbers typed by the route, anything else refused.
      const typed = typedRouteQuery<RenderLogQuery>(RENDER_LOG_ROUTE, read.query as RenderLogQuery);
      if (!typed.ok) return jsonResponse(wrapError(typed.message, 'INVALID_REQUEST'), 400);
      const result = await handlers.getRenderLog(typed.query, read.context);
      return jsonResponse(result);
    },
    async DELETE(request?: NextRequest): Promise<Response> {
      const read = requestOf(request);
      if (read instanceof Response) return read;
      const result = await handlers.clearRenderLog(read.context);
      return jsonResponse(result);
    },
  };
}

export function createControlHandlers(handlers: UIBridgeServerHandlers) {
  return {
    elements: {
      async GET(request: NextRequest): Promise<Response> {
        const read = requestOf(request);
        if (read instanceof Response) return read;
        // Phase 3.2: forward filter query params (`title`, `aria_label`,
        // `text`, `revealsAny`) so the handler-level matcher can apply them.
        // `windowLabel` targets a runner pop-out window (the runner reads it
        // off the `?windowLabel=` query). Empty strings are dropped so callers
        // can omit fields without tripping the "selector has at least one
        // field" check.
        const pick = (key: string): string | undefined => queryValue(read.query, key) || undefined;
        const result = await handlers.getElements(
          {
            recency: pick('recency'),
            title: pick('title'),
            aria_label: pick('aria_label'),
            text: pick('text'),
            revealsAny: pick('revealsAny'),
            windowLabel: pick('windowLabel'),
          },
          read.context
        );
        return jsonResponse(result);
      },
    },
    element: {
      async GET(
        request: NextRequest,
        context: NextRouteContext<{ id: string }>
      ): Promise<Response> {
        const read = requestOf(request);
        if (read instanceof Response) return read;
        const { id } = await context.params;
        const result = await handlers.getElement(id, {}, read.context);
        return jsonResponse(result);
      },
      async POST(
        request: NextRequest,
        context: NextRouteContext<{ id: string }>
      ): Promise<Response> {
        const read = requestOf(request);
        if (read instanceof Response) return read;
        const body = await bodyOf<ControlActionRequest>(request);
        if (body instanceof Response) return body;
        const { id } = await context.params;
        const result = await handlers.executeElementAction(id, body, read.context);
        return jsonResponse(result);
      },
    },
    components: {
      async GET(request?: NextRequest): Promise<Response> {
        const read = requestOf(request);
        if (read instanceof Response) return read;
        const result = await handlers.getComponents({}, read.context);
        return jsonResponse(result);
      },
    },
    component: {
      async GET(
        request: NextRequest,
        context: NextRouteContext<{ id: string }>
      ): Promise<Response> {
        const read = requestOf(request);
        if (read instanceof Response) return read;
        const { id } = await context.params;
        const result = await handlers.getComponent(id, {}, read.context);
        return jsonResponse(result);
      },
      // The same handler the catch-all route uses: the body becomes the
      // action request, and routing fields never become params.
      async POST(
        request: NextRequest,
        context: NextRouteContext<{ id: string; actionId: string }>
      ): Promise<Response> {
        const read = requestOf(request);
        if (read instanceof Response) return read;
        const body = await bodyOf<Record<string, unknown>>(request);
        if (body instanceof Response) return body;
        const { id, actionId } = await context.params;
        const result = await handlers.invokeComponentAction(id, actionId, body, read.context);
        return jsonResponse(result);
      },
    },
    /**
     * `POST /control/component/:id/action/:actionId/predict` (Phase 6) — ask
     * the twin, do not invoke.
     *
     * A sibling of `component.POST` rather than a branch inside it: the two
     * differ in what they DO, not in how they are addressed, and folding a
     * "predict or execute" flag into the invocation handler is how a caller
     * ends up invoking a destructive action while believing it asked a
     * question. A missing body is an empty request, not an error —
     * predicting with no params is a legitimate question. A body that is not
     * valid JSON is a 400, as on every other route.
     */
    componentActionPredict: {
      async POST(
        request: NextRequest,
        context: NextRouteContext<{ id: string; actionId: string }>
      ): Promise<Response> {
        const read = requestOf(request);
        if (read instanceof Response) return read;
        const body = await bodyOf<Record<string, unknown>>(request);
        if (body instanceof Response) return body;
        const { id, actionId } = await context.params;
        const result = await handlers.predictComponentAction(id, actionId, body, read.context);
        return jsonResponse(result);
      },
    },
    find: {
      async POST(request: NextRequest): Promise<Response> {
        const read = requestOf(request);
        if (read instanceof Response) return read;
        const body = await bodyOf<FindRequest>(request);
        if (body instanceof Response) return body;
        const result = await handlers.find(body, read.context);
        return jsonResponse(result);
      },
    },
    discover: {
      /**
       * @deprecated Use /control/find instead
       */
      async POST(request: NextRequest): Promise<Response> {
        const read = requestOf(request);
        if (read instanceof Response) return read;
        const body = await bodyOf<FindRequest>(request);
        if (body instanceof Response) return body;
        const result = await handlers.discover(body, read.context);
        return jsonResponse(result);
      },
    },
    snapshot: {
      async GET(request: NextRequest): Promise<Response> {
        const read = requestOf(request);
        if (read instanceof Response) return read;
        const url = queryValue(read.query, 'url');
        const targetTabId = queryValue(read.query, 'targetTabId');
        const skipSettle = queryValue(read.query, 'skipSettle');
        const settleTimeout = queryValue(read.query, 'settleTimeout');
        const result = await handlers.getControlSnapshot(
          { targetTabId, url, skipSettle, settleTimeout },
          read.context
        );
        return jsonResponse(result);
      },
    },
    workflows: {
      async GET(request?: NextRequest): Promise<Response> {
        const read = requestOf(request);
        if (read instanceof Response) return read;
        const result = await handlers.getWorkflows({}, read.context);
        return jsonResponse(result);
      },
    },
    workflow: {
      async POST(
        request: NextRequest,
        context: NextRouteContext<{ id: string }>
      ): Promise<Response> {
        const read = requestOf(request);
        if (read instanceof Response) return read;
        const body = await bodyOf<WorkflowRunRequest>(request);
        if (body instanceof Response) return body;
        const { id } = await context.params;
        const result = await handlers.runWorkflow(id, body, read.context);
        return jsonResponse(result);
      },
    },
  };
}

export function createDebugHandlers(handlers: UIBridgeServerHandlers) {
  return {
    actionHistory: {
      async GET(request: NextRequest): Promise<Response> {
        const read = requestOf(request);
        if (read instanceof Response) return read;
        const limit = queryValue(read.query, 'limit');
        const result = await handlers.getActionHistory(limit ? { limit } : {}, read.context);
        return jsonResponse(result);
      },
    },
    metrics: {
      async GET(request?: NextRequest): Promise<Response> {
        const read = requestOf(request);
        if (read instanceof Response) return read;
        const result = await handlers.getMetrics(read.context);
        return jsonResponse(result);
      },
    },
    highlight: {
      async POST(
        request: NextRequest,
        context: NextRouteContext<{ id: string }>
      ): Promise<Response> {
        const read = requestOf(request);
        if (read instanceof Response) return read;
        const { id } = await context.params;
        const result = await handlers.highlightElement(id, read.context);
        return jsonResponse(result);
      },
    },
  };
}

/**
 * Zero-config convenience wrapper for Next.js App Router.
 *
 * Creates a single route handler with server-safe stub implementations.
 * Read operations return empty data, or a refusal where empty would claim
 * something nobody measured; write operations return errors.
 *
 * For full control API access (live snapshots, element actions, AI search),
 * use the runtime injection proxy or implement a custom client-server relay.
 *
 * @example
 * ```ts
 * // app/api/ui-bridge/[...path]/route.ts
 * import { createUIBridgeHandler } from '@qontinui/ui-bridge/server';
 *
 * const handler = createUIBridgeHandler();
 *
 * export const GET = handler;
 * export const POST = handler;
 * export const DELETE = handler;
 * ```
 */
export function createUIBridgeHandler(config?: NextJSAdapterConfig): NextRouteHandler {
  const registry: RegistryLike = {
    getAllElements: () => [],
    getElement: () => undefined,
    getAllComponents: () => [],
    getComponent: () => undefined,
    createSnapshot: () =>
      ({
        timestamp: Date.now(),
        elements: [],
        components: [],
        workflows: [],
        activeRuns: [],
      }) as ReturnType<RegistryLike['createSnapshot']>,
  };

  const executor: ActionExecutorLike = {
    executeAction: async () => ({
      success: false,
      error: 'Server-side action execution not available. Use the runtime injection proxy.',
      timestamp: Date.now(),
    }),
    executeComponentAction: async () => ({
      success: false,
      error: 'Server-side action execution not available. Use the runtime injection proxy.',
      timestamp: Date.now(),
    }),
  };

  const handlers = createHandlers(registry, executor);
  const routeHandlers = createNextRouteHandlers(handlers, config);
  // All three handlers point to the same internal handleRequest function
  return routeHandlers.GET;
}

// SSE heartbeat interval (15 seconds)
const SSE_HEARTBEAT_INTERVAL_MS = 15_000;

// ============================================================================
// CDP Tab Discovery Routes
// ============================================================================

/**
 * Handle CDP tab discovery routes. Returns a Response if the route matches,
 * or null to fall through to relay / normal routing.
 */
async function handleCDPRoute(
  method: string,
  path: string,
  request: Request,
  cdp: CDPTabDiscovery
): Promise<Response | null> {
  // GET /tabs/cdp — list all Chrome tabs via CDP
  if (method === 'GET' && path === '/tabs/cdp') {
    if (!cdp.isEnabled()) {
      return jsonResponse(
        {
          success: false,
          error:
            'CDP not configured. Launch Chrome with --remote-debugging-port=9222 and set CDP_ENDPOINT env var.',
          code: 'CDP_DISABLED',
        },
        503
      );
    }
    const targets = await cdp.listTargets();
    return jsonResponse({
      success: true,
      data: { targets, endpoint: 'configured' },
      timestamp: Date.now(),
    });
  }

  // POST /tabs/cdp/new — open a new tab (must be checked before :targetId routes)
  if (method === 'POST' && path === '/tabs/cdp/new') {
    if (!cdp.isEnabled()) {
      return jsonResponse(
        { success: false, error: 'CDP not configured.', code: 'CDP_DISABLED' },
        503
      );
    }
    const body = await bodyOf<unknown>(request);
    if (body instanceof Response) return body;
    const rawUrl =
      body !== null && typeof body === 'object' ? (body as { url?: unknown }).url : undefined;
    const url = typeof rawUrl === 'string' ? rawUrl : undefined;
    const target = await cdp.openNewTab(url);
    return jsonResponse({ success: !!target, data: target, timestamp: Date.now() });
  }

  // POST /tabs/cdp/:targetId/activate
  const activateMatch = method === 'POST' && path.match(/^\/tabs\/cdp\/([^/]+)\/activate$/);
  if (activateMatch) {
    if (!cdp.isEnabled()) {
      return jsonResponse(
        { success: false, error: 'CDP not configured.', code: 'CDP_DISABLED' },
        503
      );
    }
    const targetId = decodeURIComponent(activateMatch[1]);
    const ok = await cdp.activateTarget(targetId);
    return jsonResponse({ success: ok, timestamp: Date.now() });
  }

  // POST /tabs/cdp/:targetId/close
  const closeMatch = method === 'POST' && path.match(/^\/tabs\/cdp\/([^/]+)\/close$/);
  if (closeMatch) {
    if (!cdp.isEnabled()) {
      return jsonResponse(
        { success: false, error: 'CDP not configured.', code: 'CDP_DISABLED' },
        503
      );
    }
    const targetId = decodeURIComponent(closeMatch[1]);
    const ok = await cdp.closeTarget(targetId);
    return jsonResponse({ success: ok, timestamp: Date.now() });
  }

  return null;
}

// ============================================================================
// Relay Routes
// ============================================================================

const RELAY_COMMAND_STREAM_HEARTBEAT_MS = 15_000;

/** The verified caller identity a relay route acts for, if any (§4.2). */
function relayCallerUserId(request: NextRequest): string | undefined {
  return (
    request.headers.get('x-caller-user-id') ?? request.headers.get('X-Caller-User-Id') ?? undefined
  );
}

/** `ownerCheck` dispatch options for the verified caller, if any. */
function tabOwnerCheck(request: NextRequest): { ownerCheck?: { userId: string } } {
  const userId = relayCallerUserId(request);
  return userId ? { ownerCheck: { userId } } : {};
}

/**
 * A tab another user owns answers exactly as a tab that does not exist:
 * TAB_NOT_FOUND, with no tab ids (per-user tab scoping, §4.2).
 */
function tabNotFoundResponse(): Response {
  return jsonResponse(
    {
      success: false,
      error:
        'tabId is not in connectedTabs. Use GET /tabs to discover live tab ids, ' +
        'or omit tabId to dispatch to the primary tab.',
      code: 'TAB_NOT_FOUND',
      timestamp: Date.now(),
    },
    404
  );
}

/**
 * The answer for a tab command (close / activate) that failed. A scoped caller
 * gets one answer for another user's tab and for a missing one (§4.2).
 */
function tabCommandErrorResponse(err: unknown, scoped: boolean): Response {
  const named = err as { name?: unknown; code?: unknown; message?: unknown };
  if (named?.name === 'OwnerMismatchError') return tabNotFoundResponse();
  if (scoped && named?.name === 'TabRoutingError' && named.code === 'TAB_NOT_FOUND') {
    return tabNotFoundResponse();
  }
  if (named?.name === 'TabRoutingError' && typeof named.code === 'string') {
    return jsonResponse(
      {
        success: false,
        error: String(named.message),
        code: named.code,
        timestamp: Date.now(),
      },
      named.code === 'TAB_STALE' ? 410 : 404
    );
  }
  // The relay was destroyed under the command (shutdown or hot reload): the
  // server is going away, which is a 503, not a 500 from the page.
  if (named?.name === 'RelayDestroyedError' && named.code === 'RELAY_DESTROYED') {
    return jsonResponse(
      {
        success: false,
        error: String(named.message),
        code: 'RELAY_DESTROYED',
        timestamp: Date.now(),
      },
      503
    );
  }
  const msg = err instanceof Error ? err.message : String(err);
  return jsonResponse({ success: false, error: msg, timestamp: Date.now() }, 500);
}

/**
 * Handle relay-specific routes. Returns a Response (or Promise<Response>)
 * if the route matches, or null to fall through to normal routing.
 */
function handleRelayRoute(
  method: string,
  path: string,
  request: NextRequest,
  query: RouteQuery,
  relay: CommandRelay,
  config: NextJSAdapterConfig
): Response | Promise<Response> | null {
  // GET /commands/stream — SSE command delivery to browser
  if (method === 'GET' && path === '/commands/stream') {
    return createCommandStreamResponse(request, query, relay);
  }

  // POST /commands — browser sends command responses
  if (method === 'POST' && path === '/commands') {
    return handleCommandResponse(request, relay);
  }

  // POST /heartbeat — browser heartbeat.
  //
  // Per-user tab scoping (§4.2, strict mode): the body MUST carry
  // `registrationMetadata: {userId, sessionId}`. A missing or malformed
  // envelope → HTTP 400 + `MISSING_REGISTRATION_METADATA`. No listener
  // entry / metadata is created in that case, and the next stale-tab
  // sweep will evict any SSE listener opened for this tabId. Backward
  // compatibility is NOT a goal — sibling SDKs are updated separately.
  if (method === 'POST' && path === '/heartbeat') {
    return (async () => {
      // Read through `readJsonBody` so the 10 MB cap holds here as on every
      // other route; an oversized body is a 413, any other unusable body the
      // heartbeat's own 400.
      const read = await readJsonBody(request);
      if (!read.ok && read.status === 413) {
        return jsonResponse(wrapError(read.message, 'INVALID_REQUEST'), 413);
      }
      if (!read.ok || read.body === undefined) {
        return jsonResponse(
          {
            success: false,
            error: 'heartbeat body required',
            code: 'MISSING_REGISTRATION_METADATA',
            timestamp: Date.now(),
          },
          400
        );
      }
      const body = read.body as Record<string, unknown> | null;

      const heartbeatTabId = typeof body?.tabId === 'string' ? (body.tabId as string) : undefined;

      // Strict ownership metadata enforcement.
      const rawMeta = body?.registrationMetadata as
        | { userId?: unknown; sessionId?: unknown }
        | undefined;
      const userId =
        typeof rawMeta?.userId === 'string' && rawMeta.userId.trim().length > 0
          ? (rawMeta.userId as string).trim()
          : undefined;
      const sessionId =
        typeof rawMeta?.sessionId === 'string' && rawMeta.sessionId.trim().length > 0
          ? (rawMeta.sessionId as string).trim()
          : undefined;
      if (!heartbeatTabId || !userId || !sessionId) {
        return jsonResponse(
          {
            success: false,
            error:
              'heartbeat requires tabId and registrationMetadata.{userId, sessionId} (strict mode)',
            code: 'MISSING_REGISTRATION_METADATA',
            timestamp: Date.now(),
          },
          400
        );
      }

      // Per-user tab scoping (§4.2): ownership may only be claimed/
      // transferred under an AUTH-PROVEN identity. `X-Caller-User-Id` is
      // injected by the consumer's auth gate from the authenticated
      // session (never a browser value); the body's `registrationMetadata
      // .userId` is caller-asserted. When the proven identity is present
      // it must match the claimed userId, otherwise the transfer is
      // refused and the prior owner stands — closing the "know a tabId,
      // steal the tab" takeover primitive. A tab streaming here under a
      // verified identity is claimable only by that identity; a re-login
      // reopens the stream under the new one (see `recordRegistration`).
      const callerUserId =
        request.headers.get('x-caller-user-id') ??
        request.headers.get('X-Caller-User-Id') ??
        undefined;
      const registration = relay.recordRegistration(
        heartbeatTabId,
        { userId, sessionId },
        {
          callerUserId,
          ...(typeof body?.streamId === 'string' ? { streamId: body.streamId as string } : {}),
        }
      );
      // A refused claim leaves the tab exactly as its owner left it: no
      // heartbeat time, url or title is taken from the refused request.
      if (registration.ownershipAssigned)
        relay.receiveHeartbeat(heartbeatTabId, {
          url: typeof body?.url === 'string' ? (body.url as string) : undefined,
          title: typeof body?.title === 'string' ? (body.title as string) : undefined,
          visibility:
            typeof body?.visibility === 'string' ? (body.visibility as string) : undefined,
        });

      // Report whether the FLEET holds an open command stream for this tabId:
      // a listener here, or another instance's hold per the bus (plan
      // 2026-11-08-ui-bridge-relay-client-drops-refused-results-and-heartbeats-silently,
      // D4) — a heartbeat that lands on an instance not holding the stream must
      // not read as a dropped one. The SDK uses this to detect silent
      // disconnects (e.g. when a client-side route change dropped the
      // EventSource without firing onerror) and recover by reopening the
      // stream. An unreadable bus is UNKNOWN, so the field is omitted.
      // A refused claim is not told whether the tab holds a stream: that would
      // answer for a tab the caller does not own.
      // The owner's beat names the stream its page holds; one this instance
      // does not know means the tab streams elsewhere (plan D7). The listener
      // here, delivering into nothing, is marked dead before the fleet read
      // below, so a dead local slot cannot answer for the tab.
      if (registration.ownershipAssigned) {
        relay.noteHeartbeatStream(
          heartbeatTabId,
          typeof body?.streamId === 'string' ? (body.streamId as string) : undefined
        );
      }
      const streamed = registration.ownershipAssigned
        ? await relay.isTabStreamedAnywhere(heartbeatTabId)
        : null;
      const tabRegistered = streamed === null ? undefined : streamed;
      // A scoped caller learns why only when it holds the tab's stream (a
      // stream id is sent down that stream alone). Any other reason would
      // tell a tab another user owns from one they are only streaming.
      const ownerChangeRejected =
        callerUserId && registration.rejectedReason !== 'STREAM_IDENTITY_CHANGED'
          ? 'OWNER_CHANGE_UNVERIFIED'
          : registration.rejectedReason;
      return jsonResponse({
        success: true,
        data: {
          received: true,
          ...(tabRegistered === undefined ? {} : { tabRegistered }),
          // Observability: signals an ownership claim/transfer was refused
          // (see `recordRegistration` for the rules). Not a fatal
          // heartbeat error — the loop continues; the tab simply keeps its
          // prior (or no) owner. Absent when ownership was assigned.
          ...(registration.ownershipAssigned
            ? {}
            : { ownershipAssigned: false, ownerChangeRejected }),
        },
        timestamp: Date.now(),
      });
    })();
  }

  // GET /health (also served at /status) — transport diagnostics + heartbeat freshness + discovery metadata
  //
  // Per-user tab scoping (§4.2): `/health` spreads the FULL transport
  // diagnostics, so it must be scoped by exactly the same mechanism as
  // `/tabs` — when the request carries `X-Caller-User-Id`, the diagnostics
  // are filtered to tabs owned by that user (tab ids, urls/titles,
  // ownership records, and in-flight command ids all included). Without
  // the header (trusted server-side / admin callers, and the localhost
  // discovery scanner) the unfiltered view is returned, as before.
  //
  // Prior to this, `/health` returned the global registry to EVERY
  // authenticated caller while `/tabs` scoped correctly — a cross-user
  // tab-id (and url/sessionId) enumeration leak that simply routed around
  // the `/tabs` gate.
  if (method === 'GET' && (path === '/health' || path === '/status')) {
    const healthCallerUserId =
      request.headers.get('x-caller-user-id') ?? request.headers.get('X-Caller-User-Id') ?? null;
    const diagnostics = relay.getTransportDiagnostics(
      healthCallerUserId ? { ownerCheck: { userId: healthCallerUserId } } : undefined
    );
    const response: Record<string, unknown> = {
      success: true,
      data: {
        responsive: healthCallerUserId
          ? relay.isAppResponsive({ ownerCheck: { userId: healthCallerUserId } })
          : relay.isAppResponsive(),
        lastHeartbeat: healthCallerUserId
          ? relay.getLastHeartbeat({ ownerCheck: { userId: healthCallerUserId } })
          : relay.getLastHeartbeat(),
        ...diagnostics,
      },
      timestamp: Date.now(),
    };
    // Include uiBridge metadata for app discovery scanner
    if (config.appInfo) {
      response.uiBridge = {
        ...config.appInfo,
        capabilities: ['control', 'renderLog', 'debug'],
      };
    }
    return jsonResponse(response);
  }

  // GET /tabs/wait — long-poll until at least one tab is connected.
  // Used by `@qontinui/ui-bridge-headless` and other test drivers that
  // launch a browser and want to block until the relay acknowledges
  // the new tab instead of racing it.
  //
  // Query params:
  //   ?timeoutMs=<ms>   default 30000, max 120000
  //   ?pollMs=<ms>      default 250, min 50
  //
  // Per-user tab scoping (§4.2): when the request carries
  // `X-Caller-User-Id`, the response is filtered to tabs owned by that
  // user. Without the header (trusted server-side / admin callers),
  // ALL tabs are returned. SECURITY: the header MUST be set by the
  // consumer's auth gate from the authenticated identity — NEVER trust a
  // value forwarded from the browser.
  //
  // Response (tab connected):
  //   { success: true, data: { tabs: [...], waitedMs: N }, timestamp }
  // Response (timeout):
  //   HTTP 504 { success: false, error: 'timeout', timestamp }
  if (method === 'GET' && path === '/tabs/wait') {
    const timeoutMs = Math.min(
      120_000,
      Math.max(100, Number.parseInt(queryValue(query, 'timeoutMs') ?? '30000', 10) || 30_000)
    );
    const pollMs = Math.max(50, Number.parseInt(queryValue(query, 'pollMs') ?? '250', 10) || 250);
    const callerUserId =
      request.headers.get('x-caller-user-id') ?? request.headers.get('X-Caller-User-Id') ?? null;
    return (async () => {
      const startedAt = Date.now();
      const deadline = startedAt + timeoutMs;
      while (Date.now() < deadline) {
        const diag = relay.getTransportDiagnostics();
        // A caller's own tabs that hold an open transport: `listOwnedTabs`
        // also lists a dead slot, which dispatch parks on (stream-slot.ts).
        const open = new Set([...diag.connectedTabs, ...diag.wsClientIds]);
        const visibleIds = callerUserId
          ? relay.listOwnedTabs(callerUserId).filter((id) => open.has(id))
          : diag.connectedTabs;
        if (visibleIds.length > 0) {
          // A scoped caller's primary is the tab its own unpinned command
          // reaches, as its `/health` reports, not the global primary.
          const primaryTabId = callerUserId
            ? relay.ownedPrimaryTabId(callerUserId)
            : diag.primaryTabId;
          const tabs = visibleIds.map((tabId) => ({
            tabId,
            ...(diag.tabMetadata[tabId] || {}),
            lastHeartbeat: diag.tabHeartbeats[tabId] ?? null,
            isPrimary: tabId === primaryTabId,
            isDemoted: diag.demotedTabs.includes(tabId),
          }));
          return jsonResponse({
            success: true,
            data: { tabs, waitedMs: Date.now() - startedAt },
            timestamp: Date.now(),
          });
        }
        await new Promise((resolve) => setTimeout(resolve, pollMs));
      }
      return jsonResponse(
        {
          success: false,
          error: 'timeout',
          data: { timeoutMs, waitedMs: Date.now() - startedAt },
          timestamp: Date.now(),
        },
        504
      );
    })();
  }

  // GET /tabs — connected tab info with metadata.
  // Query params:
  //   ?detailed=true     Issue a per-tab `getTabInfo` round-trip to enrich
  //                      each entry with the live URL/pathname/title.
  //   ?activeOnly=true   Item #15 — return only tabs whose last heartbeat
  //                      falls within `tabActiveWindowMs`. Use this BEFORE
  //                      pinning a command with `?tabId=<id>` to avoid
  //                      racing the next stale-tab sweep.
  //
  // Per-user tab scoping (§4.2): when the request carries
  // `X-Caller-User-Id`, the response is filtered to tabs owned by that
  // user. Without the header (trusted server-side / admin callers),
  // ALL tabs are returned. SECURITY: the header MUST be set by the
  // consumer's auth gate from the authenticated identity — NEVER trust a
  // value forwarded from the browser.
  if (method === 'GET' && path === '/tabs') {
    const detailed = queryValue(query, 'detailed') === 'true';
    const activeOnly = queryValue(query, 'activeOnly') === 'true';
    const callerUserId =
      request.headers.get('x-caller-user-id') ?? request.headers.get('X-Caller-User-Id') ?? null;
    const diag = relay.getTransportDiagnostics();
    // A scoped caller's primary is the tab its own unpinned command reaches,
    // as its `/health` reports, not the global primary.
    const primaryTabId = callerUserId ? relay.ownedPrimaryTabId(callerUserId) : diag.primaryTabId;
    const ownedSet = callerUserId ? new Set(relay.listOwnedTabs(callerUserId)) : null;
    const baseIds = activeOnly ? diag.activeTabs : diag.connectedTabs;
    const tabIds = ownedSet ? baseIds.filter((id) => ownedSet.has(id)) : baseIds;
    const activeSet = new Set(diag.activeTabs);
    if (detailed) {
      return (async () => {
        // Only the caller's own tabs are asked (§4.2); with no identity, all.
        const tabInfos = await relay.getTabsWithInfo(ownedSet ? [...ownedSet] : undefined);
        const filtered = tabInfos.filter((info) => {
          if (activeOnly && !activeSet.has(info.tabId)) return false;
          if (ownedSet && !ownedSet.has(info.tabId)) return false;
          return true;
        });
        const tabs = filtered.map((info) => ({
          ...info,
          ...(diag.tabMetadata[info.tabId] || {}),
          lastHeartbeat: diag.tabHeartbeats[info.tabId] ?? null,
          isPrimary: info.tabId === primaryTabId,
          isDemoted: diag.demotedTabs.includes(info.tabId),
          isActive: activeSet.has(info.tabId),
        }));
        return jsonResponse({
          success: true,
          data: { tabs, tabActiveWindowMs: diag.tabActiveWindowMs },
          timestamp: Date.now(),
        });
      })();
    }
    const tabs = tabIds.map((tabId) => ({
      tabId,
      ...(diag.tabMetadata[tabId] || {}),
      lastHeartbeat: diag.tabHeartbeats[tabId] ?? null,
      isPrimary: tabId === primaryTabId,
      isDemoted: diag.demotedTabs.includes(tabId),
      isActive: activeSet.has(tabId),
    }));
    return jsonResponse({
      success: true,
      data: { tabs, tabActiveWindowMs: diag.tabActiveWindowMs },
      timestamp: Date.now(),
    });
  }

  // POST /tabs/:tabId/activate — focus a specific tab
  if (method === 'POST' && path.match(/^\/tabs\/([^/]+)\/activate$/)) {
    const targetTabId = decodeURIComponent(path.split('/')[2]);
    return (async () => {
      try {
        const result = await relay.queueCommand(
          'tabActivate',
          {},
          {
            targetTabId,
            ...tabOwnerCheck(request),
          }
        );
        return jsonResponse({ success: true, data: result, timestamp: Date.now() });
      } catch (err: unknown) {
        return tabCommandErrorResponse(err, relayCallerUserId(request) !== undefined);
      }
    })();
  }

  // POST /tabs/:tabId/close — request a tab to close
  if (method === 'POST' && path.match(/^\/tabs\/([^/]+)\/close$/)) {
    const targetTabId = decodeURIComponent(path.split('/')[2]);
    return (async () => {
      try {
        const result = await relay.queueCommand(
          'tabClose',
          {},
          {
            targetTabId,
            ...tabOwnerCheck(request),
          }
        );
        return jsonResponse({ success: true, data: result, timestamp: Date.now() });
      } catch (err: unknown) {
        return tabCommandErrorResponse(err, relayCallerUserId(request) !== undefined);
      }
    })();
  }

  return null;
}

/**
 * SSE stream that delivers commands from the relay to browser tabs. The
 * server owns its end (stream-lease.ts): it rotates a stream whose client
 * declared `rotate`, closes any other at the legacy lease, and tells the relay
 * of every end it hears, so a tab's listener never outlives its stream unseen.
 */
async function createCommandStreamResponse(
  request: NextRequest,
  query: RouteQuery,
  relay: CommandRelay
): Promise<Response> {
  const tabId = queryValue(query, 'tabId');
  const client = readStreamClient(queryParams(query));
  const encoder = new TextEncoder();
  const callerUserId = relayCallerUserId(request);

  // Per-user tab scoping (§4.2): a verified caller streams for a named tab
  // that is not another user's. The stream is opened before the response is
  // built, so a refusal is an ordinary error answer rather than a stream.
  if (callerUserId && !tabId) {
    return jsonResponse(
      {
        success: false,
        error: 'A command stream opened for a verified caller must name its tab (?tabId=).',
        code: 'TAB_ID_REQUIRED',
        timestamp: Date.now(),
      },
      400
    );
  }
  // Whether another instance holds this tab's stream decides whether another
  // user's heartbeat-only record here may be set aside (`openCommandStream`).
  // Asked only when such a record exists: it costs a bus round trip.
  const recordedOwner = callerUserId && tabId ? relay.getOwnership(tabId) : null;
  const streamedElsewhere =
    tabId && recordedOwner && recordedOwner.userId !== callerUserId
      ? await relay.isTabStreamedElsewhere(tabId)
      : undefined;
  // The client went away during that round trip: open nothing for it, or a
  // listener nobody reads would bind the tab until its lease noticed.
  if (request.signal.aborted) return new Response(null, { status: 499 });
  let controllerRef: ReadableStreamDefaultController<Uint8Array> | null = null;
  // Frames written before the stream starts (a flush of commands parked for
  // this tab happens while it opens); they follow the `connected` event.
  const early: Uint8Array[] = [];
  let opened: CommandStreamHandle | null = null;
  const lease = new CommandStreamLease({
    tabId,
    rotate: client.caps.includes('rotate'),
    timings: relay.streamLeaseTimings,
    // Keep-alive, and the client's throttle-immune heartbeat clock: a NAMED
    // `ping` event with a `data:` payload, because the client cannot keep its
    // own clock (browsers clamp a hidden tab's `setInterval` to ~1/min) and
    // beats in response to it instead (see `relay-client.ts`). An older
    // `fetch`-based client parses the payload, matches neither `connected`
    // nor `commandId && action`, and ignores it; an `EventSource` client's
    // `onmessage` never sees a named event.
    pingIntervalMs: RELAY_COMMAND_STREAM_HEARTBEAT_MS,
    sink: {
      enqueue: (frame) => {
        const bytes = encoder.encode(frame);
        if (controllerRef) controllerRef.enqueue(bytes);
        else early.push(bytes);
      },
      desiredSize: () => controllerRef?.desiredSize ?? null,
      close: () => controllerRef?.close(),
    },
    // A death mid-life parks the tab's slot for its next stream; a lease
    // close awaits the tab's return; a replacement leaves nothing to hold
    // (stream-slot.ts).
    onEnd: (reason) => {
      if (!opened) return;
      const action = slotActionForEnd(reason);
      if (action === 'park') opened.park(reason);
      else if (action === 'await-return') opened.closedAtLease(reason);
      else opened.unsubscribe();
    },
    onRotate: () => opened?.rotated(),
  });
  try {
    opened = relay.openCommandStream(
      // `false` when the write failed: the relay then counts no delivery.
      (command) => lease.write(`data: ${JSON.stringify(command)}\n\n`),
      tabId,
      callerUserId,
      {
        close: () => lease.end('replaced'),
        caps: client.caps,
        ...(client.clientInstanceId ? { clientInstanceId: client.clientInstanceId } : {}),
        ...(streamedElsewhere === undefined ? {} : { streamedElsewhere }),
      }
    );
  } catch (err) {
    if ((err as { name?: unknown })?.name === 'OwnerMismatchError') return tabNotFoundResponse();
    throw err;
  }
  const { streamId } = opened;
  lease.streamId = streamId;

  const stream = new ReadableStream<Uint8Array>(
    {
      start(controller) {
        controllerRef = controller;
        // Initial connection event. `streamId` names this stream: the client
        // presents it with every command result it posts back.
        const connected = {
          type: 'connected',
          buildId: relay.buildId,
          streamId,
          timestamp: Date.now(),
        };
        lease.write(`data: ${JSON.stringify(connected)}\n\n`);
        for (const bytes of early.splice(0)) controller.enqueue(bytes);
        lease.start();
        request.signal.addEventListener('abort', () => lease.end('abort'));
        // An abort that fired before this listener was added is not replayed.
        if (request.signal.aborted) lease.end('abort');
      },
      // The consumer cancelled: heard now, not at the next enqueue.
      cancel() {
        lease.end('cancel');
      },
    },
    { highWaterMark: STREAM_HIGH_WATER_MARK }
  );

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    },
  });
}

/** `value` when it is a non-empty string; `undefined` otherwise. */
function stringOrUndefined(value: unknown): string | undefined {
  return typeof value === 'string' && value ? value : undefined;
}

/** A result the relay refused (wrong tab, stream or owner): 403. */
function commandResponseRefusedResponse(): Response {
  return jsonResponse(
    {
      success: false,
      error: 'This result does not come from the stream the command was delivered on.',
      code: 'COMMAND_RESPONSE_REFUSED',
      timestamp: Date.now(),
    },
    403
  );
}

/**
 * Handle command responses from the browser (POST /commands): 200 when the
 * result settled or was forwarded, 403 `COMMAND_RESPONSE_REFUSED` when the
 * responder may not settle it, 404 `COMMAND_UNKNOWN` when no instance awaits it.
 */
async function handleCommandResponse(request: NextRequest, relay: CommandRelay): Promise<Response> {
  // Read through `readJsonBody` so the 10 MB cap holds here as on every other
  // route: an oversized result is a 413, never buffered whole.
  const read = await readJsonBody(request);
  if (!read.ok && read.status === 413) {
    return jsonResponse(wrapError(read.message, 'INVALID_REQUEST'), 413);
  }
  try {
    if (!read.ok || read.body === undefined) throw new Error('no usable body');
    const body = read.body as Record<string, unknown>;
    const { commandId, success: ok, result, error: errorMsg, tabId: responseTabId } = body;

    if (typeof commandId !== 'string' || !commandId) {
      return jsonResponse(
        {
          success: false,
          error: commandId ? 'Invalid commandId' : 'Missing commandId',
          timestamp: Date.now(),
        },
        400
      );
    }

    // Per-user tab scoping (§4.2): a result settles a command only when it
    // comes from the tab the command went to, presents that stream's id (when
    // it presents one), and is posted by the tab's verified owner. The relay
    // applies that check itself, before it settles, forwards or reads the
    // command registry, and answers `refused`.
    const tabId = typeof responseTabId === 'string' ? responseTabId : undefined;
    const responder = {
      streamId: typeof body.streamId === 'string' ? (body.streamId as string) : undefined,
      callerUserId: relayCallerUserId(request),
    };
    const outcome = ok
      ? await relay.resolveCommand(commandId, result, tabId, responder)
      : await relay.rejectCommand(
          commandId,
          stringOrUndefined(errorMsg) ||
            stringOrUndefined((result as { error?: unknown } | null)?.error) ||
            'Unknown error',
          tabId,
          responder,
          // The tab's own verdict (the dispatcher's envelope), so the caller is
          // answered with its code and failureDetails, not the message alone.
          result
        );

    if (outcome === 'refused') return commandResponseRefusedResponse();
    // No instance awaits the command (plan 2026-11-08 relay-client, D2): the
    // result was not published, and the tab is told so rather than 200.
    if (outcome === 'unknown') {
      return jsonResponse(
        {
          success: false,
          code: 'COMMAND_UNKNOWN',
          error: 'No relay instance is awaiting this command.',
          timestamp: Date.now(),
        },
        404
      );
    }
    return jsonResponse({ success: true, timestamp: Date.now() });
  } catch {
    return jsonResponse(
      { success: false, error: 'Invalid request body', timestamp: Date.now() },
      400
    );
  }
}

/**
 * Create an SSE streaming response for the Next.js adapter.
 * Follows the same pattern as the web app's command stream route.
 */
function createSSEStreamResponse(
  request: NextRequest,
  query: RouteQuery,
  sseManager: SSEManager,
  typeFilterOverride?: string
): Response {
  const typeFilter = typeFilterOverride ?? queryValue(query, 'types');
  const elementFilter = queryValue(query, 'elements');
  const encoder = new TextEncoder();

  const stream = new ReadableStream({
    start(controller) {
      let clientId: string | null = null;
      let heartbeat: ReturnType<typeof setInterval> | null = null;
      let closed = false;

      const cleanup = () => {
        if (closed) return;
        closed = true;
        if (heartbeat) {
          clearInterval(heartbeat);
          heartbeat = null;
        }
        if (clientId) {
          sseManager.removeClient(clientId);
          clientId = null;
        }
      };

      // Register SSE client with the manager
      clientId = sseManager.addClient(
        (data: string) => {
          try {
            controller.enqueue(encoder.encode(data));
            return true;
          } catch {
            cleanup();
            return false;
          }
        },
        () => {
          cleanup();
          try {
            controller.close();
          } catch {
            /* already closed */
          }
        },
        typeFilter,
        elementFilter
      );

      // Heartbeat to keep connection alive and detect dead connections
      heartbeat = setInterval(() => {
        try {
          controller.enqueue(encoder.encode(`: heartbeat\n\n`));
        } catch {
          cleanup();
        }
      }, SSE_HEARTBEAT_INTERVAL_MS);

      // Clean up when the client disconnects
      request.signal.addEventListener('abort', () => {
        cleanup();
        try {
          controller.close();
        } catch {
          /* already closed */
        }
      });
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    },
  });
}
