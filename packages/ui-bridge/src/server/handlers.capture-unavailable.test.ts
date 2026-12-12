/**
 * The direct HTTP transport (`createHandlers`) answers a capture read it cannot
 * measure the way the relay transport does — plan
 * 2026-11-30-ui-bridge-pr-547-followups, Phase 5 (D5), the defect underneath
 * follow-up edge bc7ef381.
 *
 * With no `consoleCapture`, `getConsoleErrors` / `getBrowserEvents` /
 * `getTimeline` / `getHealthReport` / `getErrorReport` used to answer
 * `success: true` with `[]` or `status: 'healthy', score: 100` — "nothing
 * happened" from an instrument that never ran. Each now answers
 * `success: false`, `code: 'UB-OBS-PRODUCER-NOT-RUN'`,
 * `data.failureDetails.errorCode: 'CAPTURE_UNAVAILABLE'`. The three arms that
 * need the FULL event API refuse with a legacy console-only capture too.
 */

import { afterEach, describe, expect, it } from 'vitest';
import {
  createHandlers,
  type BrowserEventCaptureLike,
  type ConsoleCapturelike,
  type RegistryLike,
} from './handlers';
import { BrowserEventCapture } from '../debug/browser-capture';
import { fakeRegistryLike } from './__fixtures__/registry-like';
import { makeActionExecutorLike } from './__fixtures__/server-handlers';

function emptyRegistry(): RegistryLike {
  return fakeRegistryLike();
}

function handlersWith(consoleCapture?: BrowserEventCaptureLike | ConsoleCapturelike) {
  return createHandlers(emptyRegistry(), makeActionExecutorLike(), {
    networkMonitoring: false,
    idleDetection: false,
    ...(consoleCapture ? { consoleCapture } : {}),
  });
}

/** A legacy capture: console errors only, no full event API. */
function legacyConsoleCapture(): ConsoleCapturelike {
  return { getConsoleSince: () => [], getConsoleRecent: () => [], clear: () => undefined };
}

type Envelope = {
  success: boolean;
  code?: string;
  error?: string;
  data?: Record<string, unknown> & { failureDetails?: { errorCode?: string } };
};

function expectUnknown(r: unknown, replaced: string[]): void {
  const res = r as Envelope;
  expect(res.success).toBe(false);
  expect(res.code).toBe('UB-OBS-PRODUCER-NOT-RUN');
  expect(res.data?.failureDetails?.errorCode).toBe('CAPTURE_UNAVAILABLE');
  expect(res.error?.startsWith('CAPTURE_UNAVAILABLE: ')).toBe(true);
  expect(res.error).toContain('UNKNOWN');
  for (const field of replaced) expect(res.data?.[field]).toBeUndefined();
}

type H = ReturnType<typeof createHandlers>;
const ARMS: Array<[string, (h: H) => Promise<unknown>, string[]]> = [
  ['getConsoleErrors (flat)', (h) => h.getConsoleErrors!({}), ['errors', 'count']],
  [
    'getConsoleErrors (grouped)',
    (h) => h.getConsoleErrors!({ group: true }),
    ['groups', 'totalErrors'],
  ],
  ['getBrowserEvents', (h) => h.getBrowserEvents!({}), ['events', 'count']],
  ['getTimeline', (h) => h.getTimeline!({}), ['entries', 'count']],
  ['getHealthReport', (h) => h.getHealthReport!({}), ['status', 'score']],
  ['getErrorReport', (h) => h.getErrorReport!(), ['health', 'recentErrors', 'snapshots']],
];

describe('direct capture reads with no consoleCapture answer UB-OBS-PRODUCER-NOT-RUN', () => {
  it.each(ARMS)('%s', async (_name, read, replaced) => {
    expectUnknown(await read(handlersWith()), replaced);
  });

  it('getHealthReport is never `healthy` / 100', async () => {
    const r = (await handlersWith().getHealthReport!({})) as Envelope;
    expect(r.data?.status).not.toBe('healthy');
    expect(r.error).toBe(
      'CAPTURE_UNAVAILABLE: No full browser event capture is installed, so its health is UNKNOWN (not healthy)'
    );
  });
});

