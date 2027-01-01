/**
 * An idle wait and an answer that is still arriving: the network signal counts a
 * response until its body ended, and a page that marks itself busy is not idle.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  bodyEnded,
  networkResponse,
  stubResourceTiming,
} from '../../network/__fixtures__/resource-timing';
import { NetworkRequestTracker } from '../../network/tracker';
import type { NetworkEvent } from '../../network/types';
import { CompositeIdleDetector } from '../composite-idle';
import { NetworkIdleDetector } from '../network-idle';
import type { NetworkActivitySource } from '../types';

const ASK = 'https://app.example/api/ask';
const SECRET_ASK = `${ASK}?token=s3cret`;

let savedFetch: typeof fetch;
const cleanups: Array<() => void> = [];

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance', 'Date'],
  });
  stubResourceTiming();
  savedFetch = globalThis.fetch;
  globalThis.fetch = (input) => Promise.resolve(networkResponse(String(input)));
  document.body.innerHTML = '';
  // jsdom lays nothing out; the indicator scan reads only elements that have a box.
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 10, 10));
});
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  globalThis.fetch = savedFetch;
  document.body.innerHTML = '';
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function track(): NetworkRequestTracker {
  const tracker = new NetworkRequestTracker({ trackXHR: false });
  tracker.install();
  cleanups.push(() => tracker.destroy());
  return tracker;
}
function networkSignal(config: ConstructorParameters<typeof NetworkIdleDetector>[0] = {}) {
  const signal = new NetworkIdleDetector({ trackXHR: false, ...config });
  signal.install();
  cleanups.push(() => signal.destroy());
  return signal;
}
function composite(config: Parameters<typeof CompositeIdleDetector.create>[0] = {}) {
  const detector = CompositeIdleDetector.create(config);
  cleanups.push(() => detector.destroy());
  return detector;
}
/** Send the request; its headers have arrived when this resolves. Returns when it was sent. */
async function ask(url = ASK, init: RequestInit = { method: 'POST' }): Promise<number> {
  const at = performance.now();
  await fetch(url, init);
  await vi.advanceTimersByTimeAsync(1);
  return at;
}

