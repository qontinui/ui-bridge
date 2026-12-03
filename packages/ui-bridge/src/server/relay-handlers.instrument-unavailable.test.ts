/**
 * A tab that says it cannot measure is answered as a failure over the relay —
 * plan 2026-11-08-ui-bridge-relay-client-drops-refused-results-and-heartbeats-silently,
 * Phase 8 (D3), review fix M1.
 *
 * In the page, `getConsoleErrors` with no console capture answers
 * `{ success:false, error:'CAPTURE_UNAVAILABLE: …', failureDetails:{errorCode} }`
 * and the idle family answers the same with `IDLE_DETECTOR_UNAVAILABLE`. The
 * relay client posts that as a failed result, and the result route calls
 * `rejectCommand(commandId, result.error)` — only the message survives, which
 * is why the code leads it. The relay's `getConsoleErrors` used to treat every
 * rejection as a transport fault and answer its cache or `errors: []`,
 * re-creating the "no errors" default for the relayed population. A positive
 * "cannot measure" from the tab is never answered from the cache; a transport
 * fault keeps upstream's cache policy (a marked cache, else the relay's
 * own failure).
 */

import { describe, it, expect, afterEach } from 'vitest';
import { CommandRelay } from './command-relay';
import { createRelayHandlers } from './relay-handlers';
import { noCapture } from '../core/instrument-unavailable';

const CAPTURE_MSG =
  'CAPTURE_UNAVAILABLE: No console capture is installed in this page, so its console errors are UNKNOWN (not zero)';
const IDLE_MSG =
  'IDLE_DETECTOR_UNAVAILABLE: No idle detector is available in this page, so whether it is idle is UNKNOWN (not idle)';

const relays: CommandRelay[] = [];

function freshRelay(): CommandRelay {
  const prefix = `__uiBridgeTest_${Math.random().toString(36).slice(2, 10)}`;
  const relay = new CommandRelay({ globalPrefix: prefix, sseTimeoutMs: 200 });
  relays.push(relay);
  return relay;
}

// Every relay a test built is torn down, so no subscription or timer outlives it.
afterEach(() => {
  for (const relay of relays.splice(0)) relay.destroy();
});

type TabAnswer = { ok: true; result: unknown } | { ok: false; error: string } | { silent: true };

/**
 * A tab whose Nth answer is `answers[N]`: `ok:true` resolves, `ok:false`
 * rejects with the message exactly as the result route does
 * (`rejectCommand(commandId, result.error)`), `silent` never answers.
 */
function registerScriptedTab(relay: CommandRelay, tabId: string, answers: TabAnswer[]): void {
  let n = 0;
  relay.subscribeToCommands((cmd) => {
    const answer = answers[Math.min(n++, answers.length - 1)];
    setTimeout(() => {
      if ('silent' in answer) return;
      if (answer.ok) relay.resolveCommand(cmd.commandId, answer.result, tabId);
      else relay.rejectCommand(cmd.commandId, answer.error, tabId);
    }, 0);
  }, tabId);
}

function inPageFailure(errorCode: string, message: string) {
  return {
    success: false,
    error: message,
    failureDetails: { errorCode, message, timestamp: Date.now() },
    timestamp: Date.now(),
  };
}

/** The canonical code (`APIResponse.code` is always a `UiBridgeErrorCode`). */
const CANONICAL = 'UB-OBS-PRODUCER-NOT-RUN';

/** The raw instrument code, kept where `failureDetails.errorCode` always lives. */
function rawCode(r: unknown): unknown {
  return (r as { data?: { failureDetails?: { errorCode?: unknown } } }).data?.failureDetails
    ?.errorCode;
}

const CACHED = { errors: [{ message: 'an old error', timestamp: 1 }], count: 1 };

function expectCaptureUnavailable(r: unknown): void {
  const res = r as { success: boolean; code?: string; error?: string; data?: unknown };
  expect(res.success).toBe(false);
  expect(res.code).toBe(CANONICAL);
  expect(rawCode(res)).toBe('CAPTURE_UNAVAILABLE');
  expect(res.error).toContain('CAPTURE_UNAVAILABLE');
  expect((res.data as { errors?: unknown } | undefined)?.errors).toBeUndefined();
}

