/**
 * Standalone Server
 *
 * Standalone HTTP server for UI Bridge that can run independently.
 * Supports both HTTP and WebSocket connections.
 */

import type {
  UIBridgeServerConfig,
  UIBridgeServerHandlers,
  APIResponse,
  WebSocketMessage,
} from './types';
import { UI_BRIDGE_ROUTES } from './types';
import { safeJsonStringify } from '../core/wire-json';
import { mapInternalErrorCode } from '../diagnostics';
import { UIBridgeWSHandler, type WebSocketLike } from './websocket-handler';
import { createWSStreamBroadcast } from './ws-stream-adapter';
import { SSEManager } from './sse-handler';
import { queryAndContextArgs, typedRouteQuery, withoutReservedCaller } from './reserved-caller';
import { routeCatalogResponse } from './route-catalog';
import { scopedCallerRefusal } from './scoped-refusal';
import {
  MAX_BODY_BYTES,
  discardRest,
  dropIfConnectionEnded,
  interpretJsonBody,
} from './request-body';
import { queryValue, readRouteQuery } from './request-query';
import type { BridgeEvent } from '../core';
import { SDK_VERSION } from './sdk-version';

/**
 * Standalone server configuration
 */
export interface StandaloneServerConfig extends UIBridgeServerConfig {
  /** Host to bind to */
  host?: string;
  /** Port to listen on */
  port?: number;
  /** Enable WebSocket support */
  websocket?: boolean;
  /**
   * WebSocket port. Defaults to `port`: the WebSocket server then attaches to
   * the HTTP server's own listener instead of binding a second one.
   */
  websocketPort?: number;
  /** Logging function */
  log?: (message: string) => void;
  /** Enable recording session support — pass the registry and optional changeObserver */
  recording?: {
    registry: import('../core/registry').UIBridgeRegistry;
    changeObserver?: import('../core/change-observer').ChangeObserver;
  };
}

/**
 * Default configuration
 */
const DEFAULT_CONFIG: Required<
  Pick<StandaloneServerConfig, 'host' | 'port' | 'websocket' | 'log'>
> = {
  host: 'localhost',
  port: 9876,
  websocket: false,
  log: console.log,
};

/**
 * A request the server refuses before any handler runs: a malformed URL or
 * path parameter, a body that is not JSON, or a body over the size limit.
 */
class RequestRefusal extends Error {
  constructor(
    readonly status: number,
    message: string,
    /**
     * Body bytes read before `discardRest` takes over (a 413's needs them).
     * Not readonly: parseBody keeps adding the chunks that arrive between its
     * reject and the catch that calls `discardRest`.
     */
    public bodyBytesRead = 0
  ) {
    super(message);
  }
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
 * Simple HTTP server implementation using Node.js built-in http module
 * with optional WebSocket support.
 */
export class StandaloneServer {
  private server: import('http').Server | null = null;
  private wsServer: unknown = null; // WebSocket.Server from 'ws' package
  private config: typeof DEFAULT_CONFIG & StandaloneServerConfig;
  private handlers: Partial<UIBridgeServerHandlers>;
  private wsHandler: UIBridgeWSHandler | null = null;
  private wsConnections: Set<WebSocketLike> = new Set();
  private sseManager: SSEManager;

  constructor(handlers: Partial<UIBridgeServerHandlers>, config: StandaloneServerConfig = {}) {
    this.handlers = handlers;
    this.config = { ...DEFAULT_CONFIG, ...config };
    this.sseManager = new SSEManager();

    // Create WebSocket handler if enabled
    if (this.config.websocket) {
      this.wsHandler = new UIBridgeWSHandler(handlers as UIBridgeServerHandlers, {
        verbose: true,
        log: this.config.log,
        recording: this.config.recording,
      });
    }
  }

  /**
   * Get enabled capabilities based on handlers
   */
  private getCapabilities(): string[] {
    return [
      'elements',
      'components',
      'discovery',
      'navigation',
      'ai',
      'change_tracking',
      'idle_detection',
      'network',
      'forms',
      'design',
      'debug',
      'events',
      'annotations',
      'state_management',
      'clipboard',
      'undo_redo',
      'recovery',
      'intents',
    ];
  }

