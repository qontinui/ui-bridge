/**
 * The HMR capture prunes a transport that has ended, so the set of HMR
 * handlers it holds stays bounded by the OPEN transports instead of growing on
 * every dev-server reconnect (plan 2026-11-30-ui-bridge-pr-547-followups,
 * Phase 1, follow-up edge 04df4e3a).
 *
 * - WebSocket: pruned on its `close` event.
 * - EventSource: pruned on `error` only when `readyState` is the constructor's
 *   own `CLOSED` (2 for an EventSource); an `error` in CONNECTING or OPEN is a
 *   reconnect and keeps the handler.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AnyCapturedEvent } from '../browser-capture-types';
import { installHmrCapture } from './hmr';

type Listener = (e?: MessageEvent) => void;

/** Records every listener add/remove so a test can count what is still live. */
class StubTransport {
  static instances: StubTransport[] = [];
  readyState = 1;
  closeCalls = 0;
  readonly listeners = new Map<string, Set<Listener>>();
  constructor(readonly url: string | URL) {
    (this.constructor as typeof StubTransport).instances.push(this);
  }
  addEventListener(type: string, fn: Listener) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type)!.add(fn);
  }
  removeEventListener(type: string, fn: Listener) {
    this.listeners.get(type)?.delete(fn);
  }
  close() {
    this.closeCalls++;
  }
  count(type: string): number {
    return this.listeners.get(type)?.size ?? 0;
  }
  liveListeners(): number {
    let n = 0;
    for (const set of this.listeners.values()) n += set.size;
    return n;
  }
  /**
   * Dispatch as a browser does: a microtask checkpoint after EACH listener,
   * so a microtask a listener queues runs before the next listener.
   */
  async fireAsBrowser(type: string) {
    for (const fn of [...(this.listeners.get(type) ?? [])]) {
      fn();
      for (let i = 0; i < 5; i++) await Promise.resolve();
    }
  }
  fire(type: string) {
    for (const fn of [...(this.listeners.get(type) ?? [])]) fn();
  }
  message(data: string) {
    for (const fn of [...(this.listeners.get('message') ?? [])])
      fn(new MessageEvent('message', { data }));
  }
}

class StubWebSocket extends StubTransport {
  static instances: StubTransport[] = [];
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
}

class StubEventSource extends StubTransport {
  static instances: StubTransport[] = [];
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSED = 2;
}

const HMR_ERROR = JSON.stringify({ action: 'built', errors: [{ message: 'boom' }], warnings: [] });
const WS_URL = 'ws://localhost:3000/_next/webpack-hmr';
const ES_URL = 'http://localhost:3000/_next/webpack-hmr';

let events: AnyCapturedEvent[];
const emit = (e: AnyCapturedEvent) => void events.push(e);