describe('the network signal and an answer still arriving', () => {
  it.each(['over a tracker', 'standalone'])(
    'is idle one debounce after the body ended, not after its headers: %s',
    async (mode) => {
      const signal = networkSignal(mode === 'standalone' ? {} : { tracker: track() });
      const at = await ask();
      await vi.advanceTimersByTimeAsync(4_000);
      expect(signal.isIdle()).toBe(false);
      expect(signal.getStatus()).toMatchObject({
        idle: false,
        pendingCount: 1,
        pendingRequests: [
          { url: ASK, method: 'POST', phase: 'body', durationMs: 4_001, bodyOpenMs: 4_001 },
        ],
      });
      bodyEnded(ASK, at);
      expect(signal.isIdle()).toBe(false);
      await vi.advanceTimersByTimeAsync(499);
      expect(signal.isIdle()).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(signal.isIdle()).toBe(true);
    }
  );

  it('does not wait for a response the page made itself (a mocked answer)', async () => {
    globalThis.fetch = async () => {
      const response = new Response('{}');
      await response.clone().text();
      return response;
    };
    const signal = networkSignal({ tracker: track() });
    await ask();
    await vi.advanceTimersByTimeAsync(500);
    expect(signal.isIdle()).toBe(true);
  });

  it('does not wait for an ignored address', async () => {
    const signal = networkSignal({ tracker: track(), ignorePatterns: ['/api/ask'] });
    await ask();
    expect(signal.getStatus()).toMatchObject({ idle: true, pendingCount: 0 });
  });

  it('is idle beside an ignored address the page polls faster than the debounce', async () => {
    const tick = 'https://app.example/tick';
    const signal = networkSignal({ tracker: track(), ignorePatterns: ['/tick'] });
    bodyEnded(ASK, await ask());
    for (let i = 0; i < 4; i++) {
      const at = await ask(tick, { method: 'GET' });
      await vi.advanceTimersByTimeAsync(150);
      bodyEnded(tick, at);
      await vi.advanceTimersByTimeAsync(149);
    }
    expect(signal.isIdle()).toBe(true);
  });

  it('takes over what is running when it is installed: a request and a body', async () => {
    const tracker = track();
    await ask(); // its body is still open
    let answer: (response: Response) => void = () => {};
    const slow = 'https://app.example/api/slow';
    tracker.destroy();
    globalThis.fetch = () => new Promise<Response>((resolve) => (answer = resolve));
    tracker.install();
    const pending = fetch(slow);
    await vi.advanceTimersByTimeAsync(2_000);

    const signal = networkSignal({ tracker });
    expect(signal.getStatus()).toMatchObject({
      idle: false,
      pendingRequests: [{ url: slow, method: 'GET', phase: 'headers', durationMs: 2_000 }],
    });
    const at = performance.now() - 2_000;
    answer(networkResponse(slow));
    await pending;
    await vi.advanceTimersByTimeAsync(1_000);

    const late = networkSignal({ tracker });
    expect(late.getStatus()).toMatchObject({ idle: false, pendingRequests: [{ phase: 'body' }] });
    bodyEnded(slow, at);
    await vi.advanceTimersByTimeAsync(500);
    expect([signal.isIdle(), late.isIdle()]).toEqual([true, true]);
  });

  it('says since when it has watched', async () => {
    const tracker = track();
    const since = Date.now();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(networkSignal({ tracker }).getStatus().observedSince).toBe(since);
    expect(networkSignal().getStatus().observedSince).toBe(since + 5_000);
  });

  it('works over an app’s own tracker that knows neither running requests nor bodies', async () => {
    let emit: (event: NetworkEvent) => void = () => {};
    const older: NetworkActivitySource = {
      onEvent: (listener) => {
        emit = listener;
        return () => {};
      },
    };
    const signal = networkSignal({ tracker: older });
    signal.watchProgress();
    signal.progressed();
    const entry: NetworkEvent['entry'] = {
      request: { id: 'n1', url: ASK, method: 'POST', startedAt: Date.now(), status: 'in-flight' },
      isFailure: false,
    };
    emit({ type: 'request-start', entry, pendingCount: 1, timestamp: 0 });
    expect(signal.isIdle()).toBe(false);
    emit({ type: 'request-complete', entry, pendingCount: 0, timestamp: 0 });
    await vi.advanceTimersByTimeAsync(500);
    expect(signal.isIdle()).toBe(true);
  });

  it('takes the method from a Request', async () => {
    const signal = networkSignal();
    globalThis.fetch(new Request(ASK, { method: 'PUT' })).catch(() => {});
    expect(signal.getStatus().pendingRequests).toMatchObject([{ method: 'PUT' }]);
  });

  it('a timeout names the request and how long its body has been open, without its query', async () => {
    const signal = networkSignal({ tracker: track() });
    await ask(SECRET_ASK);
    const wait = signal.waitForIdle({ timeout: 4_000 }).catch((e: Error) => e.message);
    await vi.advanceTimersByTimeAsync(5_000);
    const text = await wait;
    expect(text).toMatch(
      /POST https:\/\/app\.example\/api\/ask\S*, body still arriving for 4\.\d s/
    );
    expect(text).not.toContain('s3cret');
  });
});

