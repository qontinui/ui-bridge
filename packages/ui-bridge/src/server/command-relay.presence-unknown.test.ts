/**
 * The per-tab routing guard answers an UNREADABLE presence registry as
 * `not_delivered`, never as `TAB_NOT_FOUND` (plan
 * 2026-11-30-ui-bridge-pr-547-followups, Phase 3, D1, follow-up edge 2026bca2).
 *
 * A command for a tab with no transport on this instance asks the shared bus
 * whether another instance holds it. When that read fails (`isTabKnown` →
 * null) the answer is UNKNOWN: "tab does not exist" would be a confident
 * absence nobody measured, so the caller gets a failover-safe `NoLiveAnswer`.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { CommandRelay, TabRoutingError } from './command-relay';
import { NoLiveAnswer } from './live-answer';
import type { RelayBus } from './relay-bus';

function busStub(isTabKnown: () => Promise<boolean | null>) {
  return {
    publishCommand: vi.fn(),
    subscribeCommands: vi.fn(() => vi.fn()),
    publishResponse: vi.fn(),
    subscribeResponse: vi.fn(() => vi.fn()),
    registerTab: vi.fn(),
    unregisterTab: vi.fn(),
    isTabKnown: vi.fn(isTabKnown),
    holdsElsewhere: vi.fn(async (): Promise<boolean | null> => false),
    registerCommand: vi.fn(),
    forgetCommand: vi.fn(),
    isCommandKnown: vi.fn(async (): Promise<boolean | null> => false),
    close: vi.fn(async () => {}),
  } satisfies RelayBus;
}

const relays: CommandRelay[] = [];

function relayWith(bus: RelayBus): CommandRelay {
  const r = new CommandRelay({
    globalPrefix: `__uiBridgePresence_${Math.random().toString(36).slice(2, 10)}`,
    bus,
    proactiveSnapshot: false,
  });
  relays.push(r);
  return r;
}

afterEach(() => {
  for (const r of relays.splice(0)) r.destroy();
});

describe('CommandRelay routing guard · an unreadable tab-presence registry', () => {
  it('answers NoLiveAnswer(not_delivered), not TabRoutingError(TAB_NOT_FOUND)', async () => {
    const bus = busStub(async () => null);
    const r = relayWith(bus);
    const error = await r
      .queueCommand('getControlSnapshot', {}, { targetTabId: 'remote-tab' })
      .then(
        () => undefined,
        (e: unknown) => e
      );

    expect(bus.isTabKnown).toHaveBeenCalledWith('remote-tab');
    expect(error).not.toBeInstanceOf(TabRoutingError);
    expect(error).toBeInstanceOf(NoLiveAnswer);
    expect((error as NoLiveAnswer).reason).toBe('not_delivered');
    expect((error as Error).message).toContain('tab-presence registry could not be read');
    // Nothing went over the bus to a holder that may not exist.
    expect(bus.publishCommand).not.toHaveBeenCalled();
  });

  it('control: a readable registry that holds the tab nowhere still answers TAB_NOT_FOUND', async () => {
    const bus = busStub(async () => false);
    const r = relayWith(bus);
    const error = await r
      .queueCommand('getControlSnapshot', {}, { targetTabId: 'remote-tab' })
      .then(
        () => undefined,
        (e: unknown) => e
      );

    expect(error).toBeInstanceOf(TabRoutingError);
    expect((error as TabRoutingError).code).toBe('TAB_NOT_FOUND');
  });
});
