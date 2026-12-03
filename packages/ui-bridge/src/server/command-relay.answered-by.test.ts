/**
 * The relay names the tab whose answer settled a command, and the snapshot
 * route carries it as `_meta.answeredBy` (plan
 * 2026-12-03-ui-bridge-density-release-1-followups-to-zero, Phase 5, D3).
 *
 * A failover re-sends a read to another tab, so "the tab I asked" and "the
 * tab that answered" can differ; a density capture records the second. When
 * the relay cannot name the tab, the envelope carries no `answeredBy` — the
 * reader's UNKNOWN — and never the tab that was asked.
 *
 * Every id here is synthetic.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CommandRelay } from './command-relay';
import { createRelayHandlers } from './relay-handlers';

const T0 = Date.UTC(2026, 0, 1, 0, 0, 0);

/** A well-formed control snapshot naming the tab that produced it. */
function snapshotFrom(tabId: string) {
  return {
    timestamp: T0,
    elements: [{ id: `${tabId}.save`, type: 'button', label: 'Save' }],
    components: [],
    workflows: [],
    activeRuns: [],
  };
}

const relays: CommandRelay[] = [];

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(T0);
});

afterEach(() => {
  for (const relay of relays.splice(0)) relay.destroy();
  vi.useRealTimers();
});

function freshRelay(): CommandRelay {
  const relay = new CommandRelay({
    globalPrefix: `__uiBridgeAnsweredBy_${Math.random().toString(36).slice(2, 10)}`,
    proactiveSnapshot: false,
  });
  relays.push(relay);
  return relay;
}

/**
 * Open tabs in order, each registered to `u1` and heartbeated, the last one
 * most recently: it is the primary and first in the owner ranking. A tab
 * marked `refuse` accepts nothing (the command was provably not run there, so
 * the relay fails over); an `answer` tab answers with its own snapshot.
 */
function openTabs(relay: CommandRelay, tabs: Array<[string, 'answer' | 'refuse']>): string[] {
  const deliveries: string[] = [];
  tabs.forEach(([tabId, behavior], i) => {
    vi.setSystemTime(T0 + i);
    relay.subscribeToCommands((command) => {
      deliveries.push(`${tabId} ${command.action}`);
      if (behavior === 'refuse') return false;
      void relay.resolveCommand(command.commandId, snapshotFrom(tabId), tabId);
      return undefined;
    }, tabId);
    relay.recordRegistration(tabId, { userId: 'u1', sessionId: `session-${tabId}` });
    relay.receiveHeartbeat(tabId);
  });
  vi.setSystemTime(T0 + tabs.length);
  return deliveries;
}

/** Settle every timer a dispatch arms, then await it. */
async function settled<T>(pending: Promise<T>): Promise<T> {
  pending.catch(() => undefined);
  await vi.advanceTimersByTimeAsync(20_000);
  return pending;
}

describe('the relay names the tab that answered', () => {
  it('queueCommand tells onAnsweredBy the tab the primary failover settled on', async () => {
    const relay = freshRelay();
    const deliveries = openTabs(relay, [
      ['tab-b', 'answer'],
      ['tab-a', 'refuse'],
    ]);
    const told: string[] = [];

    await settled(
      relay.queueCommand('getControlSnapshot', {}, { onAnsweredBy: (id) => told.push(id) })
    );

    expect(deliveries).toEqual(['tab-a getControlSnapshot', 'tab-b getControlSnapshot']);
    expect(told).toEqual(['tab-b']);
  });

  it('queueCommand tells onAnsweredBy the tab the owner-scoped failover settled on', async () => {
    const relay = freshRelay();
    const deliveries = openTabs(relay, [
      ['tab-b', 'answer'],
      ['tab-a', 'refuse'],
    ]);
    const told: string[] = [];

    await settled(
      relay.queueCommand(
        'getControlSnapshot',
        {},
        { ownerCheck: { userId: 'u1' }, onAnsweredBy: (id) => told.push(id) }
      )
    );

    expect(deliveries).toEqual(['tab-a getControlSnapshot', 'tab-b getControlSnapshot']);
    expect(told).toEqual(['tab-b']);
  });

  it('queueCommand tells onAnsweredBy the pinned tab that answered', async () => {
    const relay = freshRelay();
    openTabs(relay, [
      ['tab-b', 'answer'],
      ['tab-a', 'answer'],
    ]);
    const told: string[] = [];

    await settled(
      relay.queueCommand(
        'getControlSnapshot',
        {},
        { targetTabId: 'tab-b', onAnsweredBy: (id) => told.push(id) }
      )
    );

    expect(told).toEqual(['tab-b']);
  });
});

