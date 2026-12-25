/**
 * A relay read whose instrument is not running answers a typed UNKNOWN —
 * plan 2026-11-08-ui-bridge-relay-client-drops-refused-results-and-heartbeats-silently,
 * Phase 8 (D3 h2).
 *
 * `getConsoleErrors` with no `browserCapture` in the realm used to answer
 * `{ errors: [] }` (or empty groups): "no errors" from an instrument that never
 * ran. The idle family with no idle detector — or with one lacking the method
 * the action needs — answered `{ idle: true }`: "settled" that was never
 * measured, which a waiter then acted on. Each such arm now answers the
 * failure envelope callers already branch on (`success: false` +
 * `failureDetails.errorCode`).
 *
 * The idle detector comes from `CompositeIdleDetector.create` in `../idle`,
 * which `getIdleDetector` imports lazily; it is stubbed here so a test can
 * make it fail (the `catch → null` arm), return a detector lacking a method,
 * or return a present detector (the controls).
 */

import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest';
import { executeCommand, __resetRelayForTest, type BridgeAccess } from './commandHandlers';
import { BrowserEventCapture } from '../debug/browser-capture';
import { attachErrorSnapshots } from '../debug/error-state';
import { setBridgeGlobal } from '../core/__fixtures__/bridge-global';

const idle = vi.hoisted(() => ({
  create: null as null | (() => unknown),
}));

vi.mock('../idle', async (importOriginal) => {
  const real = (await importOriginal()) as Record<string, unknown>;
  return {
    ...real,
    CompositeIdleDetector: {
      create: () => {
        if (!idle.create) throw new Error('idle detector unavailable (test)');
        return idle.create();
      },
    },
  };
});

const emptyBridge: BridgeAccess = {
  elements: [],
  getElement: () => undefined,
  components: [],
  workflows: [],
};

type Failure = {
  success: false;
  error: string;
  failureDetails: { errorCode: string; message: string; timestamp: number };
};

function setRealm(root: Record<string, unknown>): void {
  setBridgeGlobal(root);
}

function expectUnavailable(result: unknown, errorCode: string): void {
  const r = result as Failure;
  expect(r.success).toBe(false);
  expect(r.failureDetails.errorCode).toBe(errorCode);
  expect(typeof r.error).toBe('string');
  expect(r.error.length).toBeGreaterThan(0);
  // The code leads the message: a relayed failure reaches the server as its message alone.
  expect(r.error.startsWith(`${errorCode}: `)).toBe(true);
  expect(r.failureDetails.message).toBe(r.error);
  expect(typeof r.failureDetails.timestamp).toBe('number');
  // The default it replaced must not ride along beside the failure.
  expect(r).not.toHaveProperty('idle');
  expect(r).not.toHaveProperty('errors');
  expect(r).not.toHaveProperty('groups');
}

/** A detector that answers every method with a marker the controls assert on. */
function presentDetector() {
  return {
    getStatus: () => ({ idle: false, signals: { network: false }, marker: 'getStatus' }),
    getSignalStatus: (signal: string) => ({ idle: false, signal, marker: 'getSignalStatus' }),
    waitForIdle: async () => ({ idle: false, marker: 'waitForIdle' }),
    waitForSignal: async (signal: string) => ({ idle: false, signal, marker: 'waitForSignal' }),
    waitFor: async (targets: unknown[]) => ({ idle: false, targets, marker: 'waitFor' }),
    destroy: () => undefined,
  };
}

beforeEach(() => {
  __resetRelayForTest();
  idle.create = null;
  setRealm({});
});

afterEach(() => {
  __resetRelayForTest();
  idle.create = null;
  setRealm({});
});

describe('getConsoleErrors with no capture in the realm answers CAPTURE_UNAVAILABLE', () => {
  it('arm 1 — flat', async () => {
    expectUnavailable(
      await executeCommand('getConsoleErrors', {}, emptyBridge),
      'CAPTURE_UNAVAILABLE'
    );
  });

  it('arm 2 — grouped', async () => {
    expectUnavailable(
      await executeCommand('getConsoleErrors', { group: true }, emptyBridge),
      'CAPTURE_UNAVAILABLE'
    );
  });
});

