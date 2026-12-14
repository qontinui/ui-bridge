/**
 * A component action's `waitAfter`, `waitAfterTimeout` and `waitAfterMinStable`
 * reach the executor from every entry point in THIS package: plan
 * `2026-12-13-game-bridge-followups-residue`, Phase 2.
 *
 * `@qontinui/ui-bridge`'s executor waits after a component action when the
 * request asks it to, and the engine validates the three fields. This package
 * only carries them: the whole-request hops hand the request on as it is, and
 * the route hoists every listed request field out of the body
 * (`component-action-request.ts`). Before the three were listed there, the
 * route merged them into the action's `params`, where no executor reads a wait.
 *
 * Every expectation is a hand-written literal.
 */

import { describe, it, expect, beforeEach } from 'vitest';
import { createHandlers } from './handlers';
import { fakeRegistryLike } from './__fixtures__/registry-like';
import { recordingExecutor } from './__fixtures__/action-executor';
import { makeNextRequest } from './__fixtures__/next-request';
import { createControlHandlers } from './nextjs';
import { UIBridgeWSHandler } from './websocket-handler';
import type { UIBridgeServerHandlers } from './types';

let seen: Array<Record<string, unknown>>;

function makeHandlers(): UIBridgeServerHandlers {
  return createHandlers(
    fakeRegistryLike({
      getComponent: () => ({ id: 'scene', name: 'Scene', actions: [] }),
    }),
    recordingExecutor((call) => seen.push(call))
  );
}

beforeEach(() => {
  seen = [];
});

describe('the three waitAfter fields reach the executor unchanged', () => {
  it('through the direct handler, handlers.ts executeComponentAction', async () => {
    await makeHandlers().executeComponentAction('scene', {
      action: 'camera.set',
      params: { zoom: 2 },
      waitAfter: 'scene:city',
      waitAfterTimeout: 4000,
      waitAfterMinStable: 120,
    });

    expect(seen).toEqual([
      {
        id: 'scene',
        action: 'camera.set',
        params: { zoom: 2 },
        waitAfter: 'scene:city',
        waitAfterTimeout: 4000,
        waitAfterMinStable: 120,
      },
    ]);
  });

  it('through invokeComponentAction, hoisted out of the body rather than merged into params', async () => {
    await makeHandlers().invokeComponentAction('scene', 'camera.set', {
      zoom: 2,
      waitAfter: ['scene:city', 'network'],
      waitAfterTimeout: 4000,
      waitAfterMinStable: 120,
    });

    expect(seen).toEqual([
      {
        id: 'scene',
        action: 'camera.set',
        params: { zoom: 2 },
        waitAfter: ['scene:city', 'network'],
        waitAfterTimeout: 4000,
        waitAfterMinStable: 120,
      },
    ]);
  });

  it('through the Next.js route in nextjs.ts, from the POST body', async () => {
    const control = createControlHandlers(makeHandlers());

    const request = makeNextRequest(
      'https://test.local/control/component/scene/action/camera.set',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          params: { zoom: 2 },
          waitAfter: { indicator: '.loading' },
          waitAfterTimeout: 2500,
        }),
      }
    );

    await control.component.POST(request, {
      params: Promise.resolve({ id: 'scene', actionId: 'camera.set' }),
    });

    expect(seen).toEqual([
      {
        id: 'scene',
        action: 'camera.set',
        params: { zoom: 2 },
        waitAfter: { indicator: '.loading' },
        waitAfterTimeout: 2500,
      },
    ]);
  });

  it('through the WebSocket handler in websocket-handler.ts, from the payload', async () => {
    const ws = new UIBridgeWSHandler(makeHandlers());
    const socket = {
      send: () => {},
      close: () => {},
      readyState: 1,
      onmessage: undefined as ((event: { data: string }) => void) | undefined,
      onclose: undefined,
      onerror: undefined,
    };
    ws.handleConnection(socket);

    socket.onmessage?.({
      data: JSON.stringify({
        id: 'req-1',
        type: 'executeComponentAction',
        timestamp: 0,
        payload: {
          componentId: 'scene',
          action: 'camera.set',
          params: { zoom: 2 },
          waitAfter: 'idle',
          waitAfterTimeout: 900,
          waitAfterMinStable: 50,
        },
      }),
    });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(seen).toEqual([
      {
        id: 'scene',
        action: 'camera.set',
        params: { zoom: 2 },
        waitAfter: 'idle',
        waitAfterTimeout: 900,
        waitAfterMinStable: 50,
      },
    ]);
  });
});