  /**
   * Start the server
   */
  async start(): Promise<void> {
    const http = await import('http');

    this.server = http.createServer((req, res) => {
      // A rejection that escaped here would be unhandled and end the process.
      this.handleRequest(req, res).catch((error: unknown) => {
        this.config.log(`Error handling ${req.method} ${req.url}: ${error}`);
        if (res.headersSent) {
          res.destroy();
          return;
        }
        this.sendJSON(res, wrapError(String(error), 'INTERNAL_ERROR'), 500);
      });
    });

    // Start WebSocket server if enabled
    if (this.config.websocket && this.wsHandler) {
      await this.startWebSocketServer();
    }

    return new Promise((resolve, reject) => {
      this.server!.listen(this.config.port, this.config.host, () => {
        this.config.log(
          `UI Bridge server listening on http://${this.config.host}:${this.config.port}`
        );
        if (this.config.websocket) {
          const wsPort = this.config.websocketPort || this.config.port;
          this.config.log(
            `UI Bridge WebSocket server listening on ws://${this.config.host}:${wsPort}`
          );
        }
        resolve();
      });

      this.server!.on('error', reject);
    });
  }

  /**
   * Start WebSocket server
   */
  private async startWebSocketServer(): Promise<void> {
    try {
      // Dynamically import ws package
      const { WebSocketServer } = await import('ws');

      const wsPort = this.config.websocketPort || this.config.port;
      const useSamePort = wsPort === this.config.port;

      if (useSamePort && this.server) {
        // Attach to same HTTP server (upgrade handling)
        this.wsServer = new WebSocketServer({ server: this.server });
      } else {
        // Create separate WebSocket server
        this.wsServer = new WebSocketServer({
          host: this.config.host,
          port: wsPort,
        });
      }

      const wss = this.wsServer as {
        on(
          event: 'connection',
          callback: (ws: WebSocketLike, request?: { url?: string }) => void
        ): void;
        on(event: 'error', callback: (error: Error) => void): void;
        close(): void;
      };

      wss.on('connection', (ws, request) => {
        this.wsConnections.add(ws);
        // Forward the persisted tab id (?tabId=) so the client resumes its
        // server-side identity across reconnects instead of churning ids.
        let preferredId: string | undefined;
        const rawUrl = request?.url;
        if (rawUrl) {
          try {
            // request.url is path-relative (e.g. "/?tabId=..."); base is arbitrary.
            preferredId =
              new URL(rawUrl, 'http://localhost').searchParams.get('tabId') ?? undefined;
          } catch {
            /* malformed url — fall back to generated id */
          }
        }
        this.wsHandler!.handleConnection(ws, preferredId);

        ws.onclose = () => {
          this.wsConnections.delete(ws);
        };
      });

      wss.on('error', (error) => {
        this.config.log(`WebSocket server error: ${error.message}`);
      });
    } catch (_error) {
      // ws package not installed - WebSocket support disabled
      this.config.log(
        'Warning: WebSocket support requires the "ws" package. Install it with: npm install ws'
      );
      this.wsHandler = null;
    }
  }

  /**
   * Stop the server
   */
  async stop(): Promise<void> {
    // Close WebSocket handler
    if (this.wsHandler) {
      this.wsHandler.disconnectAll();
    }

    // Close WebSocket server
    if (this.wsServer) {
      const wss = this.wsServer as { close(): void };
      wss.close();
      this.wsServer = null;
    }

    // Close WebSocket connections
    for (const ws of this.wsConnections) {
      ws.close();
    }
    this.wsConnections.clear();

    // Close SSE manager
    this.sseManager.dispose();

    return new Promise((resolve, reject) => {
      if (!this.server) {
        resolve();
        return;
      }

      this.server.close((err) => {
        if (err) reject(err);
        else resolve();
      });
    });
  }

