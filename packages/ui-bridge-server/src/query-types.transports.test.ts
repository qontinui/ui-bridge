/**
 * GET query values reach this package's handlers typed, on every adapter
 * (plan
 * 2026-12-16-console-errors-rejects-a-query-limit-and-verify-web-heartbeats-are-refused,
 * Phase 1): a key a route declares in `queryTypes` is read through
 * `@qontinui/ui-bridge`'s `typedRouteQuery`, as `@qontinui/ui-bridge`'s own
 * three adapters read it, so `?limit=5` arrives as `5` and `?limit=abc` is
 * refused 400 `UB-VALIDATION-ERROR` naming `limit` before the handler runs.
 */

import { afterEach, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createExpressApp } from './express';
import { createNextRouteHandlers } from './nextjs';
import { StandaloneServer } from './standalone';
import { UI_BRIDGE_ROUTES, type APIResponse, type UIBridgeServerHandlers } from './types';
import { makeServerHandlers } from './__fixtures__/server-handlers';
import { makeNextRequest } from './__fixtures__/next-request';

const BASE = '/ui-bridge';

type Get = (path: string) => Promise<{ status: number; body: APIResponse<unknown> }>;

let close: (() => Promise<void>) | undefined;

afterEach(async () => {
  await close?.();
  close = undefined;
});

async function viaNext(handlers: UIBridgeServerHandlers): Promise<Get> {
  const routes = createNextRouteHandlers(handlers);
  return async (path) => {
    const request = makeNextRequest(`http://app.test${BASE}${path}`);
    const pathname = request.nextUrl.pathname.slice(BASE.length + 1);
    const response = await routes.GET(request, { params: { path: pathname.split('/') } });
    return { status: response.status, body: (await response.json()) as APIResponse<unknown> };
  };
}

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
  ['the Next.js catch-all', viaNext],
  ['Express', viaExpress],
  ['the standalone server', viaStandalone],
];

/** `getBrowserEvents`, recording the query it received. */
function recording(received: unknown[]): UIBridgeServerHandlers {
  return makeServerHandlers({
    getBrowserEvents: async (query) => {
      received.push(query);
      return { success: true, data: { events: [], count: 0 }, timestamp: Date.now() };
    },
  });
}

it('declares queryTypes on GET /control/browser-events', () => {
  const route = UI_BRIDGE_ROUTES.find((r) => r.path === '/control/browser-events');
  expect(route?.queryTypes).toEqual({
    limit: 'positive',
    since: 'number',
    deduplicate: 'boolean',
  });
});

describe.each(ADAPTERS)('%s · GET /control/browser-events', (_name, mount) => {
  it('hands the handler limit, since and deduplicate typed', async () => {
    const received: unknown[] = [];
    const get = await mount(recording(received));
    const { status, body } = await get(
      '/control/browser-events?limit=5&since=1700000000000&deduplicate=false&type=console'
    );
    expect(status).toBe(200);
    expect(body.success).toBe(true);
    expect(received).toEqual([
      { limit: 5, since: 1700000000000, deduplicate: false, type: 'console' },
    ]);
  });

  it.each([
    ['limit', 'abc'],
    ['limit', '0'],
    ['since', 'soon'],
    ['deduplicate', 'yes'],
  ])('refuses ?%s=%s with 400 naming it, before the handler runs', async (key, value) => {
    const received: unknown[] = [];
    const get = await mount(recording(received));
    const { status, body } = await get(`/control/browser-events?${key}=${value}`);
    expect(status).toBe(400);
    expect(body.success).toBe(false);
    expect(body.code).toBe('UB-VALIDATION-ERROR');
    expect(body.error).toContain(`Query parameter "${key}"`);
    expect(received).toEqual([]);
  });
});