beforeEach(() => {
  events = [];
  StubWebSocket.instances = [];
  StubEventSource.instances = [];
  vi.stubGlobal('WebSocket', StubWebSocket);
  vi.stubGlobal('EventSource', StubEventSource);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

/**
 * Construct through the (patched) global slot, then narrow the result back to
 * the stub the test planted there — a runtime check, not a type assertion.
 */
function construct<T>(
  name: 'WebSocket' | 'EventSource',
  url: string,
  stub: abstract new (...args: never[]) => T
): T {
  const made: unknown = new window[name](url);
  if (!(made instanceof stub)) throw new Error(`${name} slot did not construct the planted stub`);
  return made;
}

describe('HMR capture prunes an ended transport', () => {
  it('(a) a WebSocket that closes has its handler removed; N reconnects leave zero live capture listeners', () => {
    const uninstall = installHmrCapture(emit);
    const sockets: StubWebSocket[] = [];
    for (let i = 0; i < 5; i++) {
      const socket = construct('WebSocket', WS_URL, StubWebSocket);
      expect(socket.count('message')).toBe(1);
      socket.readyState = StubWebSocket.CLOSED;
      socket.fire('close');
      expect(socket.count('message')).toBe(0);
      sockets.push(socket);
    }
    const live = sockets.reduce((n, s) => n + s.liveListeners(), 0);
    expect(live).toBe(0);
    // A pruned socket records nothing more.
    sockets[0]!.message(HMR_ERROR);
    expect(events).toHaveLength(0);
    uninstall();
  });

  it('(b) an EventSource error in OPEN or CONNECTING keeps the handler; in CLOSED it is pruned', () => {
    const uninstall = installHmrCapture(emit);
    const source = construct('EventSource', ES_URL, StubEventSource);

    source.readyState = StubEventSource.OPEN;
    source.fire('error');
    expect(source.count('message')).toBe(1);

    source.readyState = StubEventSource.CONNECTING;
    source.fire('error');
    expect(source.count('message')).toBe(1);
    source.message(HMR_ERROR);
    expect(events).toHaveLength(1);

    source.readyState = StubEventSource.CLOSED;
    source.fire('error');
    expect(source.count('message')).toBe(0);
    expect(source.liveListeners()).toBe(0);
    source.message(HMR_ERROR);
    expect(events).toHaveLength(1);
    uninstall();
  });

  it('(b2) the EventSource prune reads the constructor CLOSED, not the WebSocket one', () => {
    const uninstall = installHmrCapture(emit);
    const source = construct('EventSource', ES_URL, StubEventSource);
    // 3 is a WebSocket's CLOSED; for this EventSource it is no known state.
    source.readyState = 3;
    source.fire('error');
    expect(source.count('message')).toBe(1);
    uninstall();
  });

  it('(c) a still-open transport keeps emitting HMR errors beside a pruned one', () => {
    const uninstall = installHmrCapture(emit);
    const dead = construct('WebSocket', WS_URL, StubWebSocket);
    const live = construct('WebSocket', WS_URL, StubWebSocket);
    dead.fire('close');
    live.message(HMR_ERROR);
    live.message(HMR_ERROR);
    expect(events).toHaveLength(2);
    expect(live.count('message')).toBe(1);
    expect(live.count('close')).toBe(1);
    uninstall();
  });

  it('(d) uninstall after a prune does not throw, detaches what remains, and closes nothing', () => {
    const uninstall = installHmrCapture(emit);
    const pruned = construct('WebSocket', WS_URL, StubWebSocket);
    const remaining = construct('WebSocket', WS_URL, StubWebSocket);
    const es = construct('EventSource', ES_URL, StubEventSource);
    pruned.fire('close');

    expect(() => uninstall()).not.toThrow();
    for (const t of [pruned, remaining, es]) {
      expect(t.liveListeners()).toBe(0);
      expect(t.closeCalls).toBe(0);
    }
    expect(window.WebSocket).toBe(StubWebSocket);
    expect(window.EventSource).toBe(StubEventSource);
  });
});

describe('HMR capture prunes an EventSource the app closed itself (review A1)', () => {
  /** The common reconnect: the app's onerror (registered after the capture's) closes the source. */
  function appClosesOnError(source: StubEventSource): void {
    source.addEventListener('error', () => {
      source.readyState = StubEventSource.CLOSED;
    });
  }

  it('a new source sweeps the closed one; N reconnect cycles leave only the live source tracked', () => {
    const uninstall = installHmrCapture(emit);
    const sources: StubEventSource[] = [];
    let current = construct('EventSource', ES_URL, StubEventSource);
    sources.push(current);
    for (let i = 0; i < 5; i++) {
      appClosesOnError(current);
      // The capture's listener sees CONNECTING; the app's then closes it.
      current.readyState = StubEventSource.CONNECTING;
      current.fire('error');
      current = construct('EventSource', ES_URL, StubEventSource);
      sources.push(current);
    }
    const old = sources.slice(0, -1);
    for (const s of old) {
      expect(s.count('message')).toBe(0);
      // Only the app's own onerror remains; the capture's prune listener is gone.
      expect(s.count('error')).toBe(1);
    }
    expect(current.count('message')).toBe(1);
    uninstall();
  });

  it('the closed source is pruned in a task after the error dispatch, with no new source', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const uninstall = installHmrCapture(emit);
      const source = construct('EventSource', ES_URL, StubEventSource);
      appClosesOnError(source);
      source.readyState = StubEventSource.CONNECTING;
      await source.fireAsBrowser('error');
      // Every microtask has run, and the app has closed it: still tracked
      // until the re-check task fires (a microtask re-check would have run
      // before the app's onerror and never pruned it).
      expect(source.readyState).toBe(StubEventSource.CLOSED);
      expect(source.count('message')).toBe(1);
      vi.advanceTimersByTime(0);
      expect(source.count('message')).toBe(0);
      uninstall();
    } finally {
      vi.useRealTimers();
    }
  });

  it('a source still reconnecting after the dispatch keeps its handler', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const uninstall = installHmrCapture(emit);
      const source = construct('EventSource', ES_URL, StubEventSource);
      source.readyState = StubEventSource.CONNECTING;
      await source.fireAsBrowser('error');
      vi.advanceTimersByTime(0);
      construct('EventSource', ES_URL, StubEventSource);
      expect(source.count('message')).toBe(1);
      uninstall();
    } finally {
      vi.useRealTimers();
    }
  });

  it('uninstall clears a pending re-check', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const uninstall = installHmrCapture(emit);
      const source = construct('EventSource', ES_URL, StubEventSource);
      source.readyState = StubEventSource.CONNECTING;
      await source.fireAsBrowser('error');
      expect(vi.getTimerCount()).toBe(1);
      uninstall();
      expect(vi.getTimerCount()).toBe(0);
      expect(source.liveListeners()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('an EventSource constructor with no numeric CLOSED is never pruned by state (review A3)', () => {
  class NoConstantsEventSource extends StubTransport {
    static instances: StubTransport[] = [];
  }

  it('an error in any state keeps the handler, and no error-prune listener is attached', async () => {
    vi.stubGlobal('EventSource', NoConstantsEventSource);
    const uninstall = installHmrCapture(emit);
    const source = construct('EventSource', ES_URL, NoConstantsEventSource);
    expect(source.count('error')).toBe(0);
    for (const state of [0, 1, 2, 3, undefined]) {
      (source as { readyState: unknown }).readyState = state;
      source.fire('error');
      await Promise.resolve();
      construct('EventSource', ES_URL, NoConstantsEventSource);
    }
    expect(source.count('message')).toBe(1);
    source.message(HMR_ERROR);
    expect(events).toHaveLength(1);
    uninstall();
  });
});

it("where the page has locked EventSource, the install throws and WebSocket is the page's own", () => {
  Object.defineProperty(window, 'EventSource', { value: StubEventSource, writable: false });
  expect(() => installHmrCapture(emit)).toThrow(TypeError);
  expect(window.WebSocket).toBe(StubWebSocket);
});
