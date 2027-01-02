/**
 * GET query values reach their handlers typed (plan
 * 2026-12-16-console-errors-rejects-a-query-limit-and-verify-web-heartbeats-are-refused,
 * Phase 1).
 *
 * A query value is a string on the wire. `GET /control/console-errors?limit=5`
 * used to hand `"5"` to the page, whose `getConsoleRecent("5")` took its
 * options-object overload, so the read answered
 * `errors.slice is not a function` (`UB-UNKNOWN-ERROR`). A route now declares
 * the keys it reads as numbers or booleans (`RouteDefinition.queryTypes`), and
 * every adapter reads them typed (`typedRouteQuery`) before the handler runs,
 * refusing a value that does not parse with 400 `UB-VALIDATION-ERROR` naming
 * the key.
 *
 * Two halves: the relay end to end through the Next.js catch-all, with the
 * REAL in-page dispatcher (`executeCommand`) answering as the tab; and every
 * declared route on each adapter (Next.js, Express, standalone), with the
 * handler recording what it received.
 */

import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { CommandRelay } from './command-relay';
import { createRelayHandlers } from './relay-handlers';
import { createExpressApp } from './express';
import { createNextRouteHandlers } from './nextjs';
import { StandaloneServer } from './standalone';
import { UI_BRIDGE_ROUTES, type APIResponse, type UIBridgeServerHandlers } from './types';
import { makeServerHandlers } from './__fixtures__/server-handlers';
import { makeNextRequest } from './__fixtures__/next-request';
import { executeCommand, type BridgeAccess } from '../react/commandHandlers';
import { BrowserEventCapture } from '../debug/browser-capture';
import { attachErrorSnapshots } from '../debug/error-state';
import { setBridgeGlobal } from '../core/__fixtures__/bridge-global';

const BASE = '/ui-bridge';

type Reply = { status: number; body: APIResponse<unknown> };
type Get = (path: string) => Promise<Reply>;

function nextGet(handlers: UIBridgeServerHandlers, relay?: CommandRelay): Get {
  const routes = createNextRouteHandlers(handlers, relay ? { relay } : undefined);
  return async (path) => {
    const request = makeNextRequest(`http://app.test${BASE}${path}`);
    const pathname = request.nextUrl.pathname.slice(BASE.length + 1);
    const response = await routes.GET(request, { params: { path: pathname.split('/') } });
    return { status: response.status, body: (await response.json()) as APIResponse<unknown> };
  };
}

// ---------------------------------------------------------------------------
// The relay, end to end through the Next.js catch-all
// ---------------------------------------------------------------------------

describe('relay · GET /control/console-errors through the Next.js catch-all', () => {
  const emptyBridge: BridgeAccess = {
    elements: [],
    getElement: () => undefined,
    components: [],
    workflows: [],
  };
  const realError = console.error;
  let cap: BrowserEventCapture;
  let relay: CommandRelay;
  let get: Get;
  const seen: Array<{ action: string; payload: Record<string, unknown> }> = [];

  beforeAll(() => {
    console.error = () => undefined;
    cap = new BrowserEventCapture();
    attachErrorSnapshots(cap, {
      getRegistry: () => ({ getAllElements: () => [] }),
      getRecentActions: () => undefined,
    });
    cap.install();
    setBridgeGlobal({ browserCapture: cap });
    for (let i = 0; i < 8; i++) console.error(`relay query-types error ${i}`);

    relay = new CommandRelay({
      globalPrefix: `__uiBridgeQueryTypes_${Math.random().toString(36).slice(2, 10)}`,
      proactiveSnapshot: false,
    });
    // The tab: the real in-page dispatcher answers every command. The payload
    // crosses the wire as JSON (SSE / WebSocket), so it is round-tripped
    // through JSON first: a typed value must survive serialisation.
    relay.subscribeToCommands((command) => {
      const payload = JSON.parse(JSON.stringify(command.payload ?? {})) as Record<string, unknown>;
      seen.push({ action: command.action, payload });
      void executeCommand(command.action, payload, emptyBridge).then((answer) =>
        relay.resolveCommand(command.commandId, answer, 'tab-a')
      );
    }, 'tab-a');
    relay.receiveHeartbeat('tab-a', {
      url: 'http://app.test/',
      title: 'tab-a',
      visibility: 'visible',
    });
    get = nextGet(createRelayHandlers(relay), relay);
  });

  afterEach(() => {
    seen.length = 0;
  });

  afterAll(() => {
    relay.destroy();
    cap.uninstall();
    console.error = realError;
    setBridgeGlobal({});
  });

  it('?limit=5 answers success with at most 5 errors, and the tab reads limit as 5', async () => {
    const { status, body } = await get('/control/console-errors?limit=5');
    expect(status).toBe(200);
    expect(body.success).toBe(true);
    const errors = (body.data as { errors?: unknown }).errors;
    expect(Array.isArray(errors)).toBe(true);
    expect((errors as unknown[]).length).toBeGreaterThan(0);
    expect((errors as unknown[]).length).toBeLessThanOrEqual(5);
    expect(seen.find((s) => s.action === 'getConsoleErrors')?.payload.limit).toBe(5);
  });

  it('?limit=abc is refused 400 naming limit, and no command reaches the tab', async () => {
    const { status, body } = await get('/control/console-errors?limit=abc');
    expect(status).toBe(400);
    expect(body.success).toBe(false);
    expect(body.code).toBe('UB-VALIDATION-ERROR');
    expect(body.error).toContain('Query parameter "limit"');
    expect(seen.filter((s) => s.action === 'getConsoleErrors')).toEqual([]);
  });

  it('?group=false answers the flat list; ?group=true answers groups', async () => {
    const flat = await get('/control/console-errors?group=false');
    expect(flat.body.success).toBe(true);
    expect(Array.isArray((flat.body.data as { errors?: unknown }).errors)).toBe(true);

    const grouped = await get('/control/console-errors?group=true');
    expect(grouped.body.success).toBe(true);
    expect(Array.isArray((grouped.body.data as { groups?: unknown }).groups)).toBe(true);
  });

  it('?limit=5 on GET /control/error-snapshots answers a snapshots array', async () => {
    const { status, body } = await get('/control/error-snapshots?limit=5');
    expect(status).toBe(200);
    expect(body.success).toBe(true);
    const snapshots = (body.data as { snapshots?: unknown }).snapshots;
    expect(Array.isArray(snapshots)).toBe(true);
    expect((snapshots as unknown[]).length).toBeLessThanOrEqual(5);
  });
});

