/**
 * The Next.js App Router `params` contract, pinned in both directions.
 *
 * `createUIBridgeHandler()` and
 * `createNextRouteHandlers()` are what a reader exports from
 * `app/api/ui-bridge/[...path]/route.ts`. Until this test existed they were
 * typed `context: { params: Record<string, string> }`, which is wrong on BOTH
 * halves of this package's declared `next` peer range (`>=13.0.0`):
 *
 *   - from Next 15 `params` is a PROMISE, so `next build` fails the
 *     generated route validator in `.next/types/validator.ts` — a hard build
 *     failure, not a warning;
 *   - a catch-all segment yields `string[]`, never `string`, so the declared
 *     value type contradicted the handler's own `Array.isArray` branch.
 *
 * Both shapes are asserted at RUNTIME here, through the catch-all handler and
 * through the granular `createControlHandlers` routes, which read `id` from
 * `params` too.
 */

import { describe, it, expect, onTestFinished, vi } from 'vitest';
import {
  createControlHandlers,
  createNextRouteHandlers,
  createUIBridgeHandler,
  type NextRouteHandler,
} from './nextjs';
import { CommandRelay } from './command-relay';
import { createHandlers, type ActionExecutorLike, type RegistryLike } from './handlers';
import type { ControlSnapshot } from '../control';
import { UI_BRIDGE_ROUTES } from './types';
import { makeServerHandlers } from './__fixtures__/server-handlers';

type NextRequest = Parameters<NextRouteHandler>[0];

/**
 * A catch-all route request, as Next constructs it for `/api/ui-bridge/*`.
 * `nextUrl` is the one thing Next adds over a plain `Request` that the handler
 * reads (for GET query params), so it is supplied rather than stubbed away.
 */
function request(path: string, method = 'GET'): NextRequest {
  const url = `http://localhost:3000/api/ui-bridge${path}`;
  return Object.assign(new Request(url, { method }), { nextUrl: new URL(url) });
}

describe('Next.js route params', () => {
  // Built per call so each test enters through the exported factory itself.
  const handler: NextRouteHandler = (req, context) => createUIBridgeHandler()(req, context);

  it('resolves a catch-all path when params is a Promise (Next >= 15)', async () => {
    const res = await handler(request('/control/elements'), {
      params: Promise.resolve({ path: ['control', 'elements'] }),
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ success: true });
  });

  it('resolves the same path when params is a plain object (Next < 15)', async () => {
    const res = await handler(request('/control/elements'), {
      params: { path: ['control', 'elements'] },
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ success: true });
  });

  it('serves the route a Promise params names, not a fallback', async () => {
    const res = await handler(request('/control/components'), {
      params: Promise.resolve({ path: ['control', 'components'] }),
    });

    expect(res.status).toBe(200);
    // `/control/components` is only reachable once `path` resolved; a params
    // shape the handler cannot read would build `/undefined` and 404 instead.
    expect(await res.json()).toMatchObject({ success: true, data: { components: [] } });
  });

  // Next decodes each segment before it hands them over, so an id holding a `/`
  // arrives as ONE array entry and must not become two path segments.
  it.each(['nav-/admin/coord/ci', '50%25 off', '100%', 'a b?c#d'])(
    'keeps a decoded id as one segment and hands it over verbatim: %j',
    async (id) => {
      const seen: string[] = [];
      const routes = createNextRouteHandlers(
        makeServerHandlers({
          getElement: async (requested) => {
            seen.push(requested);
            return { success: true, timestamp: 0 };
          },
        })
      );

      const res = await routes.GET(request(`/control/element/${encodeURIComponent(id)}`), {
        params: Promise.resolve({ path: ['control', 'element', id] }),
      });

      expect(res.status).toBe(200);
      expect(seen).toEqual([id]);
    }
  );

  // The relay's tab routes read their id out of the same path.
  it.each(['100%', '50%25', 'tab/1'])('targets the tab a decoded id names: %j', async (tabId) => {
    const relay = new CommandRelay({ globalPrefix: `route-params-${encodeURIComponent(tabId)}` });
    onTestFinished(() => relay.destroy());
    const queued = vi.spyOn(relay, 'queueCommand').mockResolvedValue({ ok: true });
    const routes = createNextRouteHandlers({}, { relay });

    const res = await routes.POST(request(`/tabs/${encodeURIComponent(tabId)}/activate`, 'POST'), {
      params: Promise.resolve({ path: ['tabs', tabId, 'activate'] }),
    });

    expect(res.status).toBe(200);
    expect(queued.mock.calls.map(([, , options]) => options?.targetTabId)).toEqual([tabId]);
  });

  it('serves route discovery through the awaited params, not around it', async () => {
    const res = await handler(request('/_routes'), {
      params: Promise.resolve({ path: ['_routes'] }),
    });

    expect(res.status).toBe(200);
    // Reachable only once `path` resolved; a params shape the handler cannot
    // read would 404 here instead.
    const body = (await res.json()) as { success: boolean; data: { count: number } };
    expect(body.success).toBe(true);
    expect(body.data.count).toBe(UI_BRIDGE_ROUTES.length);
  });

  it('answers /health with no relay, as the express and standalone adapters do', async () => {
    const res = await handler(request('/health'), {
      params: Promise.resolve({ path: ['health'] }),
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: 'ok' });
  });

  it('404s an unknown path rather than mistaking it for the catch-all root', async () => {
    const res = await handler(request('/nope'), {
      params: Promise.resolve({ path: ['nope'] }),
    });

    expect(res.status).toBe(404);
  });
});

describe('Next.js granular route params', () => {
  /** One element, so a read by the right id answers 200 and any other id 404s. */
  const element: ControlSnapshot['elements'][number] = {
    id: 'el-1',
    type: 'button',
    actions: ['click'],
    registeredAt: 0,
    mounted: true,
    state: {
      visible: true,
      enabled: true,
      disabled: false,
      ariaDisabled: false,
      ariaBusy: false,
      focused: false,
      rect: { x: 0, y: 0, width: 10, height: 10, top: 0, right: 10, bottom: 10, left: 0 },
    },
  };
  const registry: RegistryLike = {
    getAllElements: () => [element],
    getElement: (id) => (id === element.id ? element : undefined),
    getAllComponents: () => [],
    getComponent: () => undefined,
    createSnapshot: () => ({
      timestamp: 0,
      elements: [element],
      components: [],
      workflows: [],
      activeRuns: [],
    }),
  };
  const executor: ActionExecutorLike = {
    executeAction: async () => ({ success: false, error: 'not used', timestamp: 0 }),
    executeComponentAction: async () => ({ success: false, error: 'not used', timestamp: 0 }),
  };
  /** The granular routes, built per test from the exported factory. */
  const controlRoutes = () => createControlHandlers(createHandlers(registry, executor));

  it('reads the element id from a Promise params (Next >= 15)', async () => {
    const res = await controlRoutes().element.GET(request('/control/element/el-1'), {
      params: Promise.resolve({ id: 'el-1' }),
    });

    expect(await res.json()).toMatchObject({ success: true, data: { id: 'el-1' } });
  });

  it('reads the element id from a plain params object (Next < 15)', async () => {
    const res = await controlRoutes().element.GET(request('/control/element/el-1'), {
      params: { id: 'el-1' },
    });

    expect(await res.json()).toMatchObject({ success: true, data: { id: 'el-1' } });
  });
});
