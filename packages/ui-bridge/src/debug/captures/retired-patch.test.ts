/**
 * An uninstalled capture DETACHES — it never closes what the page owns and
 * never unwraps a wrapper installed on top of it (review round 3 of plan
 * 2026-11-08-ui-bridge-relay-client-drops-refused-results-and-heartbeats-silently,
 * Phase 8: the provider retires the injected capture while the page runs).
 *
 * - HMR: a dev-server socket created through the patched constructor stays
 *   open; the capture only stops listening.
 * - HMR constructors, `history.pushState` / `replaceState`, `fetch`: the
 *   original is restored only while the slot still holds the capture's own
 *   patch; otherwise the patch stays as an inert pass-through.
 * - Network: whether an outer capture records a failure's observed report is
 *   decided per call, so an inner capture uninstalled under a live outer one
 *   does not leave the report recorded by no one.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AnyCapturedEvent } from '../browser-capture-types';
import { installHmrCapture } from './hmr';
import { installNavigationCapture } from './navigation';
import { installNetworkCapture } from './network';
import {
  __resetObservedReportsForTest,
  consumeObservedReport,
  recordObservedReport,
  statusReportKey,
} from '../observed-reports';

/** A dev-server socket / event source the page owns. */
class FakeSocket {
  static instances: FakeSocket[] = [];
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  readyState = 1;
  closeCalls = 0;
  readonly listeners = new Map<string, Set<(e: MessageEvent) => void>>();
  readonly args: unknown[];
  constructor(
    readonly url: string | URL,
    ...rest: unknown[]
  ) {
    this.args = [url, ...rest];
    FakeSocket.instances.push(this);
  }
  addEventListener(type: string, fn: (e: MessageEvent) => void) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type)!.add(fn);
  }
  removeEventListener(type: string, fn: (e: MessageEvent) => void) {
    this.listeners.get(type)?.delete(fn);
  }
  close() {
    this.closeCalls++;
    this.readyState = 3;
  }
  message(data: string) {
    for (const fn of this.listeners.get('message') ?? []) fn(new MessageEvent('message', { data }));
  }
}

/**
 * A socket created through the patched constructor slot is the stub the slot
 * wraps; narrow it back at runtime rather than asserting the type.
 */
function asFake(socket: unknown): FakeSocket {
  if (!(socket instanceof FakeSocket)) throw new Error('expected a FakeSocket');
  return socket;
}

const HMR_ERROR = JSON.stringify({ action: 'built', errors: [{ message: 'boom' }], warnings: [] });

let events: AnyCapturedEvent[];
const emit = (e: AnyCapturedEvent) => void events.push(e);

