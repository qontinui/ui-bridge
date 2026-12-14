/**
 * The native element and component routes refuse a wait they cannot run:
 * plan `2026-12-13-game-bridge-followups-residue`, Phase 2.
 *
 * `@qontinui/ui-bridge` waits after an element or component action when the
 * request sends `waitAfter`. This package's executor has no idle detector, so
 * it cannot. The element route handed `waitAfter` to the executor, which never
 * read it, and the component route never read it at all: either way the action
 * answered success with no wait. Both routes now refuse a `waitAfter` that asks
 * for a wait with `NOT_SUPPORTED`, naming the fields sent, before the action
 * runs. `waitAfterTimeout` and `waitAfterMinStable` only shape that wait, so
 * they are refused only beside such a `waitAfter`.
 *
 * Every expectation is a hand-written literal.
 */

import { describe, it, expect, beforeEach } from 'vitest';
import { createServerHandlers } from './handlers';
import { NativeUIBridgeServer } from './http-server';
import { NativeUIBridgeRegistry } from '../core/registry';
import { DefaultNativeActionExecutor } from '../control/action-executor';
import { fakeExecutor, okAction } from '../control/__fixtures__/action-executor';

/** Which executor methods ran: the routes must not reach one for a refused wait. */
let ran: string[];

function handlers() {
  return createServerHandlers(
    new NativeUIBridgeRegistry(),
    fakeExecutor({
      executeAction: async () => {
        ran.push('executeAction');
        return okAction();
      },
      executeComponentAction: async () => {
        ran.push('executeComponentAction');
        return { success: true, result: 'ok', durationMs: 0, timestamp: 0 };
      },
    })
  );
}

function elementAction(body: Record<string, unknown>) {
  return handlers().executeAction({
    params: { id: 'login-button' },
    query: {},
    body: { action: 'press', ...body },
  });
}

function componentAction(body: Record<string, unknown>) {
  return handlers().executeComponentAction({
    params: { id: 'login-form', actionId: 'submit' },
    query: {},
    body: { params: {}, ...body },
  });
}

beforeEach(() => {
  ran = [];
});

describe.each([
  ['the element route, executeAction', elementAction],
  ['the component route, executeComponentAction', componentAction],
])('%s', (_route, send) => {
  it("refuses { waitAfter: 'idle' } with NOT_SUPPORTED, naming the field, before the action runs", async () => {
    const response = await send({ waitAfter: 'idle' });

    expect(response.success).toBe(false);
    expect(response.code).toBe('NOT_SUPPORTED');
    expect(response.error).toContain("'waitAfter'");
    expect(response.error).not.toContain("'waitAfterTimeout'");
    expect(ran).toEqual([]);
  });

  it('refuses a waitAfter sent with its timeout, naming both fields', async () => {
    const response = await send({ waitAfter: 'idle', waitAfterTimeout: 500 });

    expect(response.success).toBe(false);
    expect(response.code).toBe('NOT_SUPPORTED');
    expect(response.error).toContain("'waitAfter', 'waitAfterTimeout'");
    expect(ran).toEqual([]);
  });

  it('runs a request whose waitAfter is null, which asks for no wait', async () => {
    const response = await send({ waitAfter: null });

    expect(response.success).toBe(true);
    expect(ran).toHaveLength(1);
  });

  it('runs a request that sends a waitAfterTimeout without a waitAfter', async () => {
    const response = await send({ waitAfterTimeout: 500 });

    expect(response.success).toBe(true);
    expect(ran).toHaveLength(1);
  });
});

it('the element route refuses a waitAfter inside the relay envelope too', async () => {
  const response = await handlers().executeAction({
    params: {},
    query: {},
    body: { id: 'login-button', request: { action: 'press', waitAfter: 'idle' } },
  });

  expect(response.success).toBe(false);
  expect(response.code).toBe('NOT_SUPPORTED');
  expect(ran).toEqual([]);
});

// The way a client reaches the route: an HTTP request through the server, which
// the transports (the HTTP adapter, the cloud relay) hand every request to. The
// status line reads the refusal too: 501, since this bridge will never run it.
it('an HTTP request to the component route asking for a wait is answered 501 before the action runs', async () => {
  const registry = new NativeUIBridgeRegistry();
  registry.registerComponent('login-form', {
    name: 'Login form',
    actions: [
      {
        id: 'submit',
        handler: () => {
          ran.push('submit');
          return 'ok';
        },
      },
    ],
  });
  const server = new NativeUIBridgeServer(registry, new DefaultNativeActionExecutor(registry));

  const response = await server.handleRequest({
    method: 'POST',
    path: '/ui-bridge/control/component/login-form/action/submit',
    headers: { 'Content-Type': 'application/json' },
    query: {},
    body: { params: {}, waitAfter: 'idle' },
  });
  const answer = JSON.parse(response.body) as { success: boolean; code?: string };

  expect(response.status).toBe(501);
  expect(answer.success).toBe(false);
  expect(answer.code).toBe('NOT_SUPPORTED');
  expect(ran).toEqual([]);
});