  /**
   * Handle an HTTP request
   */
  private async handleRequest(
    req: import('http').IncomingMessage,
    res: import('http').ServerResponse
  ): Promise<void> {
    // A request pipelined behind a refused upload, on a connection already
    // ended: run nothing, as its response could not be delivered anyway.
    if (dropIfConnectionEnded(req)) return;
    // Only the path and query are read, so the base is fixed rather than built
    // from the client-supplied Host header (`Host: a b` is not a valid URL). An
    // origin-form target is appended to the base rather than resolved against
    // it, so `//x/path` stays a path instead of naming host `x`.
    let url: URL;
    try {
      // `*` is the asterisk-form target of `OPTIONS *`, which names no path.
      const target = !req.url || req.url === '*' ? '/' : req.url;
      url = target.startsWith('/') ? new URL(`http://localhost${target}`) : new URL(target);
    } catch {
      this.sendJSON(res, wrapError('Malformed request URL', 'INVALID_REQUEST'), 400);
      return;
    }
    const method = req.method || 'GET';
    const basePath = this.config.basePath || '/ui-bridge';

    // Add CORS headers
    if (this.config.cors) {
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    }

    // Handle preflight
    if (method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    // Health check (also served at /status)
    if (url.pathname === '/health' || url.pathname === '/status') {
      const healthResponse: Record<string, unknown> = { status: 'ok', timestamp: Date.now() };

      // Include UI Bridge metadata for app discovery
      if (this.config.appInfo) {
        const uiBridge: Record<string, unknown> = {
          version: SDK_VERSION,
          ...this.config.appInfo,
          capabilities: this.getCapabilities(),
        };

        // Try to get element/component counts from handlers
        try {
          const snapshotResult = await this.handlers.getControlSnapshot?.();
          if (snapshotResult?.success && snapshotResult.data) {
            const data = snapshotResult.data as {
              elements?: unknown[];
              components?: unknown[];
            };
            uiBridge.elementCount = data.elements?.length ?? 0;
            uiBridge.componentCount = data.components?.length ?? 0;
          }
        } catch {
          // Ignore - counts are optional
        }

        healthResponse.uiBridge = uiBridge;
      }

      this.sendJSON(res, healthResponse);
      return;
    }

    // Remove base path
    let path = url.pathname;
    if (path.startsWith(basePath)) {
      path = path.slice(basePath.length) || '/';
    }

    // Endpoint discovery (`./route-catalog.ts`).
    if (method === 'GET' && path === '/_routes') {
      this.sendJSON(res, routeCatalogResponse());
      return;
    }

    // The query, read once before anything uses it — the SSE filters and the
    // tab pin included. A repeated scalar key is refused here
    // (`request-query.ts`).
    const read = readRouteQuery(url.searchParams);
    if (!read.ok) {
      this.sendJSON(res, wrapError(read.message, 'INVALID_REQUEST'), 400);
      return;
    }

    // The SSE event streams name no tab or user: refused to a scoped caller
    // (scoped-refusal.ts).
    if (
      method === 'GET' &&
      (path === '/control/events/stream' || path === '/control/changes/stream') &&
      typeof req.headers['x-caller-user-id'] === 'string'
    ) {
      this.sendJSON(res, scopedCallerRefusal('This event stream'), 403);
      return;
    }

    // SSE streaming endpoint — handled before normal routing
    if (path === '/control/events/stream' && method === 'GET') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      });

      const types = queryValue(read.query, 'types') || undefined;
      const elements = queryValue(read.query, 'elements') || undefined;

      const clientId = this.sseManager.addClient(
        (data: string) => {
          res.write(data);
          return true;
        },
        () => {
          if (!res.writableEnded) res.end();
        },
        types,
        elements
      );

      req.on('close', () => {
        this.sseManager.removeClient(clientId);
      });
      return;
    }