describe('getConsoleErrors with a capture present (controls)', () => {
  let cap: BrowserEventCapture;
  const realError = console.error;

  beforeEach(() => {
    console.error = () => undefined;
    cap = new BrowserEventCapture();
    cap.install();
    setRealm({ browserCapture: cap });
  });

  afterEach(() => {
    cap.uninstall();
    console.error = realError;
  });

  it('flat — returns the captured error', async () => {
    console.error('control flat error');
    const r = (await executeCommand('getConsoleErrors', {}, emptyBridge)) as {
      errors: Array<{ message?: string }>;
    };
    expect(r.errors.some((e) => String(e.message).includes('control flat error'))).toBe(true);
  });

  it('grouped — returns the captured error as a group', async () => {
    console.error('control grouped error');
    const r = (await executeCommand('getConsoleErrors', { group: true }, emptyBridge)) as {
      groups: Array<{ message: string }>;
      totalErrors: number;
    };
    expect(r.totalErrors).toBeGreaterThan(0);
    expect(r.groups.some((g) => g.message.includes('control grouped error'))).toBe(true);
  });
});

describe('the idle family with no idle detector answers IDLE_DETECTOR_UNAVAILABLE', () => {
  it('arm 3 — getIdleStatus', async () => {
    expectUnavailable(
      await executeCommand('getIdleStatus', {}, emptyBridge),
      'IDLE_DETECTOR_UNAVAILABLE'
    );
  });

  it('arm 4 — getIdleSignalStatus', async () => {
    expectUnavailable(
      await executeCommand('getIdleSignalStatus', { signal: 'network' }, emptyBridge),
      'IDLE_DETECTOR_UNAVAILABLE'
    );
  });

  it('arm 5 — waitForIdle', async () => {
    expectUnavailable(
      await executeCommand('waitForIdle', {}, emptyBridge),
      'IDLE_DETECTOR_UNAVAILABLE'
    );
  });

  it('arm 6 — waitForSignalIdle', async () => {
    expectUnavailable(
      await executeCommand('waitForSignalIdle', { signal: 'network' }, emptyBridge),
      'IDLE_DETECTOR_UNAVAILABLE'
    );
  });

  it('arm 8 — waitForTargets', async () => {
    expectUnavailable(
      await executeCommand('waitForTargets', { targets: [] }, emptyBridge),
      'IDLE_DETECTOR_UNAVAILABLE'
    );
  });
});

describe('a detector lacking the method the action needs answers IDLE_DETECTOR_UNAVAILABLE', () => {
  beforeEach(() => {
    idle.create = () => {
      const d: Record<string, unknown> = presentDetector();
      delete d.waitForSignal;
      delete d.waitFor;
      return d;
    };
  });

  it('arm 7 — waitForSignalIdle without waitForSignal', async () => {
    const r = await executeCommand('waitForSignalIdle', { signal: 'network' }, emptyBridge);
    expectUnavailable(r, 'IDLE_DETECTOR_UNAVAILABLE');
    // A detector IS present: the message names the missing method, not "no detector".
    expect((r as { error: string }).error).toBe(
      'IDLE_DETECTOR_UNAVAILABLE: The idle detector in this page has no waitForSignal method, so whether the signal is idle is UNKNOWN (not idle)'
    );
  });

  it('arm 9 — waitForTargets without waitFor', async () => {
    const r = await executeCommand('waitForTargets', { targets: [] }, emptyBridge);
    expectUnavailable(r, 'IDLE_DETECTOR_UNAVAILABLE');
    expect((r as { error: string }).error).toBe(
      'IDLE_DETECTOR_UNAVAILABLE: The idle detector in this page has no waitFor method, so whether the targets are idle is UNKNOWN (not idle)'
    );
  });
});

describe('the idle family with a detector present passes its answer through (controls)', () => {
  beforeEach(() => {
    idle.create = presentDetector;
  });

  it.each([
    ['getIdleStatus', {}, 'getStatus'],
    ['getIdleSignalStatus', { signal: 'network' }, 'getSignalStatus'],
    ['waitForIdle', {}, 'waitForIdle'],
    ['waitForSignalIdle', { signal: 'network' }, 'waitForSignal'],
    ['waitForTargets', { targets: [] }, 'waitFor'],
  ])('%s', async (action, payload, marker) => {
    const r = (await executeCommand(action, payload, emptyBridge)) as { marker?: string };
    expect(r.marker).toBe(marker);
  });
});

