/**
 * `relayWithFallback`'s eleven users answer a failed relay read as a FAILURE
 * (plan 2026-11-08-relayed-ui-bridge-actions-have-no-browser-case, Phase 5,
 * D6). It is `liveRelayRead`'s rule:
 *
 *   - a live success passes through;
 *   - the tab's resolved inner `{ success: false, code }` is a failure
 *     carrying that code (never an outer success);
 *   - a live rejection — a `TabReportedFailure`, a destroyed relay — is that
 *     failure, never the default;
 *   - only NO live answer reaches the default, and even then the verdict is
 *     `success: false`: `data` is the handler's literal default and `_meta`
 *     carries `{ fallback: true, reason }` (plus `tabFailure`, the payload a
 *     tab posted with a no-case refusal, since `data` holds the default).
 *
 * `getSpecs` answers the server's injected specs only where the default would
 * answer (no live answer), or when the tab answered that it holds none; every
 * live failure is that failure.
 *
 * Every case drives `createRelayHandlers` through a spied
 * `relay.queueCommand`; the defaults are spelled as literals.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { CommandRelay, RelayDestroyedError, TabRoutingError } from './command-relay';
import { NoLiveAnswer, TabReportedFailure } from './live-answer';
import { createRelayHandlers } from './relay-handlers';
import type { APIResponse, UIBridgeServerHandlers } from './types';

const relays: CommandRelay[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  for (const relay of relays.splice(0)) relay.destroy();
});

function freshRelay(): CommandRelay {
  const relay = new CommandRelay({
    globalPrefix: `__uiBridgeRelayWithFallback_${Math.random().toString(36).slice(2, 10)}`,
    proactiveSnapshot: false,
  });
  relays.push(relay);
  return relay;
}

interface User {
  /** The handler, as the route calls it. */
  name: string;
  /** The relayed action it sends. */
  action: string;
  /** The payload it relays, exactly. */
  payload: unknown;
  /** Its literal default for a read that got no live answer. */
  fallback: unknown;
  call(h: UIBridgeServerHandlers): Promise<APIResponse<unknown>>;
}

const USERS: User[] = [
  {
    name: 'getActionHistory',
    action: 'getActionHistory',
    payload: { limit: 5 },
    fallback: [],
    call: (h) => h.getActionHistory!({ limit: 5 } as never) as Promise<APIResponse<unknown>>,
  },
  {
    name: 'getRecentEffects',
    action: 'getRecentEffects',
    payload: { limit: 5 },
    fallback: [],
    call: (h) => h.getRecentEffects!({ limit: 5 } as never) as Promise<APIResponse<unknown>>,
  },
  {
    name: 'getStates',
    action: 'getStates',
    payload: {},
    fallback: [],
    call: (h) => h.getStates!() as Promise<APIResponse<unknown>>,
  },
  {
    name: 'getActiveStates',
    action: 'getActiveStates',
    payload: {},
    fallback: [],
    call: (h) => h.getActiveStates!() as Promise<APIResponse<unknown>>,
  },
  {
    name: 'getStateGroups',
    action: 'getStateGroups',
    payload: {},
    fallback: [],
    call: (h) => h.getStateGroups!() as Promise<APIResponse<unknown>>,
  },
  {
    name: 'getTransitions',
    action: 'getTransitions',
    payload: {},
    fallback: [],
    call: (h) => h.getTransitions!() as Promise<APIResponse<unknown>>,
  },
  {
    name: 'getStateSnapshot',
    action: 'getStateSnapshot',
    payload: {},
    fallback: {
      timestamp: expect.any(Number),
      activeStates: [],
      states: [],
      groups: [],
      transitions: [],
    },
    call: (h) => h.getStateSnapshot!() as Promise<APIResponse<unknown>>,
  },
  {
    name: 'listIntents',
    action: 'listIntents',
    payload: {},
    fallback: [],
    call: (h) => h.listIntents!() as Promise<APIResponse<unknown>>,
  },
  {
    name: 'getAnnotations',
    action: 'getAnnotations',
    payload: {},
    fallback: {},
    call: (h) => h.getAnnotations!() as Promise<APIResponse<unknown>>,
  },
  {
    name: 'getSpecs (no injected specs)',
    action: 'getSpecs',
    payload: {},
    fallback: {},
    call: (h) => h.getSpecs!() as Promise<APIResponse<unknown>>,
  },
  {
    name: 'getElementHistory',
    action: 'getElementHistory',
    payload: { elementId: 'el-1', options: { limit: 3 } },
    fallback: [],
    call: (h) =>
      h.getElementHistory!('el-1', { limit: 3 } as never) as Promise<APIResponse<unknown>>,
  },
];