describe('relayed getConsoleErrors · the tab answers CAPTURE_UNAVAILABLE', () => {
  it('flat, no prior cache → a CAPTURE_UNAVAILABLE failure, not errors: []', async () => {
    const relay = freshRelay();
    registerScriptedTab(relay, 'tab-a', [{ ok: false, error: CAPTURE_MSG }]);
    expectCaptureUnavailable(await createRelayHandlers(relay).getConsoleErrors!({}));
  });

  it('flat, with a prior cache → a CAPTURE_UNAVAILABLE failure, never the cache', async () => {
    const relay = freshRelay();
    registerScriptedTab(relay, 'tab-a', [
      { ok: true, result: CACHED },
      { ok: false, error: CAPTURE_MSG },
    ]);
    const handlers = createRelayHandlers(relay);
    const first = (await handlers.getConsoleErrors!({})) as { success: boolean };
    expect(first.success).toBe(true);
    expectCaptureUnavailable(await handlers.getConsoleErrors!({}));
  });

  it('grouped, no prior cache → a CAPTURE_UNAVAILABLE failure, not empty groups', async () => {
    const relay = freshRelay();
    registerScriptedTab(relay, 'tab-a', [{ ok: false, error: CAPTURE_MSG }]);
    expectCaptureUnavailable(await createRelayHandlers(relay).getConsoleErrors!({ group: true }));
  });

  it('grouped, with a prior (flat) cache → a CAPTURE_UNAVAILABLE failure', async () => {
    const relay = freshRelay();
    registerScriptedTab(relay, 'tab-a', [
      { ok: true, result: CACHED },
      { ok: false, error: CAPTURE_MSG },
    ]);
    const handlers = createRelayHandlers(relay);
    await handlers.getConsoleErrors!({});
    expectCaptureUnavailable(await handlers.getConsoleErrors!({ group: true }));
  });

  it('a tab that RESOLVES with the in-page failure is an outer failure too', async () => {
    const relay = freshRelay();
    registerScriptedTab(relay, 'tab-a', [
      { ok: true, result: inPageFailure('CAPTURE_UNAVAILABLE', CAPTURE_MSG) },
    ]);
    const r = (await createRelayHandlers(relay).getConsoleErrors!({})) as {
      success: boolean;
      code?: string;
    };
    expect(r.success).toBe(false);
    expect(r.code).toBe(CANONICAL);
    expect(rawCode(r)).toBe('CAPTURE_UNAVAILABLE');
  });
});

describe('relayed getConsoleErrors · a transport fault keeps its fallback (controls)', () => {
  it('a timeout with a prior cache answers the cache', async () => {
    const relay = freshRelay();
    registerScriptedTab(relay, 'tab-a', [{ ok: true, result: CACHED }, { silent: true }]);
    const handlers = createRelayHandlers(relay);
    await handlers.getConsoleErrors!({});
    const r = (await handlers.getConsoleErrors!({})) as {
      success: boolean;
      data: typeof CACHED;
    };
    expect(r.success).toBe(true);
    expect(r.data.errors[0].message).toBe('an old error');
  });

  it('a timeout with no cache answers the no-live-answer failure (flat and grouped), not CAPTURE_UNAVAILABLE', async () => {
    // Upstream's policy for a transport fault (the relay-read rule, D5 of plan
    // 2026-11-08-ui-bridge-relay-and-exec-mode-follow-ups-from-pr-329): with
    // nothing cached the answer is the relay's own failure, never `errors: []`.
    const relay = freshRelay();
    registerScriptedTab(relay, 'tab-a', [{ silent: true }]);
    const handlers = createRelayHandlers(relay);
    const flat = (await handlers.getConsoleErrors!({})) as { success: boolean; code?: string };
    expect(flat.success).toBe(false);
    expect(flat.code).not.toBe(CANONICAL);
    const grouped = (await handlers.getConsoleErrors!({ group: true })) as {
      success: boolean;
      code?: string;
    };
    expect(grouped.success).toBe(false);
    expect(grouped.code).not.toBe(CANONICAL);
  });

  it("a rejection whose message does not lead with the code is the tab's failure, not CAPTURE_UNAVAILABLE", async () => {
    // A tab-reported failure is a live answer (upstream's relay-read rule), so
    // the cache does not stand in; the prefix match must not fire mid-message.
    const relay = freshRelay();
    registerScriptedTab(relay, 'tab-a', [
      { ok: true, result: CACHED },
      { ok: false, error: `page threw while reading CAPTURE_UNAVAILABLE: no` },
    ]);
    const handlers = createRelayHandlers(relay);
    await handlers.getConsoleErrors!({});
    const r = (await handlers.getConsoleErrors!({})) as { success: boolean; code?: string };
    expect(r.success).toBe(false);
    expect(r.code).not.toBe(CANONICAL);
  });
});

