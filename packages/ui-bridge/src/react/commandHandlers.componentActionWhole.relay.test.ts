/**
 * A component action crosses every hop whole: the request on the way in, and
 * the response on the way out.
 *
 * Plan `2026-11-10-ui-bridge-relay-and-assert-batch-drop-fields-and-headless-leaks-chromium`,
 * Phase 5 (D1, option B). Fix A (`54e3d71`, `c0140c4`, `de78b84`) made the
 * relay carry `verifyEffect` by adding it to typed picks and to a hand-listed
 * response envelope, one field at a time. The next field added to
 * `ComponentActionRequest` or `ComponentActionResponse` would have been dropped
 * the same way, and the envelope already dropped `stack`.
 *
 * So these tests use fields that no hop has ever heard of. A hop passes only
 * when it forwards whole, or when it reads the one field list,
 * `COMPONENT_ACTION_REQUEST_FIELDS`, which the compiler keeps exhaustive.
 *
 * Every expectation is a hand-written literal.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { resetGlobalRegistry, getGlobalRegistry } from '../core/registry';
import { DefaultActionExecutor } from '../control/action-executor';
import { resetGlobalEffectStore } from '../control/effect-store';
import { resetGlobalActionWindowRegistry } from '../control/action-window-registry';
import { createHandlers, type ActionExecutorLike, type RegistryLike } from '../server/handlers';
import type { ComponentActionRequest } from '../control/types';
import {
  asIfARequestField,
  listener,
  overTheWire,
  relayIntoListener,
  relayQueueingInto,
} from './__tests__/relay-into-listener';
import { createRelayHandlers } from '../server/relay-handlers';
import { createNextRouteHandlers } from '../server/nextjs';

function registryLike(): RegistryLike {
  const reg = getGlobalRegistry();
  return {
    getAllElements: () => reg.getAllElements(),
    getElement: (id) => reg.getElement(id),
    getAllComponents: () => reg.getAllComponents(),
    getComponent: (id) => reg.getComponent(id),
    getComponentState: (id) => reg.getComponentState?.(id) ?? null,
    createSnapshot: () => reg.createSnapshot() as ReturnType<RegistryLike['createSnapshot']>,
  };
}

/** Every request a recording executor was handed, with the component it named. */
let seen: Array<{ id: string; request: ComponentActionRequest }>;

function recordingExecutor(): ActionExecutorLike {
  return {
    executeAction: async () => ({ success: true }),
    executeComponentAction: async (id, request) => {
      seen.push({ id, request });
      return { success: true, result: 'ok', durationMs: 1, timestamp: 0 };
    },
  };
}

beforeEach(() => {
  seen = [];
  resetGlobalRegistry();
  resetGlobalEffectStore();
  resetGlobalActionWindowRegistry();
  getGlobalRegistry().registerComponent('plain', {
    name: 'Plain',
    actions: [{ id: 'go', handler: () => 'went' }],
  });
});

afterEach(() => {
  resetGlobalEffectStore();
  resetGlobalActionWindowRegistry();
  vi.restoreAllMocks();
});