/** The `_meta.reason` of a default served after no live answer. */
function fallbackReason(action: string, cause: string): string {
  return (
    `Relay command '${action}' got no live answer (${cause}) — ` +
    "answered from a default value, not the page, which can be stale or another tab's."
  );
}

/** A non-empty success payload each handler passes through untouched. */
const LIVE_PAYLOAD = { live: ['answer'], count: 1 };

describe.each(USERS)('relayWithFallback · $name', ({ action, payload, fallback, call }) => {
  it('no live answer (not_delivered): UB-ACTION-FAILED, the literal default under data, _meta.fallback', async () => {
    const relay = freshRelay();
    const spy = vi
      .spyOn(relay, 'queueCommand')
      .mockRejectedValue(new NoLiveAnswer(`nothing carried ${action}`, 'not_delivered'));
    const result = await call(createRelayHandlers(relay));

    expect(spy).toHaveBeenCalledWith(action, payload, undefined);
    expect(result.success).toBe(false);
    expect(result.code).toBe('UB-ACTION-FAILED');
    expect(result.error).toMatch(new RegExp(`^nothing carried ${action}`));
    expect(result.data).toEqual(fallback);
    expect(result._meta).toEqual({
      fallback: true,
      reason: fallbackReason(action, 'no browser tab is connected to receive it'),
    });
  });

  it('no live answer (unanswered): UB-ACTION-TIMEOUT, the literal default under data, _meta.fallback', async () => {
    const relay = freshRelay();
    const spy = vi
      .spyOn(relay, 'queueCommand')
      .mockRejectedValue(new NoLiveAnswer(`Command ${action} timed out`, 'unanswered'));
    const result = await call(createRelayHandlers(relay));

    expect(spy).toHaveBeenCalledWith(action, payload, undefined);
    expect(result.success).toBe(false);
    expect(result.code).toBe('UB-ACTION-TIMEOUT');
    expect(result.error).toMatch(new RegExp(`^Command ${action} timed out`));
    expect(result.data).toEqual(fallback);
    expect(result._meta).toEqual({
      fallback: true,
      reason: fallbackReason(action, 'no tab answered it in time'),
    });
  });

  it('a tab with no case for the action is no live answer: the default, as a failure', async () => {
    const relay = freshRelay();
    vi.spyOn(relay, 'queueCommand').mockRejectedValue(
      new TabReportedFailure(`Unknown command action: ${action}`)
    );
    const result = await call(createRelayHandlers(relay));

    expect(relay.queueCommand).toHaveBeenCalledWith(action, payload, undefined);
    expect(result.success).toBe(false);
    expect(result.code).toBe('UB-ACTION-FAILED');
    expect(result.data).toEqual(fallback);
    expect(result._meta).toEqual({
      fallback: true,
      reason: fallbackReason(action, `the tab's UI Bridge SDK has no ${action} case`),
    });
  });

  it('a no-case refusal the tab posted a payload with keeps it under _meta.tabFailure', async () => {
    const relay = freshRelay();
    const posted = {
      success: false,
      error: `Unknown command action: ${action}`,
      code: 'HANDLER_ERROR',
      failureDetails: { errorCode: 'HANDLER_ERROR' },
    };
    vi.spyOn(relay, 'queueCommand').mockRejectedValue(
      new TabReportedFailure(`Unknown command action: ${action}`, posted, 'tab-a')
    );
    const result = await call(createRelayHandlers(relay));

    expect(result.success).toBe(false);
    expect(result.code).toBe('HANDLER_ERROR');
    expect(result.data).toEqual(fallback);
    expect(result._meta).toEqual({
      fallback: true,
      reason: fallbackReason(action, `the tab's UI Bridge SDK has no ${action} case`),
      tabFailure: posted,
    });
  });

  it("the tab's inner failure is a failure carrying its code, never an outer success", async () => {
    const relay = freshRelay();
    const inner = { success: false, code: 'SOME_CODE', error: 'the page could not read it' };
    vi.spyOn(relay, 'queueCommand').mockResolvedValue(inner as never);
    const result = await call(createRelayHandlers(relay));

    expect(result).toEqual({
      success: false,
      error: 'the page could not read it',
      code: 'SOME_CODE',
      data: inner,
      timestamp: expect.any(Number),
    });
  });

  it('a live success passes through', async () => {
    const relay = freshRelay();
    vi.spyOn(relay, 'queueCommand').mockResolvedValue(LIVE_PAYLOAD as never);
    const result = await call(createRelayHandlers(relay));

    expect(result).toEqual({ success: true, data: LIVE_PAYLOAD, timestamp: expect.any(Number) });
  });

  it('a destroyed relay is RELAY_DESTROYED, not the default', async () => {
    const relay = freshRelay();
    vi.spyOn(relay, 'queueCommand').mockRejectedValue(new RelayDestroyedError());
    const result = await call(createRelayHandlers(relay));

    expect(result.success).toBe(false);
    expect(result.code).toBe('RELAY_DESTROYED');
    expect((result as { httpStatus?: number }).httpStatus).toBe(503);
    expect(result.data).toBeUndefined();
    expect(result._meta).toBeUndefined();
  });

  it('a failure the tab reported is that failure, not the default', async () => {
    const relay = freshRelay();
    const posted = { success: false, code: 'TAB_CODE', error: 'the tab said no' };
    vi.spyOn(relay, 'queueCommand').mockRejectedValue(
      new TabReportedFailure('the tab said no', posted, 'tab-a')
    );
    const result = await call(createRelayHandlers(relay));

    expect(result).toEqual({
      success: false,
      error: 'the tab said no',
      code: 'TAB_CODE',
      data: posted,
      timestamp: expect.any(Number),
    });
  });
});