describe('relayed idle reads · the tab answers IDLE_DETECTOR_UNAVAILABLE', () => {
  it.each([
    ['getIdleStatus', (h: ReturnType<typeof createRelayHandlers>) => h.getIdleStatus!()],
    [
      'getIdleSignalStatus',
      (h: ReturnType<typeof createRelayHandlers>) => h.getIdleSignalStatus!('network'),
    ],
    ['waitForIdle', (h: ReturnType<typeof createRelayHandlers>) => h.waitForIdle!({})],
    [
      'waitForSignalIdle',
      (h: ReturnType<typeof createRelayHandlers>) => h.waitForSignalIdle!('network', {}),
    ],
    [
      'waitForTargets',
      (h: ReturnType<typeof createRelayHandlers>) => h.waitForTargets!({ targets: [] } as never),
    ],
  ])(
    '%s (rejected) → failure carrying IDLE_DETECTOR_UNAVAILABLE and the message',
    async (_n, call) => {
      const relay = freshRelay();
      registerScriptedTab(relay, 'tab-a', [{ ok: false, error: IDLE_MSG }]);
      const r = (await call(createRelayHandlers(relay))) as {
        success: boolean;
        code?: string;
        error?: string;
      };
      expect(r.success).toBe(false);
      expect(r.code).toBe(CANONICAL);
      expect(rawCode(r)).toBe('IDLE_DETECTOR_UNAVAILABLE');
      expect(r.error).toContain(IDLE_MSG);
    }
  );

  it('getIdleStatus (resolved with the in-page failure) → IDLE_DETECTOR_UNAVAILABLE', async () => {
    const relay = freshRelay();
    registerScriptedTab(relay, 'tab-a', [
      { ok: true, result: inPageFailure('IDLE_DETECTOR_UNAVAILABLE', IDLE_MSG) },
    ]);
    const r = (await createRelayHandlers(relay).getIdleStatus!()) as {
      success: boolean;
      code?: string;
    };
    expect(r.success).toBe(false);
    expect(r.code).toBe(CANONICAL);
    expect(rawCode(r)).toBe('IDLE_DETECTOR_UNAVAILABLE');
  });
});

describe('the instrument prefix fills in a code only when the result carries none (review round 2)', () => {
  it.each([
    [
      "a handler's own hoisted code is kept verbatim",
      { success: false, error: CAPTURE_MSG, code: 'TERMINAL_EXITED' },
      'TERMINAL_EXITED',
    ],
    [
      'an SDK errorCode is mapped as usual',
      {
        success: false,
        error: CAPTURE_MSG,
        failureDetails: { errorCode: 'ELEMENT_NOT_FOUND', message: CAPTURE_MSG },
      },
      'UB-ELEM-NOT-FOUND',
    ],
    [
      'a NON-instrument failureInfo.errorCode keeps its own mapped code (Phase 2, edge 805f0b05)',
      {
        success: false,
        error: CAPTURE_MSG,
        failureInfo: { errorCode: 'ELEMENT_NOT_FOUND' },
      },
      'UB-ELEM-NOT-FOUND',
    ],
    [
      'a NON-instrument top-level errorCode keeps its own mapped code',
      { success: false, error: CAPTURE_MSG, errorCode: 'ELEMENT_NOT_FOUND' },
      'UB-ELEM-NOT-FOUND',
    ],
    [
      'no code at all → the prefix answers the canonical code',
      { success: false, error: CAPTURE_MSG },
      CANONICAL,
    ],
  ])('%s', async (_l, result, code) => {
    const relay = freshRelay();
    registerScriptedTab(relay, 'tab-a', [{ ok: true, result }]);
    const r = (await createRelayHandlers(relay).getConsoleErrors!({})) as {
      success: boolean;
      code?: string;
    };
    expect(r.success).toBe(false);
    expect(r.code).toBe(code);
  });
});

