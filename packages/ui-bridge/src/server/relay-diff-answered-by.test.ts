/**
 * A relayed `/ai/diff` read names the tab that answered it in
 * `_meta.answeredBy` (plan 2026-12-14-game-bridge-residue-followups,
 * Phase 2).
 *
 * Each tab's page keeps its own `/ai/diff` history, so an unpinned diff may
 * come from whichever tab the relay picked, and a failover re-sends it to
 * another tab. The answer names the tab whose history it is — the field
 * `GET /control/snapshot` already carries — and carries no `answeredBy` when
 * the relay cannot name the tab, which the reader holds as UNKNOWN. The relay's
 * `GET /ai/snapshot` names its tab too, so the caller learns which tab to pin
 * the diff that passes its snapshot's id.
 *
 * Every id here is synthetic.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CommandRelay } from './command-relay';
import { createRelayHandlers } from './relay-handlers';

const T0 = Date.UTC(2026, 0, 1, 0, 0, 0);

type Behavior = 'answer' | 'refuse' | 'reject' | 'inner';

/** What a tab answers for `action`: a payload naming the tab that produced it. */
function answerFrom(tabId: string, action: string): unknown {
  return { action, fromTab: tabId, changes: { appeared: [], disappeared: [], modified: [] } };
}

const REFUSAL = 'No retained snapshot for since="snapshot-9-1"';

/**
 * A tab's own failure, as `relay-client`'s `runCommand` posts it when the
 * page's diff door throws its baseline refusal (`ok: false`).
 */
function failureFrom(tabId: string): unknown {
  return {
    success: false,
    error: `${REFUSAL} in ${tabId}`,
    failureDetails: { errorCode: 'SEMANTIC_DIFF_BASELINE_UNAVAILABLE', message: REFUSAL },
    durationMs: 0,
    timestamp: T0,
  };
}

/** The tab a payload names as its producer, or `undefined`. */
function fromTabOf(data: unknown): string | undefined {
  if (data === null || typeof data !== 'object' || !('fromTab' in data)) return undefined;
  return typeof data.fromTab === 'string' ? data.fromTab : undefined;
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
    globalPrefix: `__uiBridgeDiffAnsweredBy_${Math.random().toString(36).slice(2, 10)}`,
    proactiveSnapshot: false,
  });
  relays.push(relay);
  return relay;
}

/**
 * Open a tab whose behavior can be switched: `answer` answers with its own
 * payload, `refuse` accepts nothing (the command provably did not run there,
 * so the relay fails over), `reject` reports its own failure the way the SSE
 * settle does (`rejectCommand`, which the relay raises as a
 * `TabReportedFailure`), and `inner` resolves with that failure instead.
 */
function switchableTab(relay: CommandRelay, tabId: string): { behavior: Behavior } {
  const tab = { behavior: 'answer' as Behavior };
  relay.subscribeToCommands((command) => {
    if (tab.behavior === 'refuse') return false;
    if (tab.behavior === 'reject') {
      const failure = failureFrom(tabId);
      void relay.rejectCommand(
        command.commandId,
        `${REFUSAL} in ${tabId}`,
        tabId,
        undefined,
        failure
      );
      return undefined;
    }
    const result =
      tab.behavior === 'inner' ? failureFrom(tabId) : answerFrom(tabId, command.action);
    void relay.resolveCommand(command.commandId, result, tabId);
    return undefined;
  }, tabId);
  relay.recordRegistration(tabId, { userId: 'u1', sessionId: `session-${tabId}` });
  relay.receiveHeartbeat(tabId);
  return tab;
}

/** Open tabs in order, the last one most recently: it is the primary. */
function openTabs(relay: CommandRelay, tabIds: string[]): Array<{ behavior: Behavior }> {
  const tabs = tabIds.map((tabId, i) => {
    vi.setSystemTime(T0 + i);
    return switchableTab(relay, tabId);
  });
  vi.setSystemTime(T0 + tabIds.length);
  return tabs;
}

/** Settle every timer a dispatch arms, then await it. */
async function settled<T>(pending: Promise<T>): Promise<T> {
  pending.catch(() => undefined);
  await vi.advanceTimersByTimeAsync(20_000);
  return pending;
}

/** A relay with no primary: its one tab was demoted, and has not heartbeated since. */
async function relayWithNoPrimary(): Promise<CommandRelay> {
  const relay = freshRelay();
  const tab = switchableTab(relay, 'tab-a');
  vi.setSystemTime(T0 + 1);
  tab.behavior = 'refuse';
  await expect(settled(relay.queueCommand('getSemanticDiff', {}))).rejects.toBeDefined();
  tab.behavior = 'answer';
  return relay;
}

