/**
 * A repeated query key reads one way on every HTTP adapter (plan
 * `2026-12-14-game-bridge-residue-followups`, Phase 9): each adapter reads the
 * query once, through `readRouteQuery` (`request-query.ts`), before anything
 * uses it, and refuses a scalar key given more than once with a 400
 * `UB-VALIDATION-ERROR` that names the key.
 *
 * Before, `?since=<id1>&since=<id2>` diffed from the LAST snapshot on the
 * Next.js and standalone adapters and reached the `/ai/diff` door as an array
 * on Express; and a repeated `?tabId=` pinned the first value on Next.js and
 * standalone and nothing on Express. Each adapter is entered as a caller
 * enters it: the Next.js catch-all over a `Request`, Express and the
 * standalone server over real HTTP.
 */

import { afterEach, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createControlHandlers, createNextRouteHandlers, createRenderLogHandlers } from './nextjs';
import { CommandRelay } from './command-relay';
import { createExpressApp, createExpressRouter } from './express';
import { StandaloneServer } from './standalone';
import {
  UI_BRIDGE_ROUTES,
  type APIResponse,
  type HandlerContext,
  type UIBridgeServerHandlers,
} from './types';
import { makeServerHandlers } from './__fixtures__/server-handlers';
import { makeNextRequest } from './__fixtures__/next-request';

const BASE = '/ui-bridge';

/** GET `path` (under the base) from one adapter, answering its status and body. */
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

async function overHttp(port: number): Promise<Get> {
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

/** Two snapshots, then `GET /ai/diff?since=<id1>&since=<id2>`: a 400 naming `since`, never a diff. */
async function expectRepeatedSinceRefused(
  mount: (handlers: UIBridgeServerHandlers) => Promise<Get>
): Promise<void> {
  const get = await mount(makeServerHandlers());
  const first = await get('/ai/snapshot');
  const second = await get('/ai/snapshot');
  const ids = [first, second].map(
    ({ body }) => (body.data as { snapshotId?: string } | undefined)?.snapshotId ?? ''
  );
  expect(ids[0]).toMatch(/^snapshot-/);
  expect(ids[1]).toMatch(/^snapshot-/);

  const { status, body } = await get(
    `/ai/diff?since=${encodeURIComponent(ids[0])}&since=${encodeURIComponent(ids[1])}`
  );

  expect(status).toBe(400);
  expect(body.success).toBe(false);
  expect(body.code).toBe('UB-VALIDATION-ERROR');
  expect(body.code).not.toBe('SEMANTIC_DIFF_BASELINE_UNAVAILABLE');
  expect(body.error).toContain('Query parameter "since"');
}

// The arming witness for `readRouteQuery` (plan Phase 9 Arming): ONE named test,
// outside the parametrised block, so it can be run alone by its title.
it('Express alone refuses a repeated ?since= on GET /ai/diff', async () => {
  await expectRepeatedSinceRefused(viaExpressRouter);
});

/** The Express router mounted on a host app of the caller's own, as `uiBridgeMiddleware` is. */
async function viaExpressRouter(handlers: UIBridgeServerHandlers): Promise<Get> {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const express = require('express');
  const app = express();
  app.use(express.json());
  app.use(BASE, createExpressRouter(handlers, { useBodyParser: false }));
  const server: Server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  close = async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  };
  return overHttp((server.address() as AddressInfo).port);
}

describe.each(ADAPTERS)('%s', (_name, mount) => {
  it('refuses GET /ai/diff?since=<id1>&since=<id2> with UB-VALIDATION-ERROR naming since', async () => {
    await expectRepeatedSinceRefused(mount);
  });

  it('still diffs from a single ?since=', async () => {
    const get = await mount(makeServerHandlers());
    const snapshot = await get('/ai/snapshot');
    const id = (snapshot.body.data as { snapshotId?: string } | undefined)?.snapshotId ?? '';

    const { status, body } = await get(`/ai/diff?since=${encodeURIComponent(id)}`);

    expect(status).toBe(200);
    expect(body.success, body.error).toBe(true);
    expect((body.data as { fromSnapshotId?: string } | null)?.fromSnapshotId).toBe(id);
  });

  it('answers GET /_routes with every route, sorted, whatever the query holds', async () => {
    const get = await mount(makeServerHandlers());
    const { status, body } = await get('/_routes?x=1&x=2');

    expect(status).toBe(200);
    expect(body.success).toBe(true);
    const { routes, count } = body.data as {
      routes: Array<{ method: string; path: string }>;
      count: number;
    };
    expect(count).toBe(UI_BRIDGE_ROUTES.length);
    expect(routes).toHaveLength(count);
    expect(routes).toContainEqual({ method: 'GET', path: '/ai/analyze' });
    const paths = routes.map((r) => r.path);
    expect(paths).toEqual([...paths].sort((a, b) => a.localeCompare(b)));
  });

  it('refuses a repeated ?tabId= on a route that takes no query, and pins a single one', async () => {
    const contexts: Array<HandlerContext | undefined> = [];
    const get = await mount(
      makeServerHandlers({
        getPageSummary: async (context?: HandlerContext) => {
          contexts.push(context);
          return { success: true, data: '', timestamp: 0 };
        },
      })
    );

    const refused = await get('/ai/summary?tabId=a&tabId=b');
    expect(refused.status).toBe(400);
    expect(refused.body.code).toBe('UB-VALIDATION-ERROR');
    expect(refused.body.error).toContain('Query parameter "tabId"');
    expect(contexts).toEqual([]);

    const pinned = await get('/ai/summary?tabId=a');
    expect(pinned.status).toBe(200);
    expect(contexts.map((context) => context?.targetTabId)).toEqual(['a']);
  });
});