// ---------------------------------------------------------------------------
// The capture-read sweep (plan 2026-11-30-ui-bridge-pr-547-followups, Phase 4,
// follow-up edge bc7ef381): every relay read that needs the browser capture
// answers CAPTURE_UNAVAILABLE without one, never `{events: []}` / `healthy`.
// ---------------------------------------------------------------------------

/** Install a real capture into the realm for the duration of `fn`. */
async function withCapture<T>(fn: (cap: BrowserEventCapture) => Promise<T>): Promise<T> {
  const realError = console.error;
  console.error = () => undefined;
  const cap = new BrowserEventCapture();
  // As both install sites do: the page's error reads answer from this state.
  attachErrorSnapshots(cap, {
    getRegistry: () => ({ getAllElements: () => [] }),
    getRecentActions: () => undefined,
  });
  cap.install();
  setRealm({ browserCapture: cap });
  try {
    return await fn(cap);
  } finally {
    setRealm({});
    cap.uninstall();
    console.error = realError;
  }
}

let labelSeq = 0;
const uniqueLabel = () => `phase4-baseline-${Date.now()}-${labelSeq++}`;

describe('capture reads with no capture in the realm answer CAPTURE_UNAVAILABLE', () => {
  it.each([
    ['getBrowserEvents', {}, 'events'],
    ['getBrowserEvents', { type: 'console' }, 'events'],
    ['getTimeline', {}, 'events'],
    ['getHealthReport', {}, 'status'],
    ['getNetworkChains', {}, 'chains'],
    ['getErrorSnapshots', {}, 'snapshots'],
    ['getErrorReport', {}, 'health'],
    ['captureErrorBaseline', { label: 'no-capture-baseline' }, 'errorCount'],
  ] as const)('%s %j — no `%s` default', async (action, payload, replaced) => {
    const r = await executeCommand(action, payload, emptyBridge);
    expectUnavailable(r, 'CAPTURE_UNAVAILABLE');
    expect(r).not.toHaveProperty(replaced);
    expect((r as { error: string }).error).toContain('UNKNOWN');
  });

  it('getHealthReport names what is UNKNOWN', async () => {
    const r = await executeCommand('getHealthReport', {}, emptyBridge);
    expect((r as { error: string }).error).toBe(
      'CAPTURE_UNAVAILABLE: No browser capture is installed in this page, so its health is UNKNOWN (not healthy)'
    );
  });

  it('getErrorReport refuses as a whole read — no recentErrors, no frameworkOverlays', async () => {
    const r = await executeCommand('getErrorReport', {}, emptyBridge);
    expectUnavailable(r, 'CAPTURE_UNAVAILABLE');
    expect(r).not.toHaveProperty('recentErrors');
    expect(r).not.toHaveProperty('frameworkOverlays');
  });

  it('captureErrorBaseline stores no unmeasured baseline', async () => {
    const label = uniqueLabel();
    expectUnavailable(
      await executeCommand('captureErrorBaseline', { label }, emptyBridge),
      'CAPTURE_UNAVAILABLE'
    );
    // Nothing was stored, so comparing against it finds no baseline.
    const cmp = (await executeCommand('compareErrorBaseline', { label }, emptyBridge)) as {
      success: boolean;
      error: string;
    };
    expect(cmp.success).toBe(false);
    expect(cmp.error).toBe(`Baseline '${label}' not found`);
  });

  it('compareErrorBaseline against a stored baseline — no `newErrors` count', async () => {
    const label = uniqueLabel();
    await withCapture(async () => {
      await executeCommand('captureErrorBaseline', { label }, emptyBridge);
    });
    const r = await executeCommand('compareErrorBaseline', { label }, emptyBridge);
    expectUnavailable(r, 'CAPTURE_UNAVAILABLE');
    expect(r).not.toHaveProperty('newErrors');
    expect(r).not.toHaveProperty('current');
  });

  it('startErrorSession refuses rather than starting a session with an unmeasured baseline', async () => {
    const r = await executeCommand('startErrorSession', { label: 'no-capture' }, emptyBridge);
    expectUnavailable(r, 'CAPTURE_UNAVAILABLE');
    expect(r).not.toHaveProperty('sessionId');
    expect(await withCapture(() => executeCommand('getErrorSessions', {}, emptyBridge))).toEqual(
      []
    );
  });

  it('endErrorSession refuses and leaves the active session open', async () => {
    await withCapture(async (cap) => {
      const started = (await executeCommand(
        'startErrorSession',
        { label: 'end-without-capture' },
        emptyBridge
      )) as { sessionId: string };
      expect(typeof started.sessionId).toBe('string');

      setRealm({});
      const r = await executeCommand('endErrorSession', {}, emptyBridge);
      expectUnavailable(r, 'CAPTURE_UNAVAILABLE');
      expect(r).not.toHaveProperty('totalEventCount');
      setRealm({ browserCapture: cap });
      expect(await executeCommand('getErrorReport', {}, emptyBridge)).toMatchObject({
        activeSession: { id: started.sessionId },
      });

      // Another capture never saw the session's time, so it cannot answer for it
      // either; it does end it, so none leaks into another test.
      expectUnavailable(
        await withCapture(() => executeCommand('endErrorSession', {}, emptyBridge)),
        'CAPTURE_UNAVAILABLE'
      );
      setRealm({ browserCapture: cap });
      expect(await executeCommand('endErrorSession', {}, emptyBridge)).toBeNull();
    });
  });
});