describe('relayed getHealthReport · the tab answers CAPTURE_UNAVAILABLE (plan 2026-11-30-ui-bridge-pr-547-followups, Phase 4)', () => {
  it.each([
    ['resolved with the in-page failure', true],
    ['rejected with its message alone', false],
  ])('%s → UB-OBS-PRODUCER-NOT-RUN, never healthy', async (_l, resolved) => {
    const failure = noCapture('its health is UNKNOWN (not healthy)');
    const relay = freshRelay();
    registerScriptedTab(relay, 'tab-a', [
      resolved ? { ok: true, result: failure } : { ok: false, error: failure.error },
    ]);
    const r = (await createRelayHandlers(relay).getHealthReport!({})) as {
      success: boolean;
      code?: string;
      data?: { healthy?: unknown };
    };
    expect(r.success).toBe(false);
    expect(r.code).toBe(CANONICAL);
    expect(rawCode(r)).toBe('CAPTURE_UNAVAILABLE');
    expect(r.data?.healthy).toBeUndefined();
  });
});

/**
 * Plan 2026-11-30-ui-bridge-state-summary-has-errors-is-unknown-without-a-console-capture,
 * Phase 2: the relayed state summary's `hasErrors` is three-state. Every arm
 * that did not measure the console-errors buffer answers `null` with
 * `hasErrorsUnmeasuredReason`, never a default `false`. `hasErrors` /
 * `hasErrorsUnmeasuredReason` are the one carrier of the console fact: the
 * summary's `_meta` carries only the snapshot's provenance (`stale`,
 * `cacheAgeMs`), never a console `reason` or `fallback`.
 */
const SNAPSHOT = {
  timestamp: 1,
  elements: [{ id: 'el', type: 'button', state: { visible: true, rect: { width: 1, height: 1 } } }],
  components: [],
  workflows: [],
};

/**
 * A tab answering each action by name (`getIdleStatus` falls to `default`),
 * recording every action it was sent in `seen` when one is given.
 */
function registerActionTab(
  relay: CommandRelay,
  tabId: string,
  answers: Record<string, TabAnswer>,
  seen?: string[]
): void {
  relay.subscribeToCommands((cmd) => {
    seen?.push(cmd.action);
    const answer = answers[cmd.action] ?? answers.default ?? { silent: true };
    setTimeout(() => {
      if ('silent' in answer) return;
      if (answer.ok) relay.resolveCommand(cmd.commandId, answer.result, tabId);
      else relay.rejectCommand(cmd.commandId, answer.error, tabId);
    }, 0);
  }, tabId);
  // A pinned read routes only to a tab the relay knows is live.
  relay.receiveHeartbeat(tabId, {
    url: `http://app.test/${tabId}`,
    title: tabId,
    visibility: 'visible',
  });
}

