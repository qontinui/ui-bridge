/**
 * A repeated query key reads one way on every adapter of this package (plan
 * `2026-12-14-game-bridge-residue-followups`, Phase 9): each reads the query
 * once, through `@qontinui/ui-bridge`'s `readRouteQuery`, before anything uses
 * it, and refuses a scalar key given more than once with a 400
 * `UB-VALIDATION-ERROR` that names the key — as `@qontinui/ui-bridge`'s own
 * three adapters do.
 *
 * Before, `?since=<id1>&since=<id2>` diffed from the LAST snapshot on the
 * Next.js and standalone adapters (`Object.fromEntries`) and reached the
 * `/ai/diff` door as an array on Express (`req.query`). Each adapter is
 * entered as a caller enters it: the Next.js catch-all over a `Request`,
 * Express and the standalone server over real HTTP.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createExpressApp } from './express';
import { createNextRouteHandlers, createRenderLogHandlers } from './nextjs';
import { StandaloneServer } from './standalone';
import { createHandlers } from './handlers';
import type { APIResponse, UIBridgeServerHandlers } from './types';
import { fakeRegistryLike } from './__fixtures__/registry-like';
import { makeActionExecutorLike } from './__fixtures__/action-executor';
import { makeServerHandlers } from './__fixtures__/server-handlers';
import { makeNextRequest } from './__fixtures__/next-request';

const BASE = '/ui-bridge';

/**
 * GET `path` from one adapter, answering its status and body: under the base,
 * or — with `{ health: true }` — where the adapter serves `/health` (the
 * server root on Express and standalone, inside the mount on Next.js, which is
 * reachable only through its catch-all).
 */
type Get = (
  path: string,
  where?: { health: true }
) => Promise<{ status: number; body: APIResponse<unknown> }>;

let close: (() => Promise<void>) | undefined;

afterEach(async () => {
  vi.restoreAllMocks();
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
  return async (path, where) => {
    const response = await fetch(`http://127.0.0.1:${port}${where?.health ? '' : BASE}${path}`);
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

/** This package's real handlers over an empty registry: `/ai/snapshot` and `/ai/diff` share one door. */
function realHandlers(): UIBridgeServerHandlers {
  return createHandlers(fakeRegistryLike({ findElements: () => [] }), makeActionExecutorLike());
}

/**
 * Every `Date.now()` read one millisecond after the one before, so two
 * snapshots never share an instant (and so an id), as under real time once a
 * millisecond passes between them.
 */
function tickOnEveryRead(): void {
  const now = Date.now.bind(Date);
  let reads = 0;
  vi.spyOn(Date, 'now').mockImplementation(() => now() + ++reads);
}

describe.each(ADAPTERS)('%s', (_name, mount) => {
  it('refuses GET /ai/diff?since=<id1>&since=<id2> with UB-VALIDATION-ERROR naming since', async () => {
    tickOnEveryRead();
    const get = await mount(realHandlers());
    const first = await get('/ai/snapshot');
    const second = await get('/ai/snapshot');
    const ids = [first, second].map(
      ({ body }) => (body.data as { snapshotId?: string } | undefined)?.snapshotId ?? ''
    );
    expect(ids[0]).toMatch(/^snapshot-/);
    expect(ids[1]).toMatch(/^snapshot-/);
    expect(ids[1]).not.toBe(ids[0]);

    const { status, body } = await get(
      `/ai/diff?since=${encodeURIComponent(ids[0])}&since=${encodeURIComponent(ids[1])}`
    );

    expect(status).toBe(400);
    expect(body.success).toBe(false);
    expect(body.code).toBe('UB-VALIDATION-ERROR');
    expect(body.code).not.toBe('SEMANTIC_DIFF_BASELINE_UNAVAILABLE');
    expect(body.error).toContain('Query parameter "since"');
  });

  it('still diffs from a single ?since=', async () => {
    const get = await mount(realHandlers());
    const snapshot = await get('/ai/snapshot');
    const id = (snapshot.body.data as { snapshotId?: string } | undefined)?.snapshotId ?? '';

    const { status, body } = await get(`/ai/diff?since=${encodeURIComponent(id)}`);

    expect(status).toBe(200);
    expect(body.success, body.error).toBe(true);
    expect((body.data as { fromSnapshotId?: string } | null)?.fromSnapshotId).toBe(id);
  });

  it('answers GET /health and GET /_routes whatever the query holds', async () => {
    const get = await mount(makeServerHandlers());
    for (const [path, where] of [
      ['/health?x=1&x=2', { health: true }],
      ['/_routes?x=1&x=2', undefined],
    ] as const) {
      const { status, body } = await get(path, where);
      expect(status, path).toBe(200);
      expect(body.code, path).toBeUndefined();
    }
  });

  it('refuses a repeated ?tabId=, and answers a single one', async () => {
    let calls = 0;
    const get = await mount(
      makeServerHandlers({
        getPageSummary: async () => {
          calls += 1;
          return { success: true, data: '', timestamp: 0 };
        },
      })
    );

    const refused = await get('/ai/summary?tabId=a&tabId=b');
    expect(refused.status).toBe(400);
    expect(refused.body.code).toBe('UB-VALIDATION-ERROR');
    expect(refused.body.error).toContain('Query parameter "tabId"');
    expect(calls).toBe(0);

    const answered = await get('/ai/summary?tabId=a');
    expect(answered.status).toBe(200);
    expect(calls).toBe(1);
  });
});

// A plain `Request` (no `nextUrl`) reads its query off the request URL, as
// `@qontinui/ui-bridge`'s catch-all does, rather than failing as a 500.
it("the Next.js catch-all reads a plain Request's query off its URL", async () => {
  const routes = createNextRouteHandlers(makeServerHandlers());
  const call = (query: string) =>
    // type-boundary: a plain Request without nextUrl is this test's subject, a value NextRequest forbids
    routes.GET(new Request(`http://app.test/ui-bridge/ai/summary${query}`) as never, {
      params: { path: ['ai', 'summary'] },
    });

  const refused = await call('?tabId=a&tabId=b');
  expect(refused.status).toBe(400);
  expect(((await refused.json()) as APIResponse<unknown>).error).toContain(
    'Query parameter "tabId"'
  );

  const answered = await call('?tabId=a');
  expect(answered.status).toBe(200);
});

// The named render-log helper reads the query through the same reader.
it('the Next.js render-log helper refuses a repeated ?type= and reads a single ?limit=', async () => {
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
    makeNextRequest('http://app.test/ui-bridge/render-log?type=a&type=b')
  );
  expect(refused.status).toBe(400);
  expect(((await refused.json()) as APIResponse<unknown>).error).toContain(
    'Query parameter "type"'
  );
  expect(queries).toEqual([]);

  const answered = await routes.GET(
    makeNextRequest('http://app.test/ui-bridge/render-log?limit=5')
  );
  expect(answered.status).toBe(200);
  expect(queries).toEqual([expect.objectContaining({ limit: 5 })]);
});