// The Next.js named helpers read the query through `requestOf`, not the
// catch-all, so each is entered on its own.
describe('the Next.js named helpers', () => {
  it('the render-log helper refuses a repeated ?type= and reads a single ?limit=', async () => {
    const queries: unknown[] = [];
    const routes = createRenderLogHandlers(
      makeServerHandlers({
        getRenderLog: async (query) => {
          queries.push(query);
          return { success: true, data: [], timestamp: 0 };
        },
      })
    );

    const refused = await routes.GET(
      makeNextRequest(`http://app.test${BASE}/render-log?type=a&type=b`)
    );
    expect(refused.status).toBe(400);
    const body = (await refused.json()) as APIResponse<unknown>;
    expect(body.code).toBe('UB-VALIDATION-ERROR');
    expect(body.error).toContain('Query parameter "type"');
    expect(queries).toEqual([]);

    const answered = await routes.GET(makeNextRequest(`http://app.test${BASE}/render-log?limit=5`));
    expect(answered.status).toBe(200);
    expect(queries).toEqual([expect.objectContaining({ limit: 5 })]);
  });

  it('the elements helper refuses a repeated ?targetTabId= and pins a single one', async () => {
    const contexts: Array<HandlerContext | undefined> = [];
    const routes = createControlHandlers(
      makeServerHandlers({
        getElements: async (_selector, context?: HandlerContext) => {
          contexts.push(context);
          return { success: true, data: [], timestamp: 0 };
        },
      })
    );

    const refused = await routes.elements.GET(
      makeNextRequest(`http://app.test${BASE}/control/elements?targetTabId=a&targetTabId=b`)
    );
    expect(refused.status).toBe(400);
    expect(((await refused.json()) as APIResponse<unknown>).error).toContain(
      'Query parameter "targetTabId"'
    );
    expect(contexts).toEqual([]);

    const answered = await routes.elements.GET(
      makeNextRequest(`http://app.test${BASE}/control/elements?targetTabId=a`)
    );
    expect(answered.status).toBe(200);
    expect(contexts.map((context) => context?.targetTabId)).toEqual(['a']);
  });
});

// The relay routes read the catch-all's one query too; `/health` takes none
// and answers whatever the query holds, as Express and standalone do.
describe('the Next.js catch-all with a relay', () => {
  const relays: CommandRelay[] = [];
  afterEach(() => {
    for (const relay of relays.splice(0)) relay.destroy();
  });

  function relayGet(): Get {
    const relay = new CommandRelay({
      globalPrefix: `__uiBridgeRepeat_${Math.random().toString(36).slice(2, 10)}`,
      proactiveSnapshot: false,
    });
    relays.push(relay);
    const routes = createNextRouteHandlers(makeServerHandlers(), { relay });
    return async (path) => {
      const request = makeNextRequest(`http://app.test${BASE}${path}`);
      const pathname = request.nextUrl.pathname.slice(BASE.length + 1);
      const response = await routes.GET(request, { params: { path: pathname.split('/') } });
      return { status: response.status, body: (await response.json()) as APIResponse<unknown> };
    };
  }

  it('refuses a repeated ?timeoutMs= on GET /tabs/wait', async () => {
    const { status, body } = await relayGet()('/tabs/wait?timeoutMs=100&timeoutMs=200');
    expect(status).toBe(400);
    expect(body.code).toBe('UB-VALIDATION-ERROR');
    expect(body.error).toContain('Query parameter "timeoutMs"');
  });

  it('answers GET /health and GET /status with a repeated key', async () => {
    const get = relayGet();
    for (const path of ['/health?x=1&x=2', '/status?x=1&x=2']) {
      const { status, body } = await get(path);
      expect(status, path).toBe(200);
      expect(body.success, path).toBe(true);
    }
  });
});