describe('relayed getStateSummary · hasErrors is three-state', () => {
  type Summary = {
    success: boolean;
    _meta?: unknown;
    data: { hasErrors: unknown; hasErrorsUnmeasuredReason: unknown; visibleElementCount: number };
  };

  const pinned = { targetTabId: 'tab-a' };

  it('unpinned, nothing cached for the caller → null with the no-cache reason', async () => {
    const relay = freshRelay();
    registerActionTab(relay, 'tab-a', {
      getControlSnapshot: { ok: true, result: { ...SNAPSHOT, timestamp: Date.now() } },
      default: { ok: false, error: IDLE_MSG },
    });
    const handlers = createRelayHandlers(relay);
    // Fill the snapshot cache only — no console-errors read has been made.
    await handlers.getControlSnapshot({});
    const r = (await handlers.getStateSummary()) as unknown as Summary;
    expect(r.success).toBe(true);
    expect(r.data.hasErrors).toBeNull();
    expect(r.data.hasErrorsUnmeasuredReason).toBe(
      'no console-errors read is cached for this caller, so its console errors are UNKNOWN (not zero)'
    );
    // `_meta` is the snapshot's provenance only: the cache was just filled by
    // a live read, so it is fresh, with no fallback marker and no second
    // carrier of the console fact.
    const meta = r._meta as Record<string, unknown>;
    expect(meta.stale).toBe(false);
    expect(meta.fallback).toBeUndefined();
    expect(meta.reason).toBeUndefined();
  });

  it('unpinned, cached read with neither count nor errors[] → null', async () => {
    const relay = freshRelay();
    registerActionTab(relay, 'tab-a', {
      getControlSnapshot: { ok: true, result: SNAPSHOT },
      getConsoleErrors: { ok: true, result: { nothing: 'here' } },
      default: { ok: false, error: IDLE_MSG },
    });
    const handlers = createRelayHandlers(relay);
    await handlers.getControlSnapshot({});
    await handlers.getConsoleErrors!({});
    const r = (await handlers.getStateSummary()) as unknown as Summary;
    expect(r.success).toBe(true);
    expect(r.data.hasErrors).toBeNull();
    expect(r.data.hasErrorsUnmeasuredReason).toBe(
      'the console-errors read carries neither a numeric count nor an errors array, so its console errors are UNKNOWN (not zero)'
    );
  });

  it('pinned, the tab REJECTS CAPTURE_UNAVAILABLE (production shape) → null with that reason, live snapshot _meta', async () => {
    const relay = freshRelay();
    registerActionTab(relay, 'tab-a', {
      getControlSnapshot: { ok: true, result: SNAPSHOT },
      getConsoleErrors: { ok: false, error: CAPTURE_MSG },
      default: { ok: false, error: IDLE_MSG },
    });
    const r = (await createRelayHandlers(relay).getStateSummary(pinned)) as unknown as Summary;
    expect(r.success).toBe(true);
    expect(r.data.hasErrors).toBeNull();
    expect(r.data.hasErrorsUnmeasuredReason).toBe(CAPTURE_MSG);
    expect(r._meta).toEqual({ stale: false, cacheAgeMs: 0, answeredBy: 'tab-a' });
    // The measured fields still answer from the pinned tab.
    expect(r.data.visibleElementCount).toBe(1);
  });

  it('pinned, the tab RESOLVES the in-page CAPTURE_UNAVAILABLE failure → null with that reason, live snapshot _meta', async () => {
    const relay = freshRelay();
    registerActionTab(relay, 'tab-a', {
      getControlSnapshot: { ok: true, result: SNAPSHOT },
      getConsoleErrors: { ok: true, result: inPageFailure('CAPTURE_UNAVAILABLE', CAPTURE_MSG) },
      default: { ok: false, error: IDLE_MSG },
    });
    const r = (await createRelayHandlers(relay).getStateSummary(pinned)) as unknown as Summary;
    expect(r.success).toBe(true);
    expect(r.data.hasErrors).toBeNull();
    expect(r.data.hasErrorsUnmeasuredReason).toBe(CAPTURE_MSG);
    expect(r._meta).toEqual({ stale: false, cacheAgeMs: 0, answeredBy: 'tab-a' });
  });

  it('pinned, the tab never answers getConsoleErrors → null with a "did not answer" reason, live snapshot _meta', async () => {
    const relay = freshRelay();
    registerActionTab(relay, 'tab-a', {
      getControlSnapshot: { ok: true, result: SNAPSHOT },
      getConsoleErrors: { silent: true },
      default: { ok: false, error: IDLE_MSG },
    });
    const r = (await createRelayHandlers(relay).getStateSummary(pinned)) as unknown as Summary;
    expect(r.success).toBe(true);
    expect(r.data.hasErrors).toBeNull();
    expect(r.data.hasErrorsUnmeasuredReason).toMatch(
      /^the pinned tab did not answer getConsoleErrors \(.+\), so its console errors are UNKNOWN \(not zero\)$/
    );
    expect(r._meta).toEqual({ stale: false, cacheAgeMs: 0, answeredBy: 'tab-a' });
  });

  it('pinned, the tab answers getConsoleErrors with a non-object → null with the no-errors-object reason', async () => {
    const relay = freshRelay();
    registerActionTab(relay, 'tab-a', {
      getControlSnapshot: { ok: true, result: SNAPSHOT },
      getConsoleErrors: { ok: true, result: null },
      default: { ok: false, error: IDLE_MSG },
    });
    const r = (await createRelayHandlers(relay).getStateSummary(pinned)) as unknown as Summary;
    expect(r.success).toBe(true);
    expect(r.data.hasErrors).toBeNull();
    expect(r.data.hasErrorsUnmeasuredReason).toBe(
      'the pinned tab answered getConsoleErrors with no errors object, so its console errors are UNKNOWN (not zero)'
    );
  });

  it('pinned, the tab RESOLVES a failure with an empty message → null with a non-empty reason, never an empty one', async () => {
    const relay = freshRelay();
    registerActionTab(relay, 'tab-a', {
      getControlSnapshot: { ok: true, result: SNAPSHOT },
      getConsoleErrors: { ok: true, result: { success: false, error: '' } },
      default: { ok: false, error: IDLE_MSG },
    });
    const r = (await createRelayHandlers(relay).getStateSummary(pinned)) as unknown as Summary;
    expect(r.data.hasErrors).toBeNull();
    expect(r.data.hasErrorsUnmeasuredReason).toBe(
      "the pinned tab's getConsoleErrors failed (The browser reported the command failed but supplied no error message.), so its console errors are UNKNOWN (not zero)"
    );
  });

  it('pinned, the tab answers its errors → measured, reason null (control)', async () => {
    const relay = freshRelay();
    registerActionTab(relay, 'tab-a', {
      getControlSnapshot: { ok: true, result: SNAPSHOT },
      getConsoleErrors: { ok: true, result: { errors: [], count: 0 } },
      default: { ok: false, error: IDLE_MSG },
    });
    const r = (await createRelayHandlers(relay).getStateSummary(pinned)) as unknown as Summary;
    expect(r.data.hasErrors).toBe(false);
    expect(r.data.hasErrorsUnmeasuredReason).toBeNull();
  });
});

