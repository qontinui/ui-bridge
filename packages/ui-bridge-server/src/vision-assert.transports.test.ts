/**
 * `POST /vision/assert` and the `/ai/assert` refusals, through both handler
 * factories and each HTTP adapter.
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { createAIHandlers, createHandlers, type ActionExecutorLike } from './handlers';
import { createExpressApp } from './express';
import { StandaloneServer } from './standalone';
import { createNextRouteHandlers } from './nextjs';
import { makeServerHandlers } from './__fixtures__/server-handlers';
import { fakeRegistryLike } from './__fixtures__/registry-like';
import { makeActionExecutorLike } from './__fixtures__/action-executor';
import { makeNextRequest } from './__fixtures__/next-request';
import { UI_BRIDGE_ROUTES } from './types';

const executor: ActionExecutorLike = makeActionExecutorLike({});
const factories = {
  createHandlers: () => createHandlers(fakeRegistryLike(), executor),
  createAIHandlers: () => createAIHandlers(fakeRegistryLike(), executor),
};

const EMPTY = [{ target: {} }, { target: { selector: '#x' } }];

describe.each(Object.entries(factories))(
  '%s refuses an assertion naming nothing',
  (_name, make) => {
    it.each(EMPTY)('%j notExists, single and batch', async (shape) => {
      const handlers = make();
      // Off the wire, so untyped: `selector` is not a `SearchCriteria` field.
      const assertion = JSON.parse(JSON.stringify({ ...shape, type: 'notExists' }));
      const single = await handlers.aiAssert(assertion);
      expect(single).toMatchObject({ success: false, code: 'UB-VALIDATION-ERROR' });
      const batchBody = JSON.parse(JSON.stringify({ assertions: [assertion] }));
      const batch = await handlers.aiAssertBatch(batchBody);
      expect(batch).toMatchObject({ success: false, code: 'UB-VALIDATION-ERROR' });
    });
  }
);

describe('visionAssert', () => {
  it('is routed', () => {
    expect(UI_BRIDGE_ROUTES).toContainEqual({
      method: 'POST',
      path: '/vision/assert',
      handler: 'visionAssert',
      bodyRequired: true,
    });
  });

  it('answers unknown without a DOM and refuses a malformed body', async () => {
    const handlers = makeServerHandlers();
    const ok = await handlers.visionAssert({
      assertions: [{ type: 'contrast_meets_wcag', element: 'x' }],
    });
    expect(ok.data?.results[0]).toMatchObject({
      outcome: 'unknown',
      code: 'capability_unavailable_in_build',
    });
    expect(await handlers.visionAssert({ assertions: 'no' })).toMatchObject({
      success: false,
      code: 'UB-VALIDATION-ERROR',
    });
  });
});

describe('POST /vision/assert through each adapter', () => {
  let server: Server | undefined;
  afterEach(() => {
    server?.close();
    server = undefined;
  });

  async function post(port: number, body: unknown, prefix = ''): Promise<unknown> {
    const res = await fetch(`http://127.0.0.1:${port}${prefix}/vision/assert`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    return res.json();
  }
  const refused = { success: false, code: 'UB-VALIDATION-ERROR' };

  it('express', async () => {
    server = createServer(
      createExpressApp(makeServerHandlers()) as Parameters<typeof createServer>[1]
    );
    await new Promise<void>((done) => server!.listen(0, '127.0.0.1', done));
    const port = (server.address() as AddressInfo).port;
    expect(await post(port, {}, '/ui-bridge')).toMatchObject(refused);
  });

  it('nextjs', async () => {
    const routes = createNextRouteHandlers(makeServerHandlers());
    const res = await routes.POST(
      makeNextRequest('http://localhost:3000/api/ui-bridge/vision/assert', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
      }),
      { params: Promise.resolve({ path: ['vision', 'assert'] }) }
    );
    expect(await res.json()).toMatchObject(refused);
  });

  it('standalone', async () => {
    const standalone = new StandaloneServer(makeServerHandlers(), { port: 0, host: '127.0.0.1' });
    await standalone.start();
    try {
      const { port } = standalone.getAddress()!;
      expect(await post(port, {}, '/ui-bridge')).toMatchObject(refused);
    } finally {
      await standalone.stop();
    }
  });
});