describe('GET /control/snapshot carries _meta.answeredBy', () => {
  it('a snapshot answered after a failover names the other tab in _meta.answeredBy', async () => {
    const relay = freshRelay();
    openTabs(relay, [
      ['tab-b', 'answer'],
      ['tab-a', 'refuse'],
    ]);

    const answer = await settled(
      createRelayHandlers(relay).getControlSnapshot({ recency: 'current' })
    );

    expect(answer.success).toBe(true);
    expect((answer.data as { elements: Array<{ id: string }> }).elements[0]!.id).toBe('tab-b.save');
    expect(answer._meta).toMatchObject({ stale: false, answeredBy: 'tab-b' });
  });

  it('a snapshot from the cache names the tab that filled it in _meta.answeredBy', async () => {
    const relay = freshRelay();
    openTabs(relay, [['tab-b', 'answer']]);
    const handlers = createRelayHandlers(relay);
    await settled(handlers.getControlSnapshot({ recency: 'current' }));

    const cached = await settled(handlers.getControlSnapshot({ recency: 'any' }));

    expect(cached._meta).toMatchObject({ answeredBy: 'tab-b' });
  });

  it('a snapshot whose answering tab the relay did not name carries no _meta.answeredBy', async () => {
    const relay = freshRelay();
    openTabs(relay, [['tab-a', 'answer']]);
    // A relay that resolves the read without naming a tab (as an older relay,
    // or a broadcast with no primary, does).
    vi.spyOn(relay, 'queueCommand').mockResolvedValue(snapshotFrom('tab-a'));

    const answer = await settled(
      createRelayHandlers(relay).getControlSnapshot({ recency: 'current' })
    );

    expect(answer.success).toBe(true);
    expect(answer._meta).toEqual({ stale: false, cacheAgeMs: 0 });
  });
});

/**
 * One tab whose behaviour a test may change between commands. A `refuse` tab
 * accepts nothing, so a command to it is provably not run and it is demoted.
 */
function switchableTab(relay: CommandRelay, tabId: string) {
  const tab = { behavior: 'answer' as 'answer' | 'refuse' };
  relay.subscribeToCommands((command) => {
    if (tab.behavior === 'refuse') return false;
    void relay.resolveCommand(command.commandId, snapshotFrom(tabId), tabId);
    return undefined;
  }, tabId);
  relay.recordRegistration(tabId, { userId: 'u1', sessionId: `session-${tabId}` });
  relay.receiveHeartbeat(tabId);
  vi.setSystemTime(T0 + 1);
  return tab;
}

/** A relay with no primary: its one tab was demoted, and has not heartbeated since. */
async function relayWithNoPrimary(): Promise<CommandRelay> {
  const relay = freshRelay();
  const tab = switchableTab(relay, 'tab-a');
  tab.behavior = 'refuse';
  await expect(settled(relay.queueCommand('getControlSnapshot', {}))).rejects.toBeDefined();
  tab.behavior = 'answer';
  return relay;
}

describe('the relay names no tab it cannot name', () => {
  it('a broadcast with no primary tab never calls onAnsweredBy', async () => {
    const relay = await relayWithNoPrimary();
    const told: string[] = [];

    const result = await settled(
      relay.queueCommand('getControlSnapshot', {}, { onAnsweredBy: (id) => told.push(id) })
    );

    expect((result as { elements: Array<{ id: string }> }).elements[0]!.id).toBe('tab-a.save');
    expect(told).toEqual([]);
  });

  it('a snapshot answered by a broadcast with no primary carries no _meta.answeredBy', async () => {
    const relay = await relayWithNoPrimary();

    const answer = await settled(
      createRelayHandlers(relay).getControlSnapshot({ recency: 'current' })
    );

    expect(answer.success).toBe(true);
    expect(answer._meta).toEqual({ stale: false, cacheAgeMs: 0 });
  });

  it('onAnsweredBy stays silent when the command rejects', async () => {
    const relay = freshRelay();
    const tab = switchableTab(relay, 'tab-a');
    tab.behavior = 'refuse';
    const told: string[] = [];

    await expect(
      settled(
        relay.queueCommand(
          'getControlSnapshot',
          {},
          { targetTabId: 'tab-a', onAnsweredBy: (id) => told.push(id) }
        )
      )
    ).rejects.toBeDefined();

    expect(told).toEqual([]);
  });

  it('a throwing onAnsweredBy still resolves the command with its result', async () => {
    const relay = freshRelay();
    switchableTab(relay, 'tab-a');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    const result = await settled(
      relay.queueCommand(
        'getControlSnapshot',
        {},
        {
          onAnsweredBy: () => {
            throw new Error('a caller bookkeeping bug');
          },
        }
      )
    );

    expect(result).toEqual(snapshotFrom('tab-a'));
    expect(warn).toHaveBeenCalled();
  });
});

describe('every cache fill records the tab that filled it', () => {
  it('a snapshot refresh made for another route names its tab in the cached snapshot', async () => {
    const relay = freshRelay();
    openTabs(relay, [
      ['tab-b', 'answer'],
      ['tab-a', 'refuse'],
    ]);
    const handlers = createRelayHandlers(relay);
    // The state summary fills an empty cache through refreshSnapshotIfNeeded.
    const summary = await settled(handlers.getStateSummary());
    expect(summary.success).toBe(true);

    const cached = await settled(handlers.getControlSnapshot({ recency: 'any' }));

    expect(cached._meta).toMatchObject({ answeredBy: 'tab-b' });
    expect(summary._meta).toMatchObject({ answeredBy: 'tab-b' });
  });

  it('a pinned state summary names the pinned tab it read in _meta.answeredBy', async () => {
    const relay = freshRelay();
    openTabs(relay, [
      ['tab-b', 'answer'],
      ['tab-a', 'answer'],
    ]);

    const summary = await settled(
      createRelayHandlers(relay).getStateSummary({ targetTabId: 'tab-b' })
    );

    expect(summary.success).toBe(true);
    expect(summary._meta).toMatchObject({ answeredBy: 'tab-b' });
  });
});