describe('the composite verdict', () => {
  const create = () => composite({ network: { tracker: track() } });
  const settle = () => vi.advanceTimersByTimeAsync(1_000);
  const mark = (html: string): HTMLElement => {
    document.body.innerHTML = html;
    return document.body.firstElementChild as HTMLElement;
  };

  it('is not idle while the page marks itself busy, and is once the mark is gone', async () => {
    const element = mark('<div id="chat" aria-busy="true">…</div>');
    const detector = create();
    await settle();
    expect(detector.getStatus().idle).toBe(false);
    element.removeAttribute('aria-busy');
    await settle();
    expect(detector.getStatus().idle).toBe(true);
  });

  it('a guessed indicator alone does not decide', async () => {
    mark('<div class="loading">…</div>');
    const detector = create();
    await settle();
    const status = detector.getStatus();
    expect(status.signals['loading-indicators'].idle).toBe(false);
    expect(status.idle).toBe(true);
  });

  it.each<[string, (element: HTMLElement) => void]>([
    ['by style', (element) => (element.style.display = 'none')],
    ['by attribute', (element) => (element.hidden = true)],
  ])('a busy element hidden %s no longer counts', async (_how, hide) => {
    const element = mark('<div aria-busy="true">…</div>');
    const detector = create();
    await settle();
    expect(detector.getStatus().idle).toBe(false);
    hide(element);
    await settle();
    expect(detector.getStatus().idle).toBe(true);
  });

  it('a busy element still empty counts although it has no height, unless it is not rendered', async () => {
    vi.mocked(Element.prototype.getBoundingClientRect).mockReturnValue(new DOMRect(0, 0, 10, 0));
    const element = mark('<div aria-busy="true"></div>');
    const detector = create();
    await settle();
    expect(detector.getStatus().idle).toBe(false);
    element.style.display = 'none';
    await settle();
    expect(detector.getStatus().idle).toBe(true);
    // Faded out and left behind.
    element.style.display = '';
    element.style.opacity = '0';
    await settle();
    expect(detector.getStatus().idle).toBe(true);
    element.style.opacity = '';
    // Collapsed with its content in it: hidden, not waiting for content.
    element.innerHTML = '<p>done</p>';
    await settle();
    expect(detector.getStatus().idle).toBe(true);
  });

  it('excluding the loading indicators, or leaving them out, turns the busy mark off', async () => {
    mark('<div aria-busy="true">…</div>');
    const detector = create();
    const without = composite({
      network: { tracker: track() },
      loadingIndicators: { enabled: false },
    });
    await settle();
    expect(detector.getStatus(['loading-indicators']).idle).toBe(true);
    expect(without.getStatus().idle).toBe(true);
  });

  it('a timeout names the first ten of many busy elements, and counts the rest', async () => {
    const marks = Array.from({ length: 13 }, (_, i) => `<p id="part-${i}" aria-busy="true">…</p>`);
    mark(`<div>${marks.join('')}</div>`);
    const wait = create()
      .waitForIdle({ timeout: 2_000 })
      .catch((e: Error) => e.message);
    await vi.advanceTimersByTimeAsync(3_000);
    const text = String(await wait);
    expect(text).toMatch(/ and \d+ more/);
    expect(text.match(/aria-busy on/g)).toHaveLength(10);
  });

  it('a timeout names the busy element and the open request', async () => {
    mark('<div id="chat" aria-busy="true">…</div>');
    const detector = create();
    await ask(SECRET_ASK);
    const all = detector.waitForIdle({ timeout: 3_000 }).catch((e: Error) => e.message);
    const some = detector
      .waitFor(['network', 'loading-indicators'], { timeout: 3_000 })
      .catch((e: Error) => e.message);
    const one = detector
      .waitForSignal('loading-indicators', { timeout: 3_000 })
      .catch((e: Error) => e.message);
    await vi.advanceTimersByTimeAsync(4_000);
    expect(await one).toMatch(/still active: aria-busy on \S*chat/);
    for (const text of [await all, await some]) {
      expect(text).toMatch(
        /network: POST https:\/\/app\.example\/api\/ask\S*, body still arriving/
      );
      expect(text).toMatch(/loading-indicators: aria-busy on \S*chat/);
      expect(text).not.toContain('s3cret');
    }
  });

  it('gives up a body that arrives in silence, and keeps one whose text grows', async () => {
    const output = mark('<p>…</p>');
    const detector = create();
    await ask();
    for (let second = 0; second < 30; second++) {
      output.textContent += ' word';
      await vi.advanceTimersByTimeAsync(1_000);
    }
    expect(detector.getStatus().signals.network.idle).toBe(false);
    await vi.advanceTimersByTimeAsync(26_000);
    expect(detector.getStatus().signals.network.idle).toBe(true);
  });
});