/**
 * A capture that was uninstalled, as its provider's unmount does, still holds
 * what it recorded. That is evidence; that it holds nothing is not, because
 * since then nothing was watching.
 */
describe('capture reads over a capture that has stopped', () => {
  const pageFetch = window.fetch;
  beforeEach(() => {
    window.fetch = async () => new Response(null, { status: 500 });
  });
  afterEach(() => {
    window.fetch = pageFetch;
  });

  const logAnError = async () => console.error('before it stopped');

  /** `read`, over a capture that recorded what `record` does and then stopped. */
  const afterStop = <T>(record: () => Promise<unknown>, read: () => Promise<T>) =>
    withCapture(async (cap) => {
      await record();
      cap.uninstall();
      return read();
    });

  const READS = [
    ['getBrowserEvents', {}, 'events'],
    ['getTimeline', {}, 'events'],
    ['getHealthReport', {}, 'breakdown'],
    ['getConsoleErrors', {}, 'errors'],
    ['getConsoleErrors', { group: true }, 'groups'],
    ['getNetworkChains', {}, 'chains'],
    ['getErrorSnapshots', {}, 'snapshots'],
    ['getErrorReport', {}, 'recentErrors'],
  ] as const;

  it.each(READS)('%s %j — it recorded none: UNKNOWN', async (action, payload, field) => {
    const r = await afterStop(
      async () => {},
      () => executeCommand(action, payload, emptyBridge)
    );
    expectUnavailable(r, 'CAPTURE_UNAVAILABLE');
    expect(r).not.toHaveProperty(field);
    expect((r as Failure).error).toContain('capture has stopped recording, so');
  });

  it.each(READS)(
    '%s %j — what it recorded is served, and marked',
    async (action, payload, field) => {
      const r = await afterStop(
        async () => {
          await logAnError();
          // Enough distinct errors that the health is not `healthy`, which a
          // stopped capture's health and report are never served as.
          console.error('the second error');
          console.error('the third error');
          await window.fetch('/api/orders');
        },
        () => executeCommand(action, payload, emptyBridge)
      );
      expect(r).toMatchObject({
        [field]:
          field === 'breakdown'
            ? expect.objectContaining({ errors: expect.any(Number) })
            : expect.arrayContaining([expect.anything()]),
        recording: false,
      });
    }
  );

  it('a read of one kind does not count what it recorded of another', async () => {
    const r = await afterStop(logAnError, () =>
      executeCommand('getNetworkChains', {}, emptyBridge)
    );
    expectUnavailable(r, 'CAPTURE_UNAVAILABLE');
  });

  it('no error session and no baseline is taken from it, and none is compared with it', async () => {
    const label = uniqueLabel();
    await withCapture(() => executeCommand('captureErrorBaseline', { label }, emptyBridge));
    await afterStop(logAnError, async () => {
      for (const [action, payload] of [
        ['startErrorSession', {}],
        ['captureErrorBaseline', { label: uniqueLabel() }],
        ['compareErrorBaseline', { label }],
      ] as const) {
        expectUnavailable(
          await executeCommand(action, payload, emptyBridge),
          'CAPTURE_UNAVAILABLE'
        );
      }
    });
  });

  it('an error session ends on the errors it recorded, and stays open where it recorded none', async () => {
    await withCapture(async (cap) => {
      await executeCommand('startErrorSession', {}, emptyBridge);
      cap.uninstall();
      expectUnavailable(
        await executeCommand('endErrorSession', {}, emptyBridge),
        'CAPTURE_UNAVAILABLE'
      );
      expectUnavailable(
        await executeCommand('getErrorSessions', {}, emptyBridge),
        'CAPTURE_UNAVAILABLE'
      );

      // Still open: it takes what the restarted capture records, and ends on it.
      cap.install();
      await logAnError();
      cap.uninstall();
      expect(await executeCommand('endErrorSession', {}, emptyBridge)).toMatchObject({
        totalEventCount: 1,
        recording: false,
      });
    });
  });

  it('an error session the capture was restarted during is not complete', async () => {
    await withCapture(async (cap) => {
      await executeCommand('startErrorSession', {}, emptyBridge);
      cap.uninstall();
      cap.install();
      expectUnavailable(
        await executeCommand('getErrorReport', {}, emptyBridge),
        'CAPTURE_UNAVAILABLE'
      );
      expectUnavailable(
        await executeCommand('getErrorSessions', {}, emptyBridge),
        'CAPTURE_UNAVAILABLE'
      );
      expectUnavailable(
        await executeCommand('endErrorSession', {}, emptyBridge),
        'CAPTURE_UNAVAILABLE'
      );

      await executeCommand('startErrorSession', {}, emptyBridge);
      await logAnError();
      cap.uninstall();
      cap.install();
      expect(await executeCommand('endErrorSession', {}, emptyBridge)).toMatchObject({
        totalEventCount: 1,
        recording: false,
      });
    });
  });

  it('getDiagnostics does not offer the debug reads', async () => {
    const offered = async () =>
      ((await executeCommand('getDiagnostics', {}, emptyBridge)) as { capabilities: string[] })
        .capabilities;
    await withCapture(async (cap) => {
      setRealm({ browserCapture: cap, consoleCapture: cap });
      expect(await offered()).toContain('debug');
      cap.uninstall();
      expect(await offered()).not.toContain('debug');
    });
  });

  it("an older SDK's capture, which does not say whether it records, is read as before", async () => {
    await withCapture(async (cap) => {
      const older = Object.create(cap, { isInstalled: { value: undefined } });
      setRealm({ browserCapture: older });
      expect(await executeCommand('getHealthReport', {}, emptyBridge)).toMatchObject({
        status: 'healthy',
      });
    });
  });
});