    // Change observation SSE stream — filters to snapshot:changed events only
    if (path === '/control/changes/stream' && method === 'GET') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      });

      const clientId = this.sseManager.addClient(
        (data: string) => {
          res.write(data);
          return true;
        },
        () => {
          if (!res.writableEnded) res.end();
        },
        'snapshot:changed'
      );

      req.on('close', () => {
        this.sseManager.removeClient(clientId);
      });
      return;
    }

    // Find matching route
    const route = this.findRoute(path, method);
    if (!route) {
      this.sendJSON(res, wrapError('Not found', 'NOT_FOUND'), 404);
      return;
    }

    try {
      // Parse body for POST/PUT/PATCH requests or when body is required
      let body: unknown = {};
      if (method === 'POST' || method === 'PUT' || method === 'PATCH' || route.bodyRequired) {
        body = await this.parseBody(req);
      }

      // Extract params
      const params = this.extractParams(path, route.path);

      // Get handler
      const handlerName = route.handler as keyof UIBridgeServerHandlers;
      const handler = this.handlers[handlerName];

      if (!handler) {
        this.sendJSON(res, wrapError('Not implemented', 'NOT_IMPLEMENTED'), 501);
        return;
      }

      // Build arguments
      const args: unknown[] = [];

      if (route.params) {
        for (const param of route.params) {
          args.push(params[param]);
        }
      }

      // Per-user tab scoping (§4.2): mirror the Next.js / Express
      // adapters' X-Caller-User-Id sniff so the trusted-identity-bound
      // `context` reaches every relay-dispatching handler.
      const headerCallerUserId =
        (typeof req.headers['x-caller-user-id'] === 'string'
          ? (req.headers['x-caller-user-id'] as string)
          : undefined) ?? undefined;

      // Item #4 — per-tab routing, as the Next.js and Express adapters read
      // it: `?tabId=` (or `?targetTabId=`), then `X-UI-Bridge-Tab-Id`. A
      // body that names its own tab keeps it.
      const externalTabId =
        queryValue(read.query, 'tabId') ||
        queryValue(read.query, 'targetTabId') ||
        (typeof req.headers['x-ui-bridge-tab-id'] === 'string'
          ? (req.headers['x-ui-bridge-tab-id'] as string)
          : undefined) ||
        undefined;

      if (route.bodyRequired) {
        // A request-supplied `__callerUserId` never survives: the verified
        // header is the only source (see nextjs.ts, reserved-caller.ts).
        body = withoutReservedCaller(body);
        if (
          externalTabId &&
          body !== null &&
          typeof body === 'object' &&
          !Array.isArray(body) &&
          (body as Record<string, unknown>).tabId === undefined &&
          (body as Record<string, unknown>).targetTabId === undefined
        ) {
          body = { ...(body as Record<string, unknown>), tabId: externalTabId };
        }
        if (
          headerCallerUserId &&
          body !== null &&
          typeof body === 'object' &&
          !Array.isArray(body)
        ) {
          body = { ...(body as Record<string, unknown>), __callerUserId: headerCallerUserId };
        }
        args.push(body);
      }

      // The query object goes to a handler that takes one, EMPTY included,
      // and to no other (see nextjs.ts). A repeated list-valued key arrives as
      // the whole list, and the reader has already dropped any
      // request-supplied `__callerUserId` (`request-query.ts`).
      // A key the route declares in `queryTypes` reaches the handler as its
      // number or boolean, or the request is refused, naming it
      // (`typedRouteQuery`).
      let query: Record<string, unknown> | undefined;
      if (route.queryRequired) {
        const typed = typedRouteQuery<Record<string, unknown>>(route, read.query);
        if (!typed.ok) {
          this.sendJSON(res, wrapError(typed.message, 'INVALID_REQUEST'), 400);
          return;
        }
        query = typed.query;
      }
      if (query && externalTabId && query.tabId === undefined && query.targetTabId === undefined) {
        query.tabId = externalTabId;
      }

      // Per-user tab scoping (§4.2) — the context arg. Adapter always
      // supplies it so zero-arg / id-only handlers still enforce ownership.
      // It follows the query, except on a `queryAfterContext` route
      // (`queryAndContextArgs`).
      // The pin rides in the context too, for the handlers that take no body
      // or query (see nextjs.ts).
      args.push(
        ...queryAndContextArgs(route, query, {
          callerUserId: headerCallerUserId,
          ...(externalTabId ? { targetTabId: externalTabId } : {}),
        })
      );

      // Call handler
      const result = await (handler as (...args: unknown[]) => Promise<APIResponse<unknown>>)(
        ...args
      );
      // Honor APIResponse.httpStatus as the Next.js and Express adapters do
      // (a 404 TAB_NOT_FOUND, a 410 TAB_STALE, a 422 failed expectation, a 403
      // refusal to a scoped caller), and keep the hint out of the body.
      if (typeof result.httpStatus === 'number') {
        const { httpStatus, ...body } = result;
        this.sendJSON(res, body, httpStatus);
        return;
      }
      this.sendJSON(res, result);
    } catch (error) {
      if (error instanceof RequestRefusal) {
        // An oversized body: discard the rest of the upload and keep the
        // connection, so the 413 is not lost to a reset (see discardRest). It
        // goes first: it may set the 413's keep-alive before the head is written.
        if (error.status === 413) discardRest(req, res, { alreadyRead: error.bodyBytesRead });
        this.sendJSON(res, wrapError(error, 'INVALID_REQUEST'), error.status);
        return;
      }
      this.config.log(`Error handling ${method} ${path}: ${error}`);
      this.sendJSON(res, wrapError(error as Error, 'INTERNAL_ERROR'), 500);
    }
  }

  /**
   * Find a matching route
   */
  private findRoute(path: string, method: string): (typeof UI_BRIDGE_ROUTES)[0] | null {
    for (const route of UI_BRIDGE_ROUTES) {
      if (route.method !== method) continue;

      const routeRegex = route.path.replace(/:[^/]+/g, '([^/]+)').replace(/\//g, '\\/');

      const regex = new RegExp(`^${routeRegex}$`);
      if (regex.test(path)) {
        return route;
      }
    }
    return null;
  }

  /**
   * Extract params from path
   */
  private extractParams(path: string, routePath: string): Record<string, string> {
    const params: Record<string, string> = {};
    const routeParts = routePath.split('/');
    const pathParts = path.split('/');

    for (let i = 0; i < routeParts.length; i++) {
      if (routeParts[i].startsWith(':')) {
        // Decoded, as Express decodes them: `form%20submit` is `form submit`.
        try {
          params[routeParts[i].slice(1)] = decodeURIComponent(pathParts[i]);
        } catch {
          throw new RequestRefusal(400, `Malformed path parameter: ${pathParts[i]}`);
        }
      }
    }

    return params;
  }

  /**
   * Parse a request body as JSON. An empty body is `{}`. The bytes are decoded
   * once, after the last chunk, so a multi-byte character split across two
   * chunks survives. A body declared JSON (or undeclared) that does not parse
   * is refused (400) rather than reaching the handler as `{}`. A body declared
   * as another type that does not parse is passed on as `{}`, not refused.
   */
  private parseBody(
    req: import('http').IncomingMessage,
    maxBytes = MAX_BODY_BYTES
  ): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const chunks: Buffer[] = [];
      let bytes = 0;
      let refusal: RequestRefusal | undefined;
      req.on('data', (chunk: string | Buffer) => {
        const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
        if (refusal) {
          // Read before discardRest attaches: count it, so the declared
          // remainder it reads off is not overstated.
          refusal.bodyBytesRead += buf.length;
          return;
        }
        bytes += buf.length;
        if (bytes > maxBytes) {
          // Free what was read. Later chunks are ignored; the caller answers
          // 413 and discards the rest of the upload (discardRest).
          chunks.length = 0;
          refusal = new RequestRefusal(413, 'Request body too large', bytes);
          reject(refusal);
          return;
        }
        chunks.push(buf);
      });
      req.on('end', () => {
        if (refusal) return;
        const read = interpretJsonBody(
          Buffer.concat(chunks).toString('utf8'),
          req.headers['content-type']
        );
        if (read.ok) resolve(read.body === undefined ? {} : read.body);
        else reject(new RequestRefusal(read.status, read.message));
      });
      req.on('error', reject);
    });
  }

  /**
   * Send JSON response (safe against circular refs from DOM nodes)
   */
  private sendJSON(res: import('http').ServerResponse, data: unknown, status = 200): void {
    // The one wire serializer: DOM nodes and true cycles handled, a shared
    // reference written in full (see core/wire-json.ts).
    // `?? ''`: a value that stringifies to undefined (a function, a symbol)
    // is answered with an empty body, as it was before the length was sent.
    const json = safeJsonStringify(data) ?? '';
    // Content-Length always: a refusal answered over HTTP/1.0 (which cannot be
    // chunked) keeps its connection only when its length is declared, so
    // without it Node ignores discardRest's keep-alive and resets the socket
    // mid-upload, losing the 413.
    res.writeHead(status, {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(json),
    });
    res.end(json);
  }

  /**
   * Broadcast a message to all WebSocket connections (legacy)
   */
  broadcast(message: WebSocketMessage): void {
    const data = JSON.stringify(message);
    for (const ws of this.wsConnections) {
      if (ws.readyState === 1) {
        // OPEN
        ws.send(data);
      }
    }
  }

  /**
   * Broadcast an event to all subscribed WebSocket and SSE clients
   */
  broadcastEvent(event: BridgeEvent): void {
    if (this.wsHandler) {
      this.wsHandler.broadcastEvent(event);
    }
    this.sseManager.broadcast(event);
  }

  /**
   * Get the SSE manager for direct access (e.g., wiring to registry.onEvent)
   */
  getSSEManager(): SSEManager {
    return this.sseManager;
  }

  /**
   * Create an `onBrowserEvent` callback wired to the WS handler's broadcast.
   *
   * Call this **before** `createHandlers()` to get a callback you can pass as
   * `config.onBrowserEvent`. The internal BrowserEventStream in handlers.ts
   * will auto-subscribe and forward classified events through this callback
   * to all connected WebSocket clients.
   *
   * Returns `undefined` if WebSocket is not enabled, so it's safe to spread
   * into the config unconditionally.
   *
   * @example
   * ```ts
   * const server = new StandaloneServer({}, { websocket: true, port: 9876 });
   * const handlers = createHandlers(registry, executor, {
   *   onBrowserEvent: server.createBrowserEventCallback(),
   * });
   * ```
   */
  createBrowserEventCallback(): ((event: BridgeEvent) => void) | undefined {
    if (!this.wsHandler) {
      return undefined;
    }

    return createWSStreamBroadcast(this.wsHandler, { log: this.config.log });
  }

  /**
   * Create an `onChangeEvent` callback wired to SSE + WS broadcast.
   *
   * Call this **before** `createHandlers()` to get a callback you can pass as
   * `config.onChangeEvent`. The ChangeObserver in handlers.ts will forward
   * batched DOM change events through this callback to all connected clients.
   */
  createChangeEventCallback(): (event: BridgeEvent) => void {
    return (event: BridgeEvent) => {
      this.broadcastEvent(event);
    };
  }

  /**
   * Get WebSocket handler for direct access
   */
  getWSHandler(): UIBridgeWSHandler | null {
    return this.wsHandler;
  }

  /**
   * Get number of connected WebSocket clients
   */
  get wsClientCount(): number {
    return this.wsHandler?.clientCount ?? 0;
  }

  /**
   * Get the server address
   */
  getAddress(): { host: string; port: number } | null {
    const address = this.server?.address();
    if (!address || typeof address === 'string') return null;
    return { host: this.config.host, port: address.port };
  }
}

/**
 * Create and start a standalone server
 */
export async function createStandaloneServer(
  handlers: Partial<UIBridgeServerHandlers>,
  config?: StandaloneServerConfig
): Promise<StandaloneServer> {
  const server = new StandaloneServer(handlers, config);
  await server.start();
  return server;
}

/**
 * CLI entry point
 */
export async function startCLI(
  handlers: Partial<UIBridgeServerHandlers>,
  args: string[] = process.argv.slice(2)
): Promise<void> {
  const config: StandaloneServerConfig = {};

  // Parse CLI args
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    const nextArg = args[i + 1];

    if (arg === '--port' || arg === '-p') {
      config.port = parseInt(nextArg);
      i++;
    } else if (arg === '--host' || arg === '-h') {
      config.host = nextArg;
      i++;
    } else if (arg === '--cors') {
      config.cors = true;
    }
  }

  const server = await createStandaloneServer(handlers, config);

  // Handle shutdown
  process.on('SIGINT', async () => {
    console.log('\nShutting down...');
    await server.stop();
    process.exit(0);
  });

  process.on('SIGTERM', async () => {
    await server.stop();
    process.exit(0);
  });
}