describe('relayWithFallback · routing', () => {
  it('a caller-scoped no-live-answer keeps the owner scope and still carries the default', async () => {
    const relay = freshRelay();
    const spy = vi
      .spyOn(relay, 'queueCommand')
      .mockRejectedValue(new NoLiveAnswer('no answer', 'not_delivered'));
    const result = await createRelayHandlers(relay).getStates!({ callerUserId: 'alice' });

    expect(spy).toHaveBeenCalledWith('getStates', {}, { ownerCheck: { userId: 'alice' } });
    expect(result.success).toBe(false);
    expect(result.data).toEqual([]);
    expect((result._meta as { fallback?: boolean }).fallback).toBe(true);
  });

  it("the context's tab pin reaches the relay as targetTabId", async () => {
    const relay = freshRelay();
    const spy = vi.spyOn(relay, 'queueCommand').mockResolvedValue([] as never);
    await createRelayHandlers(relay).getStates!({ targetTabId: 'tab-b' });

    expect(spy).toHaveBeenCalledWith('getStates', {}, { targetTabId: 'tab-b' });
  });

  it('a pinned tab that is gone is TAB_NOT_FOUND (404), not the default', async () => {
    const relay = freshRelay();
    vi.spyOn(relay, 'queueCommand').mockRejectedValue(
      new TabRoutingError('TAB_NOT_FOUND', 'tab-gone', [], 'tab tab-gone is not connected')
    );
    const result = await createRelayHandlers(relay).getStates!({ targetTabId: 'tab-gone' });

    expect(result.success).toBe(false);
    expect(result.code).toBe('TAB_NOT_FOUND');
    expect((result as { httpStatus?: number }).httpStatus).toBe(404);
    expect(result.data).toBeUndefined();
    expect(result._meta).toBeUndefined();
  });
});

