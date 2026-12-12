/**
 * The handlers' error feed no longer depends on the capture's single
 * `setOnEvent` slot — plan
 * 2026-11-30-ui-bridge-state-summary-has-errors-is-unknown-without-a-console-capture,
 * Phase 3 (D4).
 *
 * `createHandlers` used to take `consoleCapture.setOnEvent` to feed its error
 * sessions, snapshots and event stream. `UIBridgeProvider` writes that same
 * slot on every mount (`setOnEvent(onBrowserEvent ?? null)`) and clears it on
 * unmount, so a page whose capture was handed to `createHandlers` silently
 * lost the feed while `captureFeedsErrorState` stayed true and the session /
 * snapshot reads answered confident empties. The handlers now feed through
 * `BrowserEventCapture.subscribe`, which no `setOnEvent` write displaces, and
 * a capture exposing only `setOnEvent` is no longer claimed as a feed.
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
import type { AnyCapturedEvent } from '../debug/browser-capture-types';
import { makeActionExecutorLike } from './__fixtures__/server-handlers';

function emptyRegistry(): RegistryLike {
  return fakeRegistryLike();
}

function handlersWith(consoleCapture: BrowserEventCaptureLike | ConsoleCapturelike) {
  return createHandlers(emptyRegistry(), makeActionExecutorLike(), {
    networkMonitoring: false,
    idleDetection: false,
    consoleCapture,
  });
}

type Envelope = {
  success: boolean;
  code?: string;
  error?: string;
  data?: Record<string, unknown> | null;
};

const NO_FEEDING =
  'CAPTURE_UNAVAILABLE: No browser capture feeding error sessions and snapshots is installed';

describe('the handlers feed survives a setOnEvent write (D4)', () => {
  let cap: BrowserEventCapture | null = null;
  const realError = console.error;

  afterEach(() => {
    cap?.uninstall();
    cap = null;
    console.error = realError;
  });

  it('setOnEvent(null) after createHandlers — the provider’s no-prop write — leaves the error session fed', async () => {
    console.error = () => undefined;
    cap = new BrowserEventCapture();
    cap.install();
    const h = handlersWith(cap);
    // What `UIBridgeProvider` does on mount with no `onBrowserEvent` prop.
    cap.setOnEvent(null);

    const started = (await h.startErrorSession!({ label: 'feed' })) as Envelope;
    expect(started.success).toBe(true);
    console.error('phase 3 feed error');
    const ended = (await h.endErrorSession!()) as Envelope;
    expect(ended.success).toBe(true);
    expect(ended.data?.uniqueErrorCount).toBe(1);
    expect(ended.data?.totalEventCount).toBe(1);
  });

  it('a later owner of the slot does not displace the feed either', async () => {
    console.error = () => undefined;
    cap = new BrowserEventCapture();
    cap.install();
    const h = handlersWith(cap);
    const slot: AnyCapturedEvent[] = [];
    cap.setOnEvent((event) => slot.push(event));

    await h.startErrorSession!({ label: 'two owners' });
    console.error('seen by both');
    const ended = (await h.endErrorSession!()) as Envelope;
    expect(ended.data?.uniqueErrorCount).toBe(1);
    expect(slot).toHaveLength(1);
  });

  it('a second createHandlers on the same capture takes the feed; the first refuses instead of answering empty', async () => {
    console.error = () => undefined;
    cap = new BrowserEventCapture();
    cap.install();
    const first = handlersWith(cap);
    await first.startErrorSession!({ label: 'first' });
    const second = handlersWith(cap);
    await second.startErrorSession!({ label: 'second' });

    console.error('after the second createHandlers');

    const firstEnded = (await first.endErrorSession!()) as Envelope;
    const secondEnded = (await second.endErrorSession!()) as Envelope;
    expect(firstEnded.success).toBe(false);
    expect(firstEnded.code).toBe('UB-OBS-PRODUCER-NOT-RUN');
    expect(firstEnded.error).toBe(
      "CAPTURE_UNAVAILABLE: The browser capture these handlers were built on now feeds a later createHandlers instead of these, so the error session's errors are UNKNOWN (not none)"
    );
    const firstSnapshots = (await first.getErrorSnapshots!({})) as Envelope;
    expect(firstSnapshots.success).toBe(false);
    expect(firstSnapshots.code).toBe('UB-OBS-PRODUCER-NOT-RUN');
    expect(secondEnded.success).toBe(true);
    expect(secondEnded.data?.totalEventCount).toBe(1);
  });

  it('a third construction displaces the second; only the latest is fed, and each displaced one refuses its error report', async () => {
    console.error = () => undefined;
    cap = new BrowserEventCapture();
    cap.install();
    const first = handlersWith(cap);
    const second = handlersWith(cap);
    const third = handlersWith(cap);
    await third.startErrorSession!({ label: 'third' });

    // Observed from outside: a fresh subscriber added after all three sees
    // each event once, and only the third instance's session counts it.
    const outside: string[] = [];
    cap.subscribe((e) => outside.push(e.type));
    console.error('one event');
    expect(outside).toEqual(['console']);
    const thirdEnded = (await third.endErrorSession!()) as Envelope;
    expect(thirdEnded.data?.totalEventCount).toBe(1);

    for (const displaced of [first, second]) {
      const sessions = (await displaced.getErrorSessions!()) as Envelope;
      expect(sessions.success).toBe(false);
      expect(sessions.code).toBe('UB-OBS-PRODUCER-NOT-RUN');
      const report = (await displaced.getErrorReport!()) as Envelope;
      expect(report.success).toBe(false);
      expect(report.code).toBe('UB-OBS-PRODUCER-NOT-RUN');
      expect(report.error).toBe(
        "CAPTURE_UNAVAILABLE: The browser capture these handlers were built on now feeds a later createHandlers instead of these, so its error report's session and snapshots are UNKNOWN (not none)"
      );
    }
  });

  it('a displaced instance is UNSUBSCRIBED, not just flagged: its onBrowserEvent stops receiving events', async () => {
    console.error = () => undefined;
    cap = new BrowserEventCapture();
    cap.install();
    const firstSeen: string[] = [];
    createHandlers(emptyRegistry(), makeActionExecutorLike(), {
      networkMonitoring: false,
      idleDetection: false,
      consoleCapture: cap,
      onBrowserEvent: (e) => firstSeen.push(String(e.type)),
    });
    console.error('while first is live');
    expect(firstSeen).toEqual(['browser:error']);

    handlersWith(cap);
    console.error('after displacement');
    expect(firstSeen).toEqual(['browser:error']);
  });

  it('a construction that throws after the capture is wired leaves no subscription and the earlier feed in place', async () => {
    console.error = () => undefined;
    cap = new BrowserEventCapture();
    cap.install();
    const first = handlersWith(cap);
    await first.startErrorSession!({ label: 'first' });

    // The throw site must sit AFTER the feed wiring in createHandlers:
    // `registry.on` runs once the feed listener is defined, so a regression
    // that subscribed during construction would leak to `failedSeen`. If that
    // call ever moves above the feed wiring, pick a later throw site.
    const failedSeen: string[] = [];
    const throwingRegistry = fakeRegistryLike({
      on: () => {
        throw new Error('registry.on failed');
      },
    });
    expect(() =>
      createHandlers(throwingRegistry, makeActionExecutorLike(), {
        networkMonitoring: false,
        idleDetection: false,
        consoleCapture: cap!,
        onBrowserEvent: (e) => failedSeen.push(String(e.type)),
      })
    ).toThrow('registry.on failed');

    console.error('after the failed construction');
    expect(failedSeen).toEqual([]);
    const ended = (await first.endErrorSession!()) as Envelope;
    expect(ended.success).toBe(true);
    expect(ended.data?.totalEventCount).toBe(1);
  });

  it('a later createHandlers whose subscribe throws leaves the earlier feed in place', async () => {
    console.error = () => undefined;
    cap = new BrowserEventCapture();
    cap.install();
    const first = handlersWith(cap);
    await first.startErrorSession!({ label: 'first' });

    const real = cap.subscribe.bind(cap);
    cap.subscribe = () => {
      throw new Error('subscribe failed');
    };
    expect(() => handlersWith(cap!)).toThrow('subscribe failed');
    cap.subscribe = real;

    console.error('after the failed construction');
    const ended = (await first.endErrorSession!()) as Envelope;
    expect(ended.success).toBe(true);
    expect(ended.data?.totalEventCount).toBe(1);
  });
});

/** The full event API plus the `setOnEvent` slot, and no `subscribe`. */
function slotOnlyCapture(): BrowserEventCaptureLike & { setOnEvent(cb: unknown): void } {
  return {
    getConsoleSince: () => [],
    getConsoleRecent: () => [],
    clear: () => undefined,
    getSince: () => [],
    getRecent: () => [],
    getByType: () => [],
    setOnEvent: () => undefined,
  };
}

