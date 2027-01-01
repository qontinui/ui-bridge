import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OpenBodies, type OpenBodiesOptions } from '../open-bodies';
import { bodyEnded, networkResponse, stubResourceTiming } from '../__fixtures__/resource-timing';

const URL_A = 'https://app.example/api/ask';
const finish = (startTime: number, name = URL_A) => bodyEnded(name, startTime);
const reply = (bodyUsed: boolean, contentType?: string) =>
  networkResponse(URL_A, { bodyUsed, contentType });

describe('OpenBodies', () => {
  let bodies: OpenBodies;
  const make = (options?: OpenBodiesOptions) => {
    bodies = new OpenBodies(options);
    bodies.start();
    return bodies;
  };
  const open = (used = true, method = 'POST', type?: string, signal?: AbortSignal) => {
    const at = performance.now();
    bodies.begin({ url: URL_A, method, signal }).headersArrived(reply(used, type));
    vi.advanceTimersByTime(1);
    return at;
  };
  beforeEach(() => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance'],
    });
    stubResourceTiming();
  });
  afterEach(() => {
    bodies.stop();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('counts a body from its headers until the browser reports its end', () => {
    make();
    const at = open();
    vi.advanceTimersByTime(4_000);
    expect(bodies.list()).toMatchObject([{ url: URL_A, method: 'POST', openMs: 4_001 }]);
    finish(at);
    expect(bodies.list()).toEqual([]);
  });
  it('tells its listeners when the number of open bodies changes', () => {
    make();
    const seen: number[] = [];
    bodies.onChange((n) => seen.push(n));
    finish(open());
    expect(seen).toEqual([1, 0]);
  });
  it('does not open a body whose end was reported before its headers reached the page', () => {
    make();
    const at = performance.now();
    const handle = bodies.begin({ url: URL_A, method: 'POST' });
    finish(at);
    handle.headersArrived(reply(true));
    vi.advanceTimersByTime(10);
    expect(bodies.list()).toEqual([]);
  });
  it('reports the address as the page wrote it, and still recognises its end', () => {
    vi.stubGlobal('document', { baseURI: 'https://app.example/chat/' });
    make();
    const at = performance.now();
    bodies.begin({ url: '/api/ask#top', method: 'post' }).headersArrived(reply(true));
    vi.advanceTimersByTime(1);
    expect(bodies.list()).toMatchObject([{ url: '/api/ask#top', method: 'POST' }]);
    finish(at, `${URL_A}#top`); // as Chromium reports it
    expect(bodies.list()).toEqual([]);
  });
  it('recognises the end of a request a layer below sent to another address', () => {
    make();
    const at = performance.now();
    bodies.begin({ url: 'https://app.example/ask', method: 'POST' }).headersArrived(reply(true));
    vi.advanceTimersByTime(1);
    finish(at);
    expect(bodies.list()).toEqual([]);
  });
  it.each(['before', 'after'] as const)(
    'ends a fetch a preload answers with the preload, reported %s the fetch is sent',
    (when) => {
      make();
      const preloadedAt = performance.now();
      const loaded = () => bodyEnded(URL_A, preloadedAt, 'link');
      vi.advanceTimersByTime(50);
      if (when === 'before') loaded();
      const taken = open(true, 'GET');
      if (when === 'after') loaded();
      expect(bodies.list()).toEqual([]);
      // It answers one fetch, and no POST.
      const next = open(true, when === 'before' ? 'GET' : 'POST');
      expect(bodies.list().map((b) => b.headersAt)).toEqual([next]);
      expect(next).toBeGreaterThan(taken);
    }
  );
  it('knows a preload after many others', () => {
    make();
    for (let i = 0; i < 300; i++) bodyEnded(`https://app.example/chunk-${i}.js`, 0, 'link');
    bodyEnded(URL_A, 0, 'link');
    open(true, 'GET');
    expect(bodies.list()).toEqual([]);
  });
  it('closes the right one of two requests to the same address', () => {
    make();
    const first = open();
    vi.advanceTimersByTime(100);
    const second = open();
    finish(second);
    expect(bodies.list().map((b) => b.headersAt)).toEqual([first]);
    finish(first);
    expect(bodies.list()).toEqual([]);
  });
  describe('the end of another request to the same address leaves an open body open', () => {
    const openHeaders = () => bodies.list().map((b) => b.headersAt);
    it('one the page aborted, before or after its headers', () => {
      make();
      const streaming = open();
      vi.advanceTimersByTime(100);
      const late = new AbortController();
      const answered = open(true, 'POST', undefined, late.signal);
      const early = new AbortController();
      const waiting = performance.now();
      bodies.begin({ url: URL_A, method: 'POST', signal: early.signal });
      early.abort();
      late.abort();
      finish(waiting);
      finish(answered);
      expect(openHeaders()).toEqual([streaming]);
      finish(streaming);
      expect(openHeaders()).toEqual([]);
    });
    it('one that failed, and a feed', () => {
      make();
      const streaming = open();
      vi.advanceTimersByTime(100);
      const failed = performance.now();
      bodies.begin({ url: URL_A, method: 'POST' }).failed();
      vi.advanceTimersByTime(20_000);
      const feed = open(true, 'GET', 'text/event-stream');
      vi.advanceTimersByTime(20_000);
      finish(failed);
      finish(feed);
      expect(openHeaders()).toEqual([streaming]);
    });
    it('one nobody read in time', () => {
      make();
      const streaming = open();
      vi.advanceTimersByTime(100);
      const unread = open(false);
      vi.advanceTimersByTime(6_000);
      finish(unread);
      expect(openHeaders()).toEqual([streaming]);
    });
    it('one aborted and asked again in the same instant', () => {
      make();
      const controller = new AbortController();
      const at = performance.now();
      bodies.begin({ url: URL_A, method: 'POST', signal: controller.signal });
      controller.abort();
      open();
      finish(at);
      expect(openHeaders()).toEqual([at]);
      finish(at);
      expect(openHeaders()).toEqual([]);
    });
    it('one aborted and asked again a fraction of a millisecond after it started', () => {
      make();
      const controller = new AbortController();
      const at = performance.now();
      const clock = vi.spyOn(performance, 'now').mockReturnValue(at);
      bodies.begin({ url: URL_A, method: 'POST', signal: controller.signal });
      clock.mockReturnValue(at + 1);
      controller.abort();
      bodies.begin({ url: URL_A, method: 'POST' }).headersArrived(reply(true));
      vi.advanceTimersByTime(1);
      finish(at + 0.7);
      expect(openHeaders()).toEqual([at + 1]);
      finish(at + 1.2);
      expect(openHeaders()).toEqual([]);
      clock.mockRestore();
    });
    it('one aborted before it was sent, which the browser never reports', () => {
      make();
      const at = performance.now();
      bodies.begin({ url: URL_A, method: 'POST', signal: AbortSignal.abort() }).failed();
      open();
      finish(at);
      expect(openHeaders()).toEqual([]);
    });
    it('one sent past the tracker', () => {
      make();
      const streaming = open();
      vi.advanceTimersByTime(3_000);
      finish(streaming + 2_500);
      expect(openHeaders()).toEqual([streaming]);
      finish(streaming);
      expect(openHeaders()).toEqual([]);
    });
    it('one that was no fetch', () => {
      make();
      const streaming = open();
      bodyEnded(URL_A, streaming + 50, 'xmlhttprequest');
      expect(openHeaders()).toEqual([streaming]);
    });
  });
  it('announces a body it was asked about before its own check, and so its end', () => {
    make();
    const at = performance.now();
    const late = reply(false);
    bodies.begin({ url: URL_A, method: 'POST' }).headersArrived(late);
    vi.advanceTimersByTime(300);
    const seen: number[] = [];
    bodies.onChange((n) => seen.push(n));
    Object.defineProperty(late, 'bodyUsed', { value: true });
    expect(bodies.list()).toHaveLength(1);
    finish(at);
    expect(seen).toEqual([1, 0]);
  });
  it('ignores the end of a request that began before the open one', () => {
    make();
    vi.advanceTimersByTime(50);
    const at = open();
    finish(at - 40);
    expect(bodies.list()).toHaveLength(1);
  });
  it('never counts a GET event stream, and does count a POST answered as one', () => {
    make();
    open(true, 'GET', 'text/event-stream; charset=utf-8');
    expect(bodies.list()).toEqual([]);
    open(true, 'POST', 'text/event-stream');
    expect(bodies.list()).toHaveLength(1);
  });
  it('never counts a body nobody reads, and counts one that is read late', () => {
    make();
    const unread = reply(false);
    bodies.begin({ url: URL_A, method: 'GET' }).headersArrived(unread);
    vi.advanceTimersByTime(1_000);
    expect(bodies.list()).toEqual([]);
    Object.defineProperty(unread, 'bodyUsed', { value: true });
    expect(bodies.list()).toHaveLength(1);
  });
  it('closes on abort even where the browser reports no end', () => {
    make();
    const controller = new AbortController();
    open(true, 'POST', undefined, controller.signal);
    expect(bodies.list()).toHaveLength(1);
    controller.abort();
    expect(bodies.list()).toEqual([]);
  });
  it('stops counting a silent body at the quiet bound, for good', () => {
    make({ quietMs: 3_000, maxMs: 60_000 });
    bodies.watchProgress();
    open();
    vi.advanceTimersByTime(2_900);
    expect(bodies.list()).toHaveLength(1);
    vi.advanceTimersByTime(200);
    expect(bodies.list()).toEqual([]);
    bodies.progressed();
    expect(bodies.list()).toEqual([]);
  });
  it('does not revive a silent body where the page timers are throttled (a background tab)', () => {
    vi.stubGlobal('setInterval', () => 0);
    make({ quietMs: 3_000, maxMs: 60_000 });
    bodies.watchProgress();
    open();
    vi.advanceTimersByTime(10_000);
    bodies.progressed();
    expect(bodies.list()).toEqual([]);
  });
  it('keeps counting while the page shows progress, but never past the hard bound', () => {
    make({ quietMs: 3_000, maxMs: 8_000 });
    bodies.watchProgress();
    open();
    for (let t = 0; t < 7_500; t += 500) {
      vi.advanceTimersByTime(500);
      bodies.progressed();
    }
    expect(bodies.list()).toHaveLength(1);
    vi.advanceTimersByTime(600);
    bodies.progressed();
    expect(bodies.list()).toEqual([]);
  });
  it('applies no quiet bound while nobody reports progress, and counts silence only from then', () => {
    make({ quietMs: 3_000, maxMs: 60_000 });
    open();
    vi.advanceTimersByTime(10_000);
    expect(bodies.list()).toMatchObject([{ quietMs: 0 }]);
    const stopWatching = bodies.watchProgress();
    vi.advanceTimersByTime(2_900);
    expect(bodies.list()).toHaveLength(1);
    stopWatching();
    vi.advanceTimersByTime(10_000);
    expect(bodies.list()).toHaveLength(1);
    bodies.watchProgress();
    vi.advanceTimersByTime(3_100);
    expect(bodies.list()).toEqual([]);
  });
  it('still gives up at the hard bound with nobody reporting progress', () => {
    make({ maxMs: 8_000 });
    open();
    vi.advanceTimersByTime(8_100);
    expect(bodies.list()).toEqual([]);
  });
  it('tells its listeners when one body ends as another opens', () => {
    make();
    const first = open();
    vi.advanceTimersByTime(100);
    const seen: number[] = [];
    bodies.onChange((n) => seen.push(n));
    const second = open();
    finish(first);
    finish(second);
    expect(seen).toEqual([2, 1, 0]);
  });
  it('never counts a response the page made itself, whose end no browser reports', () => {
    make();
    const made = new Response('{}');
    void made.text();
    expect(made.bodyUsed).toBe(true);
    bodies.begin({ url: URL_A, method: 'POST' }).headersArrived(made);
    expect(bodies.list()).toEqual([]);
  });
  it('never throws into the page, and counts nothing it failed on', () => {
    make();
    const broken = Object.defineProperty(reply(true), 'headers', {
      get: () => {
        throw new Error('locked');
      },
    });
    const handle = bodies.begin({ url: URL_A, method: 'POST' });
    expect(() => handle.headersArrived(broken)).not.toThrow();
    const { signal } = new AbortController();
    vi.spyOn(signal, 'addEventListener').mockImplementation(() => {
      throw new Error('not a signal');
    });
    expect(() =>
      bodies.begin({ url: URL_A, method: 'POST', signal }).headersArrived(reply(true))
    ).not.toThrow();
    bodies.onChange(() => {
      throw new Error('a listener');
    });
    expect(() => open()).not.toThrow();
    expect(bodies.list()).toHaveLength(1);
  });
  it('leaves no timer running once nothing is open', () => {
    make();
    finish(open());
    open(false);
    vi.advanceTimersByTime(6_000);
    expect(vi.getTimerCount()).toBe(0);
  });
  it('counts nothing, and does not throw, where the page made the observer fail', () => {
    vi.stubGlobal(
      'PerformanceObserver',
      class {
        static supportedEntryTypes = ['resource'];
        observe() {
          throw new Error('stubbed');
        }
      }
    );
    expect(() => make()).not.toThrow();
    open();
    expect(bodies.list()).toEqual([]);
  });
  it('counts nothing where the runtime reports no resource timing', () => {
    vi.stubGlobal(
      'PerformanceObserver',
      class {
        static supportedEntryTypes = ['mark'];
      }
    );
    make();
    open();
    expect(bodies.list()).toEqual([]);
  });
});