/**
 * Plan 2026-11-30-ui-bridge-relay-state-summary-refuses-a-never-filled-cache,
 * Phase 1: an unpinned summary over a caller cache no tab ever filled reads
 * the tab once (`getControlSnapshot`) and answers its measured counts, or
 * refuses with the relay's own error when no tab answers. It never answers
 * the empty seed as `visibleElementCount: 0`.
 */
describe('relayed getStateSummary · a never-filled caller cache', () => {
  type Refusal = { success: boolean; code?: string; error?: string; data?: unknown };
  const NO_BROWSER =
    'SDK_DISCONNECTED: No browser connected — no WebSocket clients and no SSE listeners.';

  it('no tab connected (unscoped) → the relay refusal, not a zero summary', async () => {
    const relay = freshRelay();
    const r = (await createRelayHandlers(relay).getStateSummary()) as unknown as Refusal;
    expect(r.success).toBe(false);
    // The relay's `COMMAND_FAILED`, as the wire's canonical code.
    expect(r.code).toBe('UB-ACTION-FAILED');
    expect(r.error?.startsWith(NO_BROWSER)).toBe(true);
    expect(r.data).toBeUndefined();
  });

  it('no tab connected (scoped caller) → the relay refusal, not a zero summary', async () => {
    const relay = freshRelay();
    const r = (await createRelayHandlers(relay).getStateSummary({
      callerUserId: 'user-x',
    })) as unknown as Refusal;
    expect(r.success).toBe(false);
    // The relay's `COMMAND_FAILED`, as the wire's canonical code.
    expect(r.code).toBe('UB-ACTION-FAILED');
    expect(r.error?.startsWith(NO_BROWSER)).toBe(true);
    expect(r.data).toBeUndefined();
  });

  it('a tab is connected and nothing was read yet → one getControlSnapshot, measured counts', async () => {
    const relay = freshRelay();
    const seen: string[] = [];
    registerActionTab(
      relay,
      'tab-a',
      {
        getControlSnapshot: { ok: true, result: { ...SNAPSHOT, timestamp: Date.now() } },
        default: { ok: false, error: IDLE_MSG },
      },
      seen
    );
    const r = (await createRelayHandlers(relay).getStateSummary()) as unknown as {
      success: boolean;
      _meta?: { stale?: unknown; fallback?: unknown };
      data: { visibleElementCount: number; registeredComponents: number };
    };
    expect(r.success).toBe(true);
    expect(r.data.visibleElementCount).toBe(1);
    expect(r.data.registeredComponents).toBe(0);
    expect(r._meta?.stale).toBe(false);
    expect(r._meta?.fallback).toBeUndefined();
    expect(seen).toEqual(['getControlSnapshot', 'getIdleStatus']);
  });

  it('the tab answers a malformed snapshot → the malformed-snapshot refusal', async () => {
    const relay = freshRelay();
    registerActionTab(relay, 'tab-a', {
      getControlSnapshot: { ok: true, result: { nothing: 'here' } },
      default: { ok: false, error: IDLE_MSG },
    });
    const r = (await createRelayHandlers(relay).getStateSummary()) as unknown as Refusal;
    expect(r.success).toBe(false);
    expect(r.error).toBe(
      'The tab answered a malformed control snapshot (elements, components or workflows is not an array, or timestamp is not a number)'
    );
    expect(r.data).toBeUndefined();
  });

  it('a filled cache whose later forced read failed → the stale cache, marked, with no refusal and no snapshot read', async () => {
    const relay = freshRelay();
    const seen: string[] = [];
    // The tab answers its first getControlSnapshot, then rejects every command.
    let snapshots = 0;
    relay.subscribeToCommands((cmd) => {
      seen.push(cmd.action);
      const first = cmd.action === 'getControlSnapshot' && snapshots++ === 0;
      setTimeout(() => {
        if (first)
          relay.resolveCommand(cmd.commandId, { ...SNAPSHOT, timestamp: Date.now() }, 'tab-a');
        else relay.rejectCommand(cmd.commandId, 'SNAPSHOT_BROKEN: the page went away', 'tab-a');
      }, 0);
    }, 'tab-a');
    const handlers = createRelayHandlers(relay);
    await handlers.getControlSnapshot({});
    // A forced read the tab fails: the cache keeps the last good snapshot,
    // now marked stale.
    await handlers.getControlSnapshot!({ recency: 'current' } as never);
    seen.length = 0;
    const r = (await handlers.getStateSummary()) as unknown as {
      success: boolean;
      _meta?: { stale?: unknown };
      data: { visibleElementCount: number };
    };
    expect(r.success).toBe(true);
    expect(r._meta?.stale).toBe(true);
    expect(r.data.visibleElementCount).toBe(1);
    expect(seen).toEqual(['getIdleStatus']);
  });

  it('the tab REJECTS getControlSnapshot → that failure, and no getIdleStatus is sent', async () => {
    const relay = freshRelay();
    const seen: string[] = [];
    registerActionTab(
      relay,
      'tab-a',
      {
        getControlSnapshot: { ok: false, error: 'SNAPSHOT_BROKEN: the page could not snapshot' },
        default: { ok: false, error: IDLE_MSG },
      },
      seen
    );
    const r = (await createRelayHandlers(relay).getStateSummary()) as unknown as Refusal;
    expect(r.success).toBe(false);
    expect(r.error).toContain('SNAPSHOT_BROKEN: the page could not snapshot');
    expect(r.data).toBeUndefined();
    expect(seen).toEqual(['getControlSnapshot']);
  });
});