describe('the listener hands the executor the wire request whole', () => {
  it('executeComponentAction (relay spelling) passes on a field it has never heard of', async () => {
    const spy = vi.spyOn(DefaultActionExecutor.prototype, 'executeComponentAction');

    await listener('executeComponentAction', {
      id: 'plain',
      request: { action: 'go', params: { size: 2 }, futureOptIn: 'x' },
    });

    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0][0]).toBe('plain');
    expect(spy.mock.calls[0][1]).toEqual({ action: 'go', params: { size: 2 }, futureOptIn: 'x' });
  });

  it('executeComponentAction reads the action from actionId, and actionId stays behind', async () => {
    const spy = vi.spyOn(DefaultActionExecutor.prototype, 'executeComponentAction');

    await listener('executeComponentAction', {
      id: 'plain',
      request: { actionId: 'go', futureOptIn: 'x' },
    });

    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0][1]).toEqual({ action: 'go', futureOptIn: 'x' });
  });

  // The runner's SDK route (`sdk_client.rs` `handle_component_action`) sends the
  // wrapper vocabulary's `{componentId, actionId, body}` under this same action
  // name; before this arm read it, the arm destructured `request` from it and
  // threw "Cannot destructure property 'id' of 'source'" (temp-runner probe,
  // plan 2026-12-06-scene-actions-have-no-batch-step-mcp-tool-or-runner-door).
  it('executeComponentAction (runner vocabulary spelling) reads body as the HTTP route reads it', async () => {
    const spy = vi.spyOn(DefaultActionExecutor.prototype, 'executeComponentAction');

    const answer = await listener('executeComponentAction', {
      componentId: 'plain',
      actionId: 'go',
      body: {
        params: { size: 2, flat: 9 },
        flat: 1,
        other: 3,
        timeoutMs: 500,
        requestId: 'r-1',
        verifyEffect: true,
        tabId: 't1',
        __callerUserId: 'u1',
      },
    });

    expect(answer).not.toHaveProperty('success', false);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0][0]).toBe('plain');
    // Explicit params win over a flat key of the same name; the three request
    // fields are hoisted; routing keys stay behind.
    expect(spy.mock.calls[0][1]).toEqual({
      action: 'go',
      params: { flat: 9, other: 3, size: 2 },
      timeoutMs: 500,
      requestId: 'r-1',
      verifyEffect: true,
    });
  });

  it('executeComponentAction with both request and componentId takes the relay shape', async () => {
    const spy = vi.spyOn(DefaultActionExecutor.prototype, 'executeComponentAction');

    await listener('executeComponentAction', {
      id: 'plain',
      componentId: 'elsewhere',
      request: { action: 'go', params: { size: 2 } },
    });

    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0][0]).toBe('plain');
    expect(spy.mock.calls[0][1]).toEqual({ action: 'go', params: { size: 2 } });
  });

  it('executeComponentAction (runner vocabulary spelling) with a non-object body runs with empty params', async () => {
    const spy = vi.spyOn(DefaultActionExecutor.prototype, 'executeComponentAction');

    await listener('executeComponentAction', {
      componentId: 'plain',
      actionId: 'go',
      body: [1, 2],
    });

    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0][1]).toEqual({ action: 'go', params: {} });
  });

  it('executeComponentAction (runner vocabulary spelling) with no body runs the action with empty params', async () => {
    const spy = vi.spyOn(DefaultActionExecutor.prototype, 'executeComponentAction');

    await listener('executeComponentAction', { componentId: 'plain', actionId: 'go' });

    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0][1]).toEqual({ action: 'go', params: {} });
  });

  it('executeComponentAction with a null payload answers an error instead of throwing', async () => {
    const spy = vi.spyOn(DefaultActionExecutor.prototype, 'executeComponentAction');

    const answer = await listener(
      'executeComponentAction',
      // type-boundary: the subject is a null payload off the wire, which the payload type forbids.
      null as unknown as Record<string, unknown>
    );

    expect(spy).not.toHaveBeenCalled();
    expect(answer).toHaveProperty('success', false);
  });

  it('execute_component_action (IPC spelling) passes on a field it has never heard of, and leaves its routing keys behind', async () => {
    const spy = vi.spyOn(DefaultActionExecutor.prototype, 'executeComponentAction');

    await listener('execute_component_action', {
      componentId: 'plain',
      actionId: 'go',
      params: { size: 2 },
      futureOptIn: 'x',
    });

    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0][0]).toBe('plain');
    expect(spy.mock.calls[0][1]).toEqual({ action: 'go', params: { size: 2 }, futureOptIn: 'x' });
  });
});

