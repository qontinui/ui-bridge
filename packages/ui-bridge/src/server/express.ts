/**
 * Express Adapter
 *
 * Express.js middleware for UI Bridge server.
 */

import type { Router, Request, Response, NextFunction } from 'express';
import type {
  UIBridgeServerConfig,
  UIBridgeServerHandlers,
  APIResponse,
  RouteDefinition,
  CORSOptions,
} from './types';
import { UI_BRIDGE_ROUTES } from './types';
import { queryAndContextArgs, typedRouteQuery, withoutReservedCaller } from './reserved-caller';
import { routeCatalogResponse } from './route-catalog';
import { scopedCallerRefusal } from './scoped-refusal';
import { mapInternalErrorCode } from '../diagnostics';
import type { SSEManager } from './sse-handler';
import {
  queryValue,
  readRouteQuery,
  searchParamsOfTarget,
  type RouteQueryRead,
} from './request-query';
import {
  MAX_BODY_BYTES,
  discardRest,
  dropIfConnectionEnded,
  interpretJsonBody,
} from './request-body';

/**
 * Express-specific configuration
 */
export interface ExpressAdapterConfig extends UIBridgeServerConfig {
  /** Use JSON body parser (if not already configured) */
  useBodyParser?: boolean;
  /** SSE manager for streaming events (pass to enable GET /control/events/stream) */
  sseManager?: SSEManager;
}

/**
 * Create CORS middleware
 */
function createCORSMiddleware(options: CORSOptions | boolean) {
  const corsOptions: CORSOptions =
    typeof options === 'boolean'
      ? { origin: options, methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'] }
      : options;

  return (req: Request, res: Response, next: NextFunction) => {
    // Origin
    if (corsOptions.origin === true) {
      res.setHeader('Access-Control-Allow-Origin', '*');
    } else if (typeof corsOptions.origin === 'string') {
      res.setHeader('Access-Control-Allow-Origin', corsOptions.origin);
    } else if (Array.isArray(corsOptions.origin)) {
      const origin = req.headers.origin;
      if (origin && corsOptions.origin.includes(origin)) {
        res.setHeader('Access-Control-Allow-Origin', origin);
      }
    }

    // Methods
    if (corsOptions.methods) {
      res.setHeader('Access-Control-Allow-Methods', corsOptions.methods.join(', '));
    }

    // Headers
    if (corsOptions.headers) {
      res.setHeader('Access-Control-Allow-Headers', corsOptions.headers.join(', '));
    } else {
      res.setHeader(
        'Access-Control-Allow-Headers',
        'Content-Type, Authorization, X-Requested-With'
      );
    }

    // Credentials
    if (corsOptions.credentials) {
      res.setHeader('Access-Control-Allow-Credentials', 'true');
    }

    // Max age
    if (corsOptions.maxAge) {
      res.setHeader('Access-Control-Max-Age', String(corsOptions.maxAge));
    }

    // Handle preflight
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }

    next();
  };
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
 * The request's query, through the one reader (`request-query.ts`). It reads
 * the request target itself rather than Express's parsed query object, so the
 * host app's query parser (qs on Express 4, `query parser` settings) never
 * decides what a query means: `?a[b]=1` and `?k[]=1` stay literal keys, as on
 * every adapter.
 */
function readQueryOf(req: Request): RouteQueryRead {
  return readRouteQuery(searchParamsOfTarget(req.originalUrl ?? req.url ?? ''));
}

/** Answer a query the reader refused: 400 `INVALID_REQUEST`, naming the key. */
function refuseQuery(res: Response, read: { message: string }): void {
  res.status(400).json(wrapError(read.message, 'INVALID_REQUEST'));
}

/**
 * Read a JSON request body by the standalone server's rules (`parseBody` in
 * standalone.ts), so a body means the same thing through every adapter:
 *
 * - over `MAX_BODY_BYTES` (declared or read) is a 413, and the rest of the
 *   upload is discarded unread (`discardRest` in request-body.ts) rather than
 *   the connection being closed under it: a close with request bytes still
 *   unread is a TCP reset, which on Windows destroys the 413 before the
 *   client reads it;
 * - an empty or whitespace-only body is no body (the route supplies `{}`);
 * - any JSON value parses, top-level primitives included;
 * - a body that does not parse is a 400 when it is declared JSON (`/json`,
 *   `+json`) or undeclared, and no body when it is declared as another type.
 *
 * A body a parser earlier in the stack already read, or a stream it already
 * consumed, is left alone.
 */
function jsonBody() {
  return (req: Request, res: Response, next: NextFunction) => {
    const raw = req as unknown as { _body?: boolean; body?: unknown };
    const length = req.headers['content-length'];
    const hasBody =
      req.headers['transfer-encoding'] !== undefined || (length !== undefined && length !== '0');
    // A stream an earlier middleware already consumed will never emit 'end'
    // again: skip it rather than wait on it.
    if (raw._body || !hasBody || req.readableEnded) {
      next();
      return;
    }
    // `alreadyRead`: the body bytes read before the refusal, so discardRest
    // measures what is still to come of a declared length. discardRest goes
    // first: it may set the 413's keep-alive before the head is written.
    const tooLarge = (alreadyRead: number) => {
      discardRest(req, res, { alreadyRead });
      res.status(413).json(wrapError('Request body too large', 'INVALID_REQUEST'));
    };
    if (Number(length) > MAX_BODY_BYTES) {
      tooLarge(0);
      return;
    }
    const chunks: Buffer[] = [];
    let bytes = 0;
    let settled = false;
    req.on('data', (chunk: string | Buffer) => {
      if (settled) return;
      const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
      bytes += buf.length;
      if (bytes > MAX_BODY_BYTES) {
        settled = true;
        // Free what was read; the rest of the upload is discarded unread.
        chunks.length = 0;
        tooLarge(bytes);
        return;
      }
      chunks.push(buf);
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      raw._body = true;
      const read = interpretJsonBody(
        Buffer.concat(chunks).toString('utf8'),
        req.headers['content-type']
      );
      if (!read.ok) {
        res.status(read.status).json(wrapError(read.message, 'INVALID_REQUEST'));
        return;
      }
      if (read.body !== undefined) raw.body = read.body;
      next();
    });
    req.on('error', () => {
      if (settled) return;
      settled = true;
      res.status(400).json(wrapError('Request body could not be read', 'INVALID_REQUEST'));
    });
    // Restart a stream an earlier middleware paused; a no-op otherwise.
    req.resume();
  };
}

/**
 * Run nothing for a request on a connection the server has already ended: a
 * request pipelined behind a refused upload (see `dropIfConnectionEnded`).
 */
function dropOnEndedConnection() {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (dropIfConnectionEnded(req)) return;
    next();
  };
}