describe('relayWithFallback · getSpecs with injected specs', () => {
  const specs = [{ specId: 'spec-a', config: { name: 'A' } }];
  const INJECTED = {
    success: true,
    data: { 'spec-a': { name: 'A' } },
    timestamp: expect.any(Number),
  };

  it.each([
    ['not_delivered', new NoLiveAnswer('no answer', 'not_delivered')],
    ['unanswered', new NoLiveAnswer('no answer', 'unanswered')],
    ['the no-case refusal', new TabReportedFailure('Unknown command action: getSpecs')],
  ])('no live answer (%s): serves the injected specs', async (_label, rejection) => {
    const relay = freshRelay();
    vi.spyOn(relay, 'queueCommand').mockRejectedValue(rejection);
    const result = await createRelayHandlers(relay, { specs }).getSpecs!();

    expect(result).toEqual(INJECTED);
  });

  it('a live answer holding no specs: serves the injected specs', async () => {
    const relay = freshRelay();
    vi.spyOn(relay, 'queueCommand').mockResolvedValue({} as never);
    const result = await createRelayHandlers(relay, { specs }).getSpecs!();

    expect(result).toEqual(INJECTED);
  });

  it('a live answer with specs: the live specs win', async () => {
    const relay = freshRelay();
    vi.spyOn(relay, 'queueCommand').mockResolvedValue({ 'spec-live': {} } as never);
    const result = await createRelayHandlers(relay, { specs }).getSpecs!();

    expect(result).toEqual({
      success: true,
      data: { 'spec-live': {} },
      timestamp: expect.any(Number),
    });
  });

  it("the tab's inner failure is that failure, not the injected specs", async () => {
    const relay = freshRelay();
    const inner = { success: false, code: 'SOME_CODE', error: 'the page could not read it' };
    vi.spyOn(relay, 'queueCommand').mockResolvedValue(inner as never);
    const result = await createRelayHandlers(relay, { specs }).getSpecs!();

    expect(result).toEqual({
      success: false,
      error: 'the page could not read it',
      code: 'SOME_CODE',
      data: inner,
      timestamp: expect.any(Number),
    });
  });

  it('a pinned tab that is gone is TAB_NOT_FOUND (404), not the injected specs', async () => {
    const relay = freshRelay();
    vi.spyOn(relay, 'queueCommand').mockRejectedValue(
      new TabRoutingError('TAB_NOT_FOUND', 'tab-gone', [], 'tab tab-gone is not connected')
    );
    const result = await createRelayHandlers(relay, { specs }).getSpecs!({
      targetTabId: 'tab-gone',
    });

    expect(result.success).toBe(false);
    expect(result.code).toBe('TAB_NOT_FOUND');
    expect((result as { httpStatus?: number }).httpStatus).toBe(404);
  });

  it('an owner mismatch is the unaddressable-tab failure, not the injected specs', async () => {
    const relay = freshRelay();
    const mismatch = Object.assign(new Error('owner mismatch'), { name: 'OwnerMismatchError' });
    vi.spyOn(relay, 'queueCommand').mockRejectedValue(mismatch);
    const result = await createRelayHandlers(relay, { specs }).getSpecs!({ callerUserId: 'bob' });

    expect(result.success).toBe(false);
    expect(result.code).toBe('TAB_NOT_FOUND');
  });

  it('a destroyed relay is RELAY_DESTROYED (503), not the injected specs', async () => {
    const relay = freshRelay();
    vi.spyOn(relay, 'queueCommand').mockRejectedValue(new RelayDestroyedError());
    const result = await createRelayHandlers(relay, { specs }).getSpecs!();

    expect(result.success).toBe(false);
    expect(result.code).toBe('RELAY_DESTROYED');
    expect((result as { httpStatus?: number }).httpStatus).toBe(503);
  });
});