describe('capture reads with a capture present (controls)', () => {
  it.each([
    ['getBrowserEvents', {}, 'events'],
    ['getTimeline', {}, 'events'],
    ['getHealthReport', {}, 'status'],
    ['getNetworkChains', {}, 'chains'],
    ['getErrorSnapshots', {}, 'snapshots'],
    ['getErrorReport', {}, 'health'],
  ] as const)('%s answers its read', async (action, payload, field) => {
    const r = await withCapture(() => executeCommand(action, payload, emptyBridge));
    expect(r).toHaveProperty(field);
    expect(r).not.toHaveProperty('failureDetails');
  });

  it('getHealthReport reports the captured error', async () => {
    const r = (await withCapture(async () => {
      console.error('phase 4 control error');
      return executeCommand('getHealthReport', {}, emptyBridge);
    })) as { score: number; breakdown: { errors: number } };
    expect(r.score).toBeLessThan(100);
    expect(r.breakdown.errors).toBeGreaterThan(0);
  });

  it('captureErrorBaseline / compareErrorBaseline measure', async () => {
    const label = uniqueLabel();
    const r = (await withCapture(async () => {
      const base = (await executeCommand('captureErrorBaseline', { label }, emptyBridge)) as {
        success: boolean;
      };
      expect(base.success).toBe(true);
      return executeCommand('compareErrorBaseline', { label }, emptyBridge);
    })) as { newErrors: number };
    expect(typeof r.newErrors).toBe('number');
  });

  it('startErrorSession / endErrorSession run a session', async () => {
    const ended = (await withCapture(async () => {
      const started = (await executeCommand('startErrorSession', {}, emptyBridge)) as {
        sessionId: string;
      };
      expect(typeof started.sessionId).toBe('string');
      return executeCommand('endErrorSession', {}, emptyBridge);
    })) as { totalEventCount: number };
    expect(ended.totalEventCount).toBe(0);
  });
});