// ---------------------------------------------------------------------------
// Every declared route, on every adapter
// ---------------------------------------------------------------------------

/** One valid spelling per declared type, and what it must arrive as. */
const VALID: Record<string, [string, unknown]> = {
  positive: ['7', 7],
  count: ['0', 0],
  int: ['-3', -3],
  number: ['1700000000000.5', 1700000000000.5],
  boolean: ['false', false],
};
/** One spelling per declared type that must be refused. */
const INVALID: Record<string, string> = {
  positive: '0',
  count: '-1',
  int: '1.5',
  number: 'soon',
  boolean: 'yes',
};

const TYPED_ROUTES = UI_BRIDGE_ROUTES.filter((route) => route.queryTypes);

let close: (() => Promise<void>) | undefined;
afterEach(async () => {
  await close?.();
  close = undefined;
});

function overHttp(port: number): Get {
  return async (path) => {
    const response = await fetch(`http://127.0.0.1:${port}${BASE}${path}`);
    return { status: response.status, body: (await response.json()) as APIResponse<unknown> };
  };
}

async function viaExpress(handlers: UIBridgeServerHandlers): Promise<Get> {
  const server: Server = createServer(
    createExpressApp(handlers, { basePath: BASE }) as Parameters<typeof createServer>[1]
  );
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  close = async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  };
  return overHttp((server.address() as AddressInfo).port);
}

async function viaStandalone(handlers: UIBridgeServerHandlers): Promise<Get> {
  const server = new StandaloneServer(handlers, {
    host: '127.0.0.1',
    port: 0,
    basePath: BASE,
    log: () => {},
  });
  await server.start();
  close = () => server.stop();
  return overHttp(server.getAddress()!.port);
}

const ADAPTERS: Array<[string, (handlers: UIBridgeServerHandlers) => Promise<Get>]> = [
  ['the Next.js catch-all', async (handlers) => nextGet(handlers)],
  ['Express', viaExpress],
  ['the standalone server', viaStandalone],
];

/** Handlers whose `name` records the query it received and answers success. */
function recording(name: string, received: unknown[]): UIBridgeServerHandlers {
  const stub = async (query: unknown) => {
    received.push(query);
    return { success: true, data: {}, timestamp: Date.now() };
  };
  // The route names its handler as a string; `Object.assign` puts the stub
  // under it on top of the real handlers.
  return Object.assign(makeServerHandlers(), { [name]: stub });
}

it('declares queryTypes on the render log, each capture read and the changes read', () => {
  expect(TYPED_ROUTES.map((route) => route.path).sort()).toEqual([
    '/control/browser-events',
    '/control/changes/since',
    '/control/console-errors',
    '/control/error-snapshots',
    '/control/network-chains',
    '/control/network-requests',
    '/control/render-log',
    '/control/timeline',
    '/render-log',
  ]);
});

describe.each(ADAPTERS)('%s', (_name, mount) => {
  describe.each(TYPED_ROUTES.map((route) => [route.path, route] as const))(
    'GET %s',
    (path, route) => {
      const declared = Object.entries(route.queryTypes ?? {});

      it('hands the handler every declared key typed', async () => {
        const received: unknown[] = [];
        const get = await mount(recording(route.handler, received));
        const search = declared.map(
          ([key, type]) => `${key}=${encodeURIComponent(VALID[type][0])}`
        );
        const { status, body } = await get(`${path}?${search.join('&')}&untyped=kept`);
        expect(status).toBe(200);
        expect(body.success).toBe(true);
        expect(received).toHaveLength(1);
        const query = received[0] as Record<string, unknown>;
        for (const [key, type] of declared) expect(query[key]).toEqual(VALID[type][1]);
        expect(query.untyped).toBe('kept');
      });

      it.each(declared)('refuses an unparseable %s with 400 naming it', async (key, type) => {
        const received: unknown[] = [];
        const get = await mount(recording(route.handler, received));
        const { status, body } = await get(`${path}?${key}=${encodeURIComponent(INVALID[type])}`);
        expect(status).toBe(400);
        expect(body.success).toBe(false);
        expect(body.code).toBe('UB-VALIDATION-ERROR');
        expect(body.error).toContain(`Query parameter "${key}"`);
        expect(received).toEqual([]);
      });
    }
  );
});