describe('POST /control/component/:id/action/:actionId carries a new request field to the executor', () => {
  it('over the relay: invokeComponentAction, then componentActionInvocation, then the listener', async () => {
    const spy = vi.spyOn(DefaultActionExecutor.prototype, 'executeComponentAction');
    // Entered where an app serving the relay is entered: the Next.js catch-all
    // route over createRelayHandlers, with only the browser tab replaced by the
    // listener.
    const routes = createNextRouteHandlers(
      createRelayHandlers(
        relayQueueingInto((action, payload) => listener(action, overTheWire(payload)))
      )
    );
    const url = 'http://localhost/api/ui-bridge/control/component/plain/action/go';
    const request = Object.assign(
      new Request(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ layoutId: 'single', futureOptIn: 'x' }),
      }),
      { nextUrl: new URL(url) }
    );

    const reply = await asIfARequestField('futureOptIn', () =>
      routes.POST(request, {
        params: { path: ['control', 'component', 'plain', 'action', 'go'] },
      })
    );
    const res = (await reply.json()) as Record<string, unknown>;

    expect(res.success).toBe(true);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0][1]).toEqual({
      action: 'go',
      params: { layoutId: 'single' },
      futureOptIn: 'x',
    });
  });

  it('on the direct route (server/handlers.ts invokeComponentAction)', async () => {
    const handlers = createHandlers(registryLike(), recordingExecutor());

    await asIfARequestField('futureOptIn', () =>
      handlers.invokeComponentAction('plain', 'go', { layoutId: 'single', futureOptIn: 'x' })
    );

    expect(seen).toEqual([
      {
        id: 'plain',
        request: { action: 'go', params: { layoutId: 'single' }, futureOptIn: 'x' },
      },
    ]);
  });

  it('the direct whole-request handler (server/handlers.ts executeComponentAction) passes on a field it has never heard of', async () => {
    const handlers = createHandlers(registryLike(), recordingExecutor());
    const request = { action: 'go', params: {}, futureOptIn: 'x' };

    await handlers.executeComponentAction('plain', request);

    expect(seen).toEqual([
      { id: 'plain', request: { action: 'go', params: {}, futureOptIn: 'x' } },
    ]);
  });
});

describe('the relay predict arm (predictComponentAction)', () => {
  // The relay hands the predict request to the listener as it came, and the
  // listener hands `requestId` to the executor as it came. So the executor is
  // where a non-string one is caught.
  it('echoes a string requestId and drops a non-string one', async () => {
    const handlers = relayIntoListener();

    const echoed = overTheWire(
      await handlers.predictComponentAction('plain', 'go', { requestId: 'req-p' })
    );
    const dropped = overTheWire(
      await handlers.predictComponentAction('plain', 'go', {
        // type-boundary: the subject is a non-string requestId off the wire, which the request type forbids
        requestId: 42 as unknown as string,
      })
    );

    expect(echoed.success).toBe(true);
    expect((echoed.data as Record<string, unknown>).requestId).toBe('req-p');
    expect(dropped.success).toBe(true);
    expect('requestId' in (dropped.data as Record<string, unknown>)).toBe(false);
  });
});

describe('the listener hands the relay caller the executor response whole', () => {
  it('a response field the listener has never heard of reaches the caller', async () => {
    const response = {
      success: true,
      result: 'went',
      durationMs: 3,
      timestamp: 4,
      futureVerdict: { settled: true },
    };
    vi.spyOn(DefaultActionExecutor.prototype, 'executeComponentAction').mockResolvedValue(response);

    const res = overTheWire(await relayIntoListener().invokeComponentAction('plain', 'go', {}));

    expect(res.success).toBe(true);
    expect(res.data).toEqual({
      success: true,
      result: 'went',
      durationMs: 3,
      timestamp: 4,
      futureVerdict: { settled: true },
    });
  });

  it('a throwing handler’s stack reaches the caller, as it already does on the direct route', async () => {
    getGlobalRegistry().registerComponent('broken', {
      name: 'Broken',
      actions: [
        {
          id: 'go',
          handler: () => {
            throw new Error('handler blew up');
          },
        },
      ],
    });

    // Control: the direct route answers with the executor's response whole.
    const direct = overTheWire(
      await createHandlers(
        registryLike(),
        new DefaultActionExecutor(getGlobalRegistry())
      ).invokeComponentAction('broken', 'go', {})
    );
    expect((direct.data as Record<string, unknown>).stack).toContain('Error: handler blew up');

    const relayed = overTheWire(
      await relayIntoListener().invokeComponentAction('broken', 'go', {})
    );
    const data = relayed.data as Record<string, unknown>;

    expect(relayed.success).toBe(false);
    expect(data.success).toBe(false);
    expect(data.error).toBe('handler blew up');
    expect(typeof data.stack).toBe('string');
    expect(data.stack).toContain('Error: handler blew up');
  });
});