beforeEach(() => {
  events = [];
  FakeSocket.instances = [];
  __resetObservedReportsForTest();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe.each([
  ['WebSocket', 'ws://localhost:3000/_next/webpack-hmr'],
  ['EventSource', 'http://localhost:3000/_next/webpack-hmr'],
] as const)('HMR capture over %s', (ctor, url) => {
  beforeEach(() => {
    vi.stubGlobal(ctor, FakeSocket);
  });

  it('uninstall detaches: the page-owned socket is not closed, stays open, and records nothing more', () => {
    const uninstall = installHmrCapture(emit);
    const socket = asFake(new window[ctor](url));
    socket.message(HMR_ERROR);
    expect(events).toHaveLength(1);

    uninstall();
    expect(socket.closeCalls).toBe(0);
    expect(socket.readyState).toBe(1);
    expect(socket.listeners.get('message')?.size ?? 0).toBe(0);
    socket.message(HMR_ERROR);
    expect(events).toHaveLength(1);
    expect(window[ctor]).toBe(FakeSocket);
  });

  it('a third party that wrapped the constructor after install keeps its wrapper, and the inert patch records nothing', () => {
    const uninstall = installHmrCapture(emit);
    const under = window[ctor];
    let thirdPartyCalls = 0;
    const thirdParty = new Proxy(under, {
      construct(target, args) {
        thirdPartyCalls++;
        return Reflect.construct(target, args);
      },
    });
    vi.stubGlobal(ctor, thirdParty);

    uninstall();
    expect(window[ctor]).toBe(thirdParty);
    const socket = asFake(new window[ctor](url));
    expect(thirdPartyCalls).toBe(1);
    expect(socket).toBeInstanceOf(FakeSocket);
    // The inert patch attaches nothing to a socket created through it.
    expect(socket.listeners.get('message')?.size ?? 0).toBe(0);
    socket.message(HMR_ERROR);
    expect(events).toHaveLength(0);
  });

  it('the patched constructor honours new.target: a subclass keeps its methods and is still listened to', () => {
    const uninstall = installHmrCapture(emit);
    const Base = window[ctor];
    class Sub extends Base {
      hello() {
        return 'hi';
      }
    }
    const sub = new Sub(url);
    expect(sub).toBeInstanceOf(Sub);
    expect(sub.hello()).toBe('hi');
    asFake(sub).message(HMR_ERROR);
    expect(events).toHaveLength(1);
    uninstall();
  });

  it('the patched constructor throws a TypeError without new, as the native one does', () => {
    const uninstall = installHmrCapture(emit);
    // Called as a plain function (no `new`), which the type does not allow.
    expect(() => Reflect.apply(window[ctor], undefined, [url])).toThrow(TypeError);
    uninstall();
  });

  it('the patched constructor forwards every argument', () => {
    const uninstall = installHmrCapture(emit);
    const socket = asFake(Reflect.construct(window[ctor], [url, 'proto', 'extra']));
    expect(socket.args).toEqual([url, 'proto', 'extra']);
    uninstall();
  });
});

describe('navigation capture', () => {
  it('a third party that wrapped pushState / replaceState after install keeps its wrapper', () => {
    const originalPush = history.pushState;
    const originalReplace = history.replaceState;
    try {
      const uninstall = installNavigationCapture(emit);
      const calls: string[] = [];
      const underPush = history.pushState;
      const underReplace = history.replaceState;
      const thirdPartyPush = function (this: History, ...args: Parameters<History['pushState']>) {
        calls.push('push');
        return underPush.apply(this, args);
      };
      const thirdPartyReplace = function (
        this: History,
        ...args: Parameters<History['replaceState']>
      ) {
        calls.push('replace');
        return underReplace.apply(this, args);
      };
      history.pushState = thirdPartyPush;
      history.replaceState = thirdPartyReplace;

      uninstall();
      expect(history.pushState).toBe(thirdPartyPush);
      expect(history.replaceState).toBe(thirdPartyReplace);
      history.pushState({}, '', '/after-uninstall-a');
      history.replaceState({}, '', '/after-uninstall-b');
      expect(calls).toEqual(['push', 'replace']);
      expect(window.location.pathname).toBe('/after-uninstall-b');
      expect(events).toEqual([]);
    } finally {
      history.pushState = originalPush;
      history.replaceState = originalReplace;
    }
  });

  it('with nothing on top, uninstall restores the originals (control)', () => {
    const originalPush = history.pushState;
    const uninstall = installNavigationCapture(emit);
    expect(history.pushState).not.toBe(originalPush);
    uninstall();
    expect(history.pushState).toBe(originalPush);
  });
});

describe('network capture · the observed report is decided per call', () => {
  const url = 'https://app.example.com/api/fails';
  const reported = () =>
    consumeObservedReport(statusReportKey(url, 500), {
      startTime: 0,
      responseEnd: performance.now(),
    });

  beforeEach(() => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('', { status: 500 }))
    );
  });

  it('both live: one report for one failure (control)', async () => {
    const innerOff = installNetworkCapture(emit);
    const outerOff = installNetworkCapture(emit);
    await window.fetch(url);
    expect(reported()).toBe(true);
    expect(reported()).toBe(false);
    outerOff();
    innerOff();
  });

  it('the inner capture uninstalled under a live outer one: the outer records the report', async () => {
    const innerOff = installNetworkCapture(emit);
    const outerOff = installNetworkCapture(emit);
    innerOff(); // not on top: left as an inert pass-through
    events = [];
    await window.fetch(url);
    expect(events.filter((e) => e.type === 'network')).toHaveLength(1);
    expect(reported()).toBe(true);
    outerOff();
  });

  it('a capture re-installed over a dead patch records the report (the dead patch is no recorder)', async () => {
    const base = window.fetch;
    const deadOff = installNetworkCapture(emit);
    const dead = window.fetch;
    // A third party wraps it, then the capture is uninstalled under it …
    const thirdParty = ((i: RequestInfo | URL, init?: RequestInit) =>
      dead(i, init)) as typeof fetch;
    window.fetch = thirdParty;
    deadOff();
    expect(window.fetch).toBe(thirdParty);
    // … and the third party unwraps itself, leaving the dead patch on top.
    window.fetch = dead;
    const liveOff = installNetworkCapture(emit);
    events = [];
    await window.fetch(url);
    expect(events.filter((e) => e.type === 'network')).toHaveLength(1);
    expect(reported()).toBe(true);
    liveOff();
    window.fetch = base;
  });

  it('an old-version inner patch (marker `true` only) under a new outer capture: exactly one report', async () => {
    const base = window.fetch;
    // The shape origin/main's capture leaves: it records its own report and
    // marks its patch with the boolean cross-bundle marker.
    const oldInner = (async (i: RequestInfo | URL, init?: RequestInit) => {
      const response = await base(i, init);
      if (response.status >= 400) recordObservedReport(statusReportKey(url, response.status));
      return response;
    }) as typeof fetch;
    Reflect.set(oldInner, Symbol.for('qontinui.ui-bridge.network-capture'), true);
    window.fetch = oldInner;
    const outerOff = installNetworkCapture(emit);
    // And the new capture marks its own patch the same way.
    expect(Reflect.get(window.fetch, Symbol.for('qontinui.ui-bridge.network-capture'))).toBe(true);
    await window.fetch(url);
    expect(reported()).toBe(true);
    expect(reported()).toBe(false);
    outerOff();
    window.fetch = base;
  });

  it('an inner capture uninstalled while a fetch is in flight does not also record: one report', async () => {
    let answer: (r: Response) => void = () => {};
    vi.stubGlobal(
      'fetch',
      vi.fn(() => new Promise<Response>((resolve) => (answer = resolve)))
    );
    const innerOff = installNetworkCapture(emit);
    const outerOff = installNetworkCapture(emit);
    const pending = window.fetch(url);
    innerOff();
    answer(new Response('', { status: 500 }));
    await pending;
    expect(reported()).toBe(true);
    expect(reported()).toBe(false);
    outerOff();
  });
});
