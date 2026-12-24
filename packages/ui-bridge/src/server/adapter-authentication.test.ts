/**
 * What an adapter answers to a caller its `authenticate` refuses. The
 * discovery and health routes are served beside the route table, so each is
 * checked to sit behind the same refusal as a table route. Express serves
 * `/health` on the app, outside the router `authenticate` guards, on purpose:
 * a liveness probe carries no credential.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createExpressApp } from './express';
import { createNextRouteHandlers } from './nextjs';
import { makeServerHandlers } from './__fixtures__/server-handlers';
import { makeNextRequest } from './__fixtures__/next-request';

const BASE = '/ui-bridge';

let server: Server | undefined;

afterEach(async () => {
  const open = server;
  server = undefined;
  if (!open) return;
  open.closeAllConnections();
  await new Promise<void>((resolve) => open.close(() => resolve()));
});

describe('Next.js', () => {
  it.each([
    ['refuses', false, 401],
    ['answers', true, 200],
  ])('%s /_routes, /health and /status when authenticate says %s', async (_n, allowed, status) => {
    const authenticate = vi.fn(async () => allowed);
    const { GET } = createNextRouteHandlers(makeServerHandlers(), { authenticate });
    for (const path of ['_routes', 'health', 'status']) {
      const res = await GET(makeNextRequest(`http://app.test${BASE}/${path}`), {
        params: { path: [path] },
      });
      expect([path, res.status]).toEqual([path, status]);
    }
    expect(authenticate).toHaveBeenCalledTimes(3);
  });
});

describe('Express', () => {
  it.each([
    ['refuses', false, 401],
    ['answers', true, 200],
  ])('%s /_routes when authenticate says %s', async (_n, allowed, status) => {
    const app = createExpressApp(makeServerHandlers(), {
      basePath: BASE,
      authenticate: async () => allowed,
    });
    server = createServer(app as Parameters<typeof createServer>[1]);
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;

    const res = await fetch(`http://127.0.0.1:${port}${BASE}/_routes`);

    expect(res.status).toBe(status);
  });
});
