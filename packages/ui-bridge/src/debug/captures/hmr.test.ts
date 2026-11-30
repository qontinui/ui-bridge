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
  fire(type: string) {
    for (const fn of [...(this.listeners.get(type) ?? [])]) fn();
  }
  message(data: string) {
    for (const fn of [...(this.listeners.get('message') ?? [])]) fn({ data } as MessageEvent);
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

function construct<T>(name: 'WebSocket' | 'EventSource', url: string): T {
  return new (window[name] as unknown as new (u: string) => T)(url);
}

describe('HMR capture prunes an ended transport', () => {
  it('(a) a WebSocket that closes has its handler removed; N reconnects leave zero live capture listeners', () => {
    const uninstall = installHmrCapture(emit);
    const sockets: StubWebSocket[] = [];
    for (let i = 0; i < 5; i++) {
      const socket = construct<StubWebSocket>('WebSocket', WS_URL);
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
    const source = construct<StubEventSource>('EventSource', ES_URL);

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
    const source = construct<StubEventSource>('EventSource', ES_URL);
    // 3 is a WebSocket's CLOSED; for this EventSource it is no known state.
    source.readyState = 3;
    source.fire('error');
    expect(source.count('message')).toBe(1);
    uninstall();
  });

  it('(c) a still-open transport keeps emitting HMR errors beside a pruned one', () => {
    const uninstall = installHmrCapture(emit);
    const dead = construct<StubWebSocket>('WebSocket', WS_URL);
    const live = construct<StubWebSocket>('WebSocket', WS_URL);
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
    const pruned = construct<StubWebSocket>('WebSocket', WS_URL);
    const remaining = construct<StubWebSocket>('WebSocket', WS_URL);
    const es = construct<StubEventSource>('EventSource', ES_URL);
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