describe('the full-event-API arms refuse with a legacy console-only capture too', () => {
  it.each(ARMS.filter(([name]) => /getTimeline|getHealthReport|getErrorReport/.test(name)))(
    '%s',
    async (_name, read, replaced) => {
      const r = (await read(handlersWith(legacyConsoleCapture()))) as Envelope;
      expectUnknown(r, replaced);
      // A capture IS installed: the message names the missing FULL capture.
      expect(r.error).toContain('No full browser event capture is installed');
    }
  );

  it('getBrowserEvents keeps its legacy console-only fallback', async () => {
    const r = (await handlersWith(legacyConsoleCapture()).getBrowserEvents!({})) as Envelope;
    expect(r.success).toBe(true);
    expect(r.data?.events).toEqual([]);
  });

  it('getConsoleErrors reads a legacy console-only capture', async () => {
    const r = (await handlersWith(legacyConsoleCapture()).getConsoleErrors!({})) as Envelope;
    expect(r.success).toBe(true);
    expect(Array.isArray(r.data?.errors)).toBe(true);
  });
});

describe('direct capture reads with a full capture installed (controls)', () => {
  let cap: BrowserEventCapture | null = null;
  const realError = console.error;

  afterEach(() => {
    cap?.uninstall();
    cap = null;
    console.error = realError;
  });

  it.each(ARMS)('%s answers its read', async (_name, read, replaced) => {
    console.error = () => undefined;
    cap = new BrowserEventCapture();
    cap.install();
    const r = (await read(handlersWith(cap))) as Envelope;
    expect(r.success).toBe(true);
    expect(r.code).toBeUndefined();
    expect(r.data).toHaveProperty(replaced[0]!);
  });

  it('getHealthReport measures a captured error', async () => {
    console.error = () => undefined;
    cap = new BrowserEventCapture();
    cap.install();
    console.error('phase 5 control error');
    const r = (await handlersWith(cap).getHealthReport!({})) as Envelope;
    expect(r.success).toBe(true);
    expect((r.data?.breakdown as { errors: number }).errors).toBeGreaterThan(0);
  });
});

// Review A2: the error-session and snapshot stores are fed only by a capture's
// `subscribe`; with none feeding them, their reads are UNKNOWN too.
const FED_ARMS: Array<[string, (h: H) => Promise<unknown>, string[]]> = [
  ['startErrorSession', (h) => h.startErrorSession!({ label: 'x' }), ['sessionId']],
  ['endErrorSession', (h) => h.endErrorSession!(), ['id', 'uniqueErrorCount']],
  ['getErrorSnapshots', (h) => h.getErrorSnapshots!({}), ['snapshots', 'count']],
  [
    'getErrorReport',
    (h) => h.getErrorReport!(),
    ['health', 'recentErrors', 'activeSession', 'snapshots'],
  ],
];

/**
 * A capture with the FULL event API but no `subscribe`: its reads work, but
 * nothing feeds the error-session manager or the snapshot buffer.
 */
function fullCaptureWithoutFeed(): BrowserEventCaptureLike {
  return {
    getConsoleSince: () => [],
    getConsoleRecent: () => [],
    clear: () => undefined,
    getSince: () => [],
    getRecent: () => [],
    getByType: () => [],
  };
}

describe('error-session and snapshot reads with no capture feeding them (review A2)', () => {
  it.each(FED_ARMS)('%s with no consoleCapture', async (_name, read, replaced) => {
    expectUnknown(await read(handlersWith()), replaced);
  });

  it.each(FED_ARMS)('%s with a legacy console-only capture', async (_name, read, replaced) => {
    expectUnknown(await read(handlersWith(legacyConsoleCapture())), replaced);
  });

  it.each(FED_ARMS)(
    '%s with a full-API capture lacking subscribe (review round 2 A3, follow-up f8ac6dfa)',
    async (_name, read, replaced) => {
      const r = (await read(handlersWith(fullCaptureWithoutFeed()))) as Envelope;
      expectUnknown(r, replaced);
      expect(r.error).toContain('No browser capture feeding error sessions and snapshots');
    }
  );

  it('startErrorSession starts nothing', async () => {
    const h = handlersWith();
    await h.startErrorSession!({ label: 'x' });
    const sessions = (await h.getErrorSessions!()) as Envelope;
    expect(sessions.data).toEqual([]);
  });
});

