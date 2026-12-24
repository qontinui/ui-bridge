/**
 * A capture can be installed again, as when an `<Activity>` shows an app again.
 * What it has recorded is not recorded a second time, and what it was listening
 * to it hears again.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BrowserEventCapture } from './browser-capture';

// The browser keeps the long tasks and frames of the page and replays them to
// each observer that asks. The second install must not ask: its capture holds
// them already, and up to 200 of each would push errors out of the buffer.
type Entries = { getEntries(): Array<{ startTime: number; duration: number }> };

/** The browser: it replays what it has buffered, and delivers what comes in later. */
class PageObserver {
  static readonly supportedEntryTypes = ['longtask', 'long-animation-frame'];
  static live = new Set<PageObserver>();
  type = '';
  constructor(private readonly callback: (list: Entries) => void) {}
  observe({ type, buffered }: { type: string; buffered?: boolean }): void {
    this.type = type;
    PageObserver.live.add(this);
    if (buffered) this.deliver(80);
  }
  deliver(duration: number): void {
    this.callback({ getEntries: () => [{ startTime: 0, duration }] });
  }
  disconnect(): void {
    PageObserver.live.delete(this);
  }
  takeRecords(): [] {
    return [];
  }
}

beforeEach(() => {
  PageObserver.live.clear();
  vi.stubGlobal('PerformanceObserver', PageObserver);
});
afterEach(() => {
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

it.each([
  ['longtask', 'long-task'],
  ['long-animation-frame', 'long-animation-frame'],
] as const)(
  'a %s that the browser has buffered is recorded by the first install only',
  (observed, captured) => {
    const capture = new BrowserEventCapture({
      longTasks: true,
      longAnimationFrames: true,
      resourceStatus: false,
      webVitals: false,
    });
    const recorded = () =>
      capture.getByType(captured).map((e) => ('durationMs' in e ? e.durationMs : undefined));

    capture.install();
    expect(recorded()).toEqual([80]);
    capture.uninstall();
    expect(PageObserver.live.size).toBe(0);

    capture.install();
    expect(recorded()).toEqual([80]);
    for (const observer of PageObserver.live) if (observer.type === observed) observer.deliver(120);
    expect(recorded()).toEqual([80, 120]); // what happens from then on still is
    capture.uninstall();
  }
);

it("an error overlay is recorded once while it is there, and another framework's that came during the stop is new", () => {
  const show = (html: string) => document.body.insertAdjacentHTML('beforeend', html);
  const capture = new BrowserEventCapture();
  const recorded = () =>
    capture.getByType('console').map((e) => ('message' in e ? e.message.split(' ')[0] : ''));

  show('<vite-error-overlay><pre>Failed to resolve import</pre></vite-error-overlay>');
  capture.install();
  expect(recorded()).toEqual(['[vite']);
  capture.uninstall();
  capture.install();
  expect(recorded()).toEqual(['[vite']);

  capture.uninstall();
  show('<div id="__next-build-error">Build failed</div>');
  capture.install();
  expect(recorded()).toEqual(['[vite', '[nextjs']);
  capture.uninstall();
});

it('an error overlay that went away and came back is recorded again', async () => {
  const overlay = document.createElement('vite-error-overlay');
  overlay.innerHTML = '<pre>Failed to resolve import</pre>';
  document.body.append(overlay);
  const capture = new BrowserEventCapture();
  capture.install();

  for (const change of [() => overlay.remove(), () => document.body.append(overlay)]) {
    change();
    await Promise.resolve(); // the capture's observer hears of it, and looks in the next frame
    await new Promise((resolve) => requestAnimationFrame(resolve));
  }
  expect(capture.getByType('console')).toHaveLength(2);
  capture.uninstall();
});

describe("the dev server's connection", () => {
  class DevSocket extends EventTarget {
    static readonly CLOSED = 3;
    readyState = 1;
    say(message: string): void {
      const data = JSON.stringify({ action: 'built', errors: [{ message }] });
      this.dispatchEvent(new MessageEvent('message', { data }));
    }
    close(): void {
      this.readyState = DevSocket.CLOSED;
    }
  }
  const connect = (): DevSocket => {
    const socket: unknown = new window.WebSocket('ws://localhost:3000/_next/webpack-hmr');
    if (!(socket instanceof DevSocket)) throw new Error('not the socket of this test');
    return socket;
  };
  beforeEach(() => vi.stubGlobal('WebSocket', DevSocket));

  it('that the page already has is heard again after a restart, once', () => {
    const capture = new BrowserEventCapture();
    const errors = () =>
      capture.getByType('hmr').map((e) => ('message' in e ? e.message : undefined));
    capture.install();
    const socket = connect();
    socket.say('before');

    for (const round of [1, 2]) {
      capture.uninstall();
      socket.say(`stopped ${round}`);
      capture.install();
      socket.say(`again ${round}`);
    }
    expect(errors()).toEqual(['before', 'again 1', 'again 2']);
    capture.uninstall();
  });

  it('that has closed during the stop is let go', () => {
    const capture = new BrowserEventCapture();
    capture.install();
    const socket = connect();
    capture.uninstall();
    socket.close();
    capture.install();
    socket.say('late');
    expect(capture.getByType('hmr')).toEqual([]);
    capture.uninstall();
  });
});