describe('a capture exposing only setOnEvent is not claimed as a feed (D4)', () => {
  type H = ReturnType<typeof createHandlers>;
  it.each([
    [
      'startErrorSession',
      (h: H) => h.startErrorSession!({ label: 'x' }),
      `${NO_FEEDING}, so its errors are UNKNOWN, and an error session cannot be started`,
    ],
    [
      'endErrorSession',
      (h: H) => h.endErrorSession!(),
      `${NO_FEEDING}, so the error session's errors are UNKNOWN (not none)`,
    ],
  ])('%s answers NO_FEEDING_CAPTURE', async (_name, read, message) => {
    const r = (await read(handlersWith(slotOnlyCapture()))) as Envelope;
    expect(r.success).toBe(false);
    expect(r.code).toBe('UB-OBS-PRODUCER-NOT-RUN');
    expect(r.error).toBe(message);
  });

  it('getErrorSnapshots answers NO_FEEDING_CAPTURE', async () => {
    const r = (await handlersWith(slotOnlyCapture()).getErrorSnapshots!({})) as Envelope;
    expect(r.success).toBe(false);
    expect(r.code).toBe('UB-OBS-PRODUCER-NOT-RUN');
    expect(r.error?.startsWith(`${NO_FEEDING}, so `)).toBe(true);
  });
});