describe('error-session and snapshot reads with a feeding capture (controls)', () => {
  let cap: BrowserEventCapture | null = null;
  const realError = console.error;

  afterEach(() => {
    cap?.uninstall();
    cap = null;
    console.error = realError;
  });

  it('start → end runs a session, and snapshots read', async () => {
    console.error = () => undefined;
    cap = new BrowserEventCapture();
    cap.install();
    const h = handlersWith(cap);
    const started = (await h.startErrorSession!({ label: 'control' })) as Envelope;
    expect(started.success).toBe(true);
    expect(typeof (started.data as { sessionId?: unknown }).sessionId).toBe('string');
    const ended = (await h.endErrorSession!()) as Envelope;
    expect(ended.success).toBe(true);
    expect(ended.data).not.toBeNull();
    const snaps = (await h.getErrorSnapshots!({})) as Envelope;
    expect(snaps.success).toBe(true);
    expect(Array.isArray(snaps.data?.snapshots)).toBe(true);
  });
});

// Plan 2026-11-30-ui-bridge-state-summary-has-errors-is-unknown-without-a-console-capture,
// Phase 1 (follow-up fc2420ee): the state summary's `hasErrors` is three-state.
// An unmeasured console-errors buffer answers `null` plus the reason, never a
// default `false`.
describe('getStateSummary hasErrors is three-state (follow-up fc2420ee)', () => {
  function consoleCaptureReturning(recent: () => unknown): ConsoleCapturelike {
    return {
      getConsoleSince: () => [],
      getConsoleRecent: recent as ConsoleCapturelike['getConsoleRecent'],
      clear: () => undefined,
    };
  }

  it('no consoleCapture → hasErrors null with the CAPTURE_UNAVAILABLE reason', async () => {
    const r = await handlersWith().getStateSummary();
    expect(r.success).toBe(true);
    expect(r.data!.hasErrors).toBeNull();
    expect(r.data!.hasErrorsUnmeasuredReason).toBe(
      'CAPTURE_UNAVAILABLE: No console capture is installed, so its console errors are UNKNOWN (not zero)'
    );
    // The measured fields still answer.
    expect(r.data!.visibleElementCount).toBe(0);
    expect(r.data!.modalOpen).toBe(false);
  });

  it('getConsoleRecent throws → hasErrors null with a reason naming the throw', async () => {
    const r = await handlersWith(
      consoleCaptureReturning(() => {
        throw new Error('buffer torn down');
      })
    ).getStateSummary();
    expect(r.success).toBe(true);
    expect(r.data!.hasErrors).toBeNull();
    expect(r.data!.hasErrorsUnmeasuredReason).toBe(
      'getConsoleRecent threw (buffer torn down), so its console errors are UNKNOWN (not zero)'
    );
  });

  it('getConsoleRecent returns a non-array → hasErrors null with a reason', async () => {
    const r = await handlersWith(consoleCaptureReturning(() => undefined)).getStateSummary();
    expect(r.success).toBe(true);
    expect(r.data!.hasErrors).toBeNull();
    expect(r.data!.hasErrorsUnmeasuredReason).toBe(
      'getConsoleRecent returned undefined, not an array, so its console errors are UNKNOWN (not zero)'
    );
  });

  it('a capture holding one error → hasErrors true, reason null', async () => {
    const r = await handlersWith(
      consoleCaptureReturning(() => [{ type: 'error', message: 'boom', timestamp: 1 }])
    ).getStateSummary();
    expect(r.data!.hasErrors).toBe(true);
    expect(r.data!.hasErrorsUnmeasuredReason).toBeNull();
  });

  it('a capture holding none → hasErrors false, reason null', async () => {
    const r = await handlersWith(legacyConsoleCapture()).getStateSummary();
    expect(r.data!.hasErrors).toBe(false);
    expect(r.data!.hasErrorsUnmeasuredReason).toBeNull();
  });
});