describe('a relayed GET /ai/diff names the tab that answered', () => {
  it('names the primary, then the tab a failover settled on once the primary stops answering', async () => {
    const relay = freshRelay();
    const [, tabA] = openTabs(relay, ['tab-b', 'tab-a']);
    const handlers = createRelayHandlers(relay);

    const first = await settled(handlers.getSemanticDiff({}));
    expect(first.success).toBe(true);
    expect(fromTabOf(first.data)).toBe('tab-a');
    expect(first._meta).toEqual({ answeredBy: 'tab-a' });

    tabA!.behavior = 'refuse';
    const second = await settled(handlers.getSemanticDiff({}));
    expect(second.success).toBe(true);
    expect(fromTabOf(second.data)).toBe('tab-b');
    expect(second._meta).toEqual({ answeredBy: 'tab-b' });
  });

  it('a diff pinned with ?tabId= names the pinned tab', async () => {
    const relay = freshRelay();
    openTabs(relay, ['tab-b', 'tab-a']);

    const answer = await settled(
      createRelayHandlers(relay).getSemanticDiff(
        { since: 'snapshot-1-1' },
        { targetTabId: 'tab-b' }
      )
    );

    expect(fromTabOf(answer.data)).toBe('tab-b');
    expect(answer._meta).toEqual({ answeredBy: 'tab-b' });
  });

  it.each([['reject'], ['inner']] as const)(
    "a tab's own refusal of the diff (%s) names that tab",
    async (behavior) => {
      const relay = freshRelay();
      const [tabA] = openTabs(relay, ['tab-a']);
      tabA!.behavior = behavior;

      const answer = await settled(
        createRelayHandlers(relay).getSemanticDiff({ since: 'snapshot-9-1' })
      );

      expect(answer.success).toBe(false);
      expect(answer._meta).toEqual({ answeredBy: 'tab-a' });
      expect(answer.code).toBe('UB-VALIDATION-ERROR');
    }
  );

  it('a diff answered by a broadcast with no primary carries no answeredBy', async () => {
    const relay = await relayWithNoPrimary();

    const answer = await settled(createRelayHandlers(relay).getSemanticDiff({}));

    expect(answer.success).toBe(true);
    expect(answer._meta).toBeUndefined();
  });

  it('a diff no tab answered names no tab', async () => {
    const relay = freshRelay();
    const [tabA] = openTabs(relay, ['tab-a']);
    tabA!.behavior = 'refuse';

    const answer = await settled(
      createRelayHandlers(relay).getSemanticDiff({}, { targetTabId: 'tab-a' })
    );

    expect(answer.success).toBe(false);
    expect(answer._meta?.answeredBy).toBeUndefined();
  });
});

describe("the relay's other diff reads name the tab that answered", () => {
  const reads: Array<[string, (h: ReturnType<typeof createRelayHandlers>) => Promise<unknown>]> = [
    ['categorizeLastDiff', (h) => h.categorizeLastDiff()],
    ['getScopedDiff', (h) => h.getScopedDiff({ scope: 'main' })],
    ['summarizeDiff', (h) => h.summarizeDiff({ budget: 100 })],
    ['analyzeStructuredChanges', (h) => h.analyzeStructuredChanges({})],
  ];

  it.each(reads)('%s names the tab a failover settled on', async (action, read) => {
    const relay = freshRelay();
    const [, tabA] = openTabs(relay, ['tab-b', 'tab-a']);
    tabA!.behavior = 'refuse';

    const answer = (await settled(read(createRelayHandlers(relay)))) as {
      success: boolean;
      data: { action: string; fromTab: string };
      _meta?: { answeredBy?: string };
    };

    expect(answer.success).toBe(true);
    expect(answer.data).toMatchObject({ action, fromTab: 'tab-b' });
    expect(answer._meta).toEqual({ answeredBy: 'tab-b' });
  });
});

describe('a relayed GET /ai/snapshot names its tab, so its id can be pinned', () => {
  it('a live snapshot names the tab that answered', async () => {
    const relay = freshRelay();
    openTabs(relay, ['tab-b', 'tab-a']);

    const answer = await settled(createRelayHandlers(relay).getSemanticSnapshot());

    expect(answer.success).toBe(true);
    expect(answer._meta).toEqual({ answeredBy: 'tab-a' });
  });

  it('a cache-fallback snapshot names the tab that filled the cache', async () => {
    const relay = freshRelay();
    const [tabA] = openTabs(relay, ['tab-a']);
    const handlers = createRelayHandlers(relay);
    await settled(handlers.getSemanticSnapshot());

    tabA!.behavior = 'refuse';
    const answer = await settled(handlers.getSemanticSnapshot());

    expect(answer.success).toBe(true);
    expect(answer._meta).toMatchObject({ fallback: true, answeredBy: 'tab-a' });
  });
});