/**
 * Create Express router with UI Bridge routes
 */
export function createExpressRouter(
  handlers: Partial<UIBridgeServerHandlers>,
  config: ExpressAdapterConfig = {}
): Router {
  // Dynamic import to avoid bundling Express if not used

  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const express = require('express');
  const router: Router = express.Router();

  router.use(dropOnEndedConnection());

  // Add CORS middleware if configured
  if (config.cors) {
    router.use(createCORSMiddleware(config.cors));
  }

  // Add body parser if requested: the standalone server's rules, not
  // `express.json()` (100 KB default, strict mode, `application/json` only).
  if (config.useBodyParser) {
    router.use(jsonBody());
  }

  // Add authentication middleware if configured
  if (config.authenticate) {
    router.use(async (req: Request, res: Response, next: NextFunction) => {
      try {
        const authenticated = await config.authenticate!(req);
        if (!authenticated) {
          res.status(401).json(wrapError('Unauthorized', 'UNAUTHORIZED'));
          return;
        }
        next();
      } catch (error) {
        res.status(500).json(wrapError(error as Error, 'AUTH_ERROR'));
      }
    });
  }

  // Endpoint discovery (`./route-catalog.ts`).
  router.get('/_routes', (_req: Request, res: Response) => {
    res.json(routeCatalogResponse());
  });

  // Register routes
  for (const route of UI_BRIDGE_ROUTES) {
    const method = route.method.toLowerCase() as 'get' | 'post' | 'put' | 'delete' | 'patch';
    const path = route.path;
    const handlerName = route.handler as keyof UIBridgeServerHandlers;
    const handler = handlers[handlerName];

    if (!handler) {
      console.warn(`Handler not found for route: ${route.method} ${route.path}`);
      continue;
    }

    router[method](
      path,
      createRouteHandler(route, handler as (...args: unknown[]) => Promise<APIResponse<unknown>>)
    );
  }

  // SSE streaming endpoint (outside normal route pattern — holds connection open)
  if (config.sseManager) {
    const sse = config.sseManager;
    router.get('/control/events/stream', (req: Request, res: Response) => {
      const read = readQueryOf(req);
      if (!read.ok) {
        refuseQuery(res, read);
        return;
      }
      // Events name no tab or user: refused to a scoped caller (scoped-refusal.ts).
      if (typeof req.headers['x-caller-user-id'] === 'string') {
        res.status(403).json(scopedCallerRefusal('This event stream'));
        return;
      }
      // Set SSE headers
      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('Connection', 'keep-alive');
      res.setHeader('X-Accel-Buffering', 'no'); // Disable nginx buffering
      res.flushHeaders();

      const types = queryValue(read.query, 'types');
      const elements = queryValue(read.query, 'elements');

      const clientId = sse.addClient(
        (data: string) => res.write(data),
        () => {
          if (!res.writableEnded) res.end();
        },
        types,
        elements
      );

      // Clean up on disconnect
      req.on('close', () => {
        sse.removeClient(clientId);
      });
    });

    // Change observation SSE stream — filters to snapshot:changed events only
    router.get('/control/changes/stream', (changesReq: Request, changesRes: Response) => {
      const read = readQueryOf(changesReq);
      if (!read.ok) {
        refuseQuery(changesRes, read);
        return;
      }
      if (typeof changesReq.headers['x-caller-user-id'] === 'string') {
        changesRes.status(403).json(scopedCallerRefusal('This event stream'));
        return;
      }
      changesRes.setHeader('Content-Type', 'text/event-stream');
      changesRes.setHeader('Cache-Control', 'no-cache');
      changesRes.setHeader('Connection', 'keep-alive');
      changesRes.setHeader('X-Accel-Buffering', 'no');
      changesRes.flushHeaders();

      const clientId = sse.addClient(
        (data: string) => changesRes.write(data),
        () => {
          if (!changesRes.writableEnded) changesRes.end();
        },
        'snapshot:changed' // Pre-filter to change events only
      );

      changesReq.on('close', () => {
        sse.removeClient(clientId);
      });
    });
  }

  return router;
}