describe('BrowserEventCapture.subscribe', () => {
  let cap: BrowserEventCapture | null = null;
  const realError = console.error;

  afterEach(() => {
    cap?.uninstall();
    cap = null;
    console.error = realError;
  });

  it('every subscriber and the slot see each event; a throwing subscriber starves none', () => {
    console.error = () => undefined;
    cap = new BrowserEventCapture();
    cap.install();
    const first: string[] = [];
    const slot: string[] = [];
    const after: string[] = [];
    cap.subscribe((e) => first.push(e.type));
    cap.subscribe(() => {
      throw new Error('a broken subscriber');
    });
    cap.subscribe((e) => after.push(e.type));
    cap.setOnEvent((e) => slot.push(e.type));

    console.error('fan out');
    expect(first).toEqual(['console']);
    expect(after).toEqual(['console']);
    expect(slot).toEqual(['console']);
    // The event is buffered regardless.
    expect(cap.getConsoleRecent(10)).toHaveLength(1);
  });

  it('setOnEvent(null) leaves subscribers; the unsubscriber removes only its own', () => {
    console.error = () => undefined;
    cap = new BrowserEventCapture();
    cap.install();
    const kept: string[] = [];
    const removed: string[] = [];
    cap.subscribe((e) => kept.push(e.type));
    const unsubscribe = cap.subscribe((e) => removed.push(e.type));
    cap.setOnEvent(null);
    unsubscribe();

    console.error('after');
    expect(kept).toEqual(['console']);
    expect(removed).toEqual([]);
  });

  it('a throwing setOnEvent slot still runs every subscriber, then rethrows to the emitter', () => {
    cap = new BrowserEventCapture();
    const seen: string[] = [];
    cap.subscribe((e) => seen.push(`a:${e.type}`));
    cap.subscribe((e) => seen.push(`b:${e.type}`));
    cap.setOnEvent(() => {
      throw new Error('the slot failed');
    });
    expect(() => cap!.reportReactError(new Error('render failed'), {})).toThrow('the slot failed');
    expect(seen).toEqual(['a:react-error', 'b:react-error']);
  });

  it('a manually reported event reaches subscribers too', () => {
    cap = new BrowserEventCapture();
    const seen: string[] = [];
    cap.subscribe((e) => seen.push(e.type));
    cap.reportReactError(new Error('render failed'), {});
    cap.reportWsStateChange('connected', 'disconnected');
    expect(seen).toEqual(['react-error', 'ws-disconnection']);
  });
});