/**
 * Create a route handler from a route definition
 */
function createRouteHandler(
  route: RouteDefinition,
  handler: (...args: unknown[]) => Promise<APIResponse<unknown>>
) {
  return async (req: Request, res: Response) => {
    try {
      // The query, read once before anything uses it, the tab pin included.
      // A repeated scalar key is refused here (`request-query.ts`).
      const read = readQueryOf(req);
      if (!read.ok) {
        refuseQuery(res, read);
        return;
      }

      // Extract params
      const args: unknown[] = [];

      if (route.params) {
        for (const param of route.params) {
          args.push(req.params[param]);
        }
      }

      // Item #4 — per-tab routing. Sniff `tabId` from query, header, and
      // body, then thread it into whichever arg the handler accepts. Body
      // wins if it already has `tabId` (caller knew what they wanted);
      // otherwise query > header. Header name matches the Next.js adapter.
      const queryTabId =
        queryValue(read.query, 'tabId') || queryValue(read.query, 'targetTabId') || undefined;
      const headerTabId =
        (typeof req.headers['x-ui-bridge-tab-id'] === 'string'
          ? (req.headers['x-ui-bridge-tab-id'] as string)
          : undefined) ?? undefined;
      const externalTabId = queryTabId || headerTabId;

      // Per-user tab scoping (§4.2): mirror the Next.js adapter's
      // X-Caller-User-Id sniff so the trusted-identity-bound `context`
      // reaches every relay-dispatching handler — even the zero-arg ones
      // (captureSnapshot, clearRenderLog, getElementState, …) whose body
      // / query splice can't carry `__callerUserId`.
      const headerCallerUserId =
        (typeof req.headers['x-caller-user-id'] === 'string'
          ? (req.headers['x-caller-user-id'] as string)
          : undefined) ?? undefined;

      // Add body when the route declares one. See nextjs.ts for the
      // per-user-scoping rationale (POST routes without `bodyRequired`
      // are context-only handlers whose signatures end at the trailing
      // `context?: HandlerContext` arg).
      if (route.bodyRequired) {
        // A request-supplied `__callerUserId` never survives: the verified
        // header below is the only source (see nextjs.ts, reserved-caller.ts).
        // A request with no body still hands the handler an object, as the
        // Next.js and standalone adapters do: Express leaves `req.body`
        // undefined then.
        let body = withoutReservedCaller(req.body ?? {});
        if (
          externalTabId &&
          body !== null &&
          typeof body === 'object' &&
          !Array.isArray(body) &&
          (body as Record<string, unknown>).tabId === undefined &&
          (body as Record<string, unknown>).targetTabId === undefined
        ) {
          body = { ...(body as Record<string, unknown>), tabId: externalTabId };
        } else if (!body && externalTabId) {
          body = { tabId: externalTabId };
        }
        if (
          headerCallerUserId &&
          body !== null &&
          typeof body === 'object' &&
          !Array.isArray(body)
        ) {
          body = { ...(body as Record<string, unknown>), __callerUserId: headerCallerUserId };
        } else if (!body && headerCallerUserId) {
          body = { __callerUserId: headerCallerUserId };
        }
        args.push(body);
      }

      // The query object when the route's handler takes one, EMPTY
      // included, and never otherwise. See nextjs.ts for why (and for why
      // `__callerUserId` is NOT spliced into the query).
      // A key the route declares in `queryTypes` reaches the handler as its
      // number or boolean, or the request is refused, naming it
      // (`typedRouteQuery`).
      let query: Record<string, unknown> | undefined;
      if (route.queryRequired) {
        const typed = typedRouteQuery<Record<string, unknown>>(route, read.query);
        if (!typed.ok) {
          refuseQuery(res, typed);
          return;
        }
        query = typed.query;
        if (externalTabId && query.tabId === undefined && query.targetTabId === undefined) {
          query.tabId = externalTabId;
        }
      }

      // Per-user tab scoping (§4.2) — the context arg. The adapter ALWAYS
      // supplies it so zero-arg / id-only handlers (captureSnapshot,
      // clearRenderLog, getElementState(id)) — whose signatures can't carry
      // __callerUserId in the body/query — still enforce ownership when
      // X-Caller-User-Id is present. Adds NO overhead when the header is
      // absent (context.callerUserId undefined → relay falls back to
      // primary-tab dispatch). It follows the query, except on a
      // `queryAfterContext` route (`queryAndContextArgs`).
      // The pin rides in the context too, for the handlers that take no body
      // or query (see nextjs.ts).
      args.push(
        ...queryAndContextArgs(route, query, {
          callerUserId: headerCallerUserId,
          ...(externalTabId ? { targetTabId: externalTabId } : {}),
        })
      );

      const result = await handler(...args);
      // Honor APIResponse.httpStatus for endpoints that need 4xx semantics
      // (e.g. Phase 2.1 `/control/element/:id/expect` → 422 on assertion
      // failure). Strip the hint from the body so the envelope shape stays
      // stable for consumers that only know the default 200 contract.
      const httpStatus =
        typeof (result as APIResponse<unknown>).httpStatus === 'number'
          ? (result as APIResponse<unknown>).httpStatus
          : undefined;
      let body: unknown = result;
      if (httpStatus !== undefined) {
        const { httpStatus: _omit, ...rest } = result as APIResponse<unknown>;
        body = rest;
        res.status(httpStatus).json(body);
      } else {
        res.json(body);
      }
    } catch (error) {
      res.status(500).json(wrapError(error as Error, 'INTERNAL_ERROR'));
    }
  };
}

/**
 * Create Express app with UI Bridge routes
 *
 * Convenience function that creates a complete Express app with UI Bridge.
 */
export function createExpressApp(
  handlers: Partial<UIBridgeServerHandlers>,
  config: ExpressAdapterConfig = {}
): unknown {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const express = require('express');
  const app = express();

  app.use(dropOnEndedConnection());
  app.use(jsonBody());

  const basePath = config.basePath || '/ui-bridge';
  const router = createExpressRouter(handlers, { ...config, useBodyParser: false });

  app.use(basePath, router);

  // Health check (also served at /status)
  app.get(['/health', '/status'], (_req: Request, res: Response) => {
    res.json({ status: 'ok', timestamp: Date.now() });
  });

  return app;
}

/**
 * Express middleware that adds UI Bridge to an existing app
 */
export function uiBridgeMiddleware(
  handlers: Partial<UIBridgeServerHandlers>,
  config: ExpressAdapterConfig = {}
): Router {
  return createExpressRouter(handlers, config);
}
