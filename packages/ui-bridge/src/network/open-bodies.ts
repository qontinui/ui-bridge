/// <reference lib="es2021.weakref" />
/**
 * Which fetch responses still have a body arriving, seen passively.
 *
 * `fetch()` settles when the HEADERS arrive, so a page that streams an answer
 * looks finished while the answer is still coming. This module says whether the
 * body is still coming, without touching it: nothing is cloned, teed or wrapped
 * (an unread clone buffers a long-lived stream for as long as it runs). The end
 * is read from the browser's Resource Timing entry, which appears once a body is
 * complete, aborted, cancelled or broken off.
 *
 * Never counted, so that no wait hangs on something that does not end:
 * - a subscription: a GET answered with `text/event-stream`;
 * - a body nobody reads (`bodyUsed` stays false): nothing of it reaches the page;
 * - a body of which the page reads only a clone: the original looks unread;
 * - a response the page made itself (`new Response(…)`: a mock, a cache layer):
 *   it has no Resource Timing entry, so its end would never be reported;
 * - a body past a bound: open for `maxMs`, or `quietMs` without progress. The
 *   quiet bound needs somebody who reports progress ({@link OpenBodies.watchProgress});
 *   until then silence means nothing was looking, and only `maxMs` applies.
 *
 * A body a page's own fetch layer wraps again below this module is not seen.
 * Nothing here throws into the page: on an error the request is not counted.
 *
 * Where the runtime reports no resource timing, nothing is ever counted.
 */

/** One response whose body is still arriving. Times are `performance.now()` values. */
export interface OpenBody {
  /** As the page wrote it, so a caller's URL patterns keep their meaning. */
  url: string;
  method: string;
  /** When the request was sent. */
  calledAt: number;
  headersAt: number;
  /** Since the headers arrived. */
  openMs: number;
  /**
   * Since the headers arrived, the page last showed progress, or somebody began
   * to report its progress, whichever is latest. 0 while nobody reports it.
   */
  quietMs: number;
}

/** The open bodies as a reader sees them: an {@link OpenBodies}, or a filtered view of one. */
export interface OpenBodySource {
  list(): OpenBody[];
  onChange(listener: (open: number) => void): () => void;
  progressed(): void;
  watchProgress(): () => void;
}

export interface OpenBodiesOptions {
  /** Stop counting a body after this long without progress (default 25000). */
  quietMs?: number;
  /** Stop counting a body after this long whatever happens (default 120000). */
  maxMs?: number;
}

/** What the caller reports about one request, in order. Neither call throws. */
export interface OpenBodyHandle {
  headersArrived(response: Response): void;
  /** The request failed. */
  failed(): void;
}

interface BodyRecord {
  url: string;
  /** The name its Resource Timing entry will carry. */
  timingName: string;
  method: string;
  calledAt: number;
  headersAt: number | null;
  read: boolean;
  response: WeakRef<Response> | null;
  stopWatchingAbort: () => void;
  /**
   * When it stopped counting before the browser reported its end (aborted, failed,
   * a subscription, past a bound). It is kept for that report, which would
   * otherwise be taken for the end of another request to the same address.
   */
  dismissedAt: number | null;
}

const DEFAULT_QUIET_MS = 25_000;
const DEFAULT_MAX_MS = 120_000;
/** A response nobody has started to read by then is treated as never read. */
const UNREAD_GRACE_MS = 5_000;
const RECHECK_MS = 250;
/** How long a dismissed request is kept for its report where no older one is open. */
const DISMISSED_KEEP_MS = 10_000;
/**
 * A start later than this after a call is another request's, one sent past this
 * module. A fetch layer of the page below it may hold a request back a little.
 */
const MAX_START_DELAY_MS = 2_000;
/** A precaution: clocks are coarsened, and a start could read a little before its call. */
const CLOCK_SLACK_MS = 1;

/** What a preload is reported as. */
const PRELOAD_INITIATORS: ReadonlySet<string> = new Set(['link', 'early-hints']);
const MAX_PRELOADS = 200;

const ignore = (): void => {};
const UNTRACKED: OpenBodyHandle = { headersArrived: ignore, failed: ignore };

function timingNameOf(url: string): string | null {
  try {
    const parsed = new URL(url, typeof document === 'undefined' ? undefined : document.baseURI);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    parsed.hash = '';
    return parsed.href;
  } catch {
    return null;
  }
}

function isSubscription(method: string, response: Response): boolean {
  const type = response.headers.get('content-type') ?? '';
  return method === 'GET' && /^\s*text\/event-stream\b/i.test(type);
}

/** A response the page constructed. One a service worker answered keeps its address. */
function isSynthetic(response: Response): boolean {
  return response.type === 'default' && response.url === '';
}

export class OpenBodies implements OpenBodySource {
  private readonly quietMs: number;
  private readonly maxMs: number;
  private readonly records = new Set<BodyRecord>();
  private readonly listeners = new Set<(open: number) => void>();
  private observer: PerformanceObserver | null = null;
  private recheck: ReturnType<typeof setInterval> | null = null;
  private progressAt = -Infinity;
  /** How many report the page's progress, and since when there has been one. */
  private progressWatchers = 0;
  private watchedSince = -Infinity;
  private reported: readonly BodyRecord[] = [];
  /** Addresses a `<link>` loaded and no fetch has used yet. */
  private readonly preloads = new Set<string>();

  constructor(options: OpenBodiesOptions = {}) {
    this.quietMs = options.quietMs ?? DEFAULT_QUIET_MS;
    this.maxMs = options.maxMs ?? DEFAULT_MAX_MS;
  }

  static supported(): boolean {
    return (
      typeof PerformanceObserver !== 'undefined' &&
      typeof WeakRef !== 'undefined' &&
      (PerformanceObserver.supportedEntryTypes ?? []).includes('resource')
    );
  }

  start(): void {
    if (this.observer || !OpenBodies.supported()) return;
    try {
      const observer = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          const name = timingNameOf(entry.name); // Chromium keeps the fragment in it
          const { initiatorType } = entry as PerformanceResourceTiming;
          if (name === null) continue;
          // Not an XHR, an EventSource or an image from the address of a fetch.
          if (initiatorType === 'fetch') this.ended(name, entry.startTime);
          else if (PRELOAD_INITIATORS.has(initiatorType)) this.preloaded(name, entry.startTime);
        }
        this.report();
      });
      observer.observe({ type: 'resource', buffered: true });
      this.observer = observer;
    } catch {
      // A page that replaced the observer with one that fails: nothing is counted.
    }
  }

  stop(): void {
    this.observer?.disconnect();
    this.observer = null;
    this.preloads.clear();
    for (const record of [...this.records]) this.forget(record);
    this.report();
  }

  /** Call synchronously before the request is sent. */
  begin(request: { url: string; method: string; signal?: AbortSignal | null }): OpenBodyHandle {
    try {
      return this.track(request);
    } catch {
      return UNTRACKED;
    }
  }

  private track(request: {
    url: string;
    method: string;
    signal?: AbortSignal | null;
  }): OpenBodyHandle {
    const name = this.observer ? timingNameOf(request.url) : null;
    // An aborted signal: it is never sent, and the browser never reports it.
    if (name === null || request.signal?.aborted) return UNTRACKED;
    const method = request.method.toUpperCase();
    if (method === 'GET' && this.preloads.delete(name)) return UNTRACKED;
    const record: BodyRecord = {
      url: request.url,
      timingName: name,
      method,
      calledAt: performance.now(),
      headersAt: null,
      read: false,
      response: null,
      stopWatchingAbort: ignore,
      dismissedAt: null,
    };
    const { signal } = request;
    if (signal) {
      const aborted = (): void => {
        this.dismiss(record);
        this.report();
      };
      signal.addEventListener('abort', aborted, { once: true });
      record.stopWatchingAbort = () => signal.removeEventListener('abort', aborted);
    }
    this.records.add(record);
    this.prune();
    return {
      headersArrived: (response) => {
        try {
          this.headersArrived(record, response);
        } catch {
          this.dismiss(record);
        }
      },
      failed: () => this.dismiss(record),
    };
  }

  /** The page showed progress: the quiet bound of every open body starts again. */
  progressed(): void {
    this.expire(); // a body already past its bound stays dropped
    this.progressAt = performance.now();
  }

  /**
   * Say that {@link progressed} will be called from now on, so silence counts.
   * The quiet bound of a body already open starts here. Returns the withdrawal.
   */
  watchProgress(): () => void {
    if (this.progressWatchers++ === 0) this.watchedSince = performance.now();
    let watching = true;
    return () => {
      if (!watching) return;
      watching = false;
      this.progressWatchers--;
    };
  }

  /** The bodies still arriving now. */
  list(): OpenBody[] {
    // A body found open here is announced, so that its end is announced too.
    this.report();
    const now = performance.now();
    return this.openRecords().map(({ url, method, calledAt, headersAt }) => ({
      url,
      method,
      calledAt,
      headersAt,
      openMs: now - headersAt,
      quietMs: this.quietFor(headersAt, now),
    }));
  }

  private openRecords(): Array<BodyRecord & { headersAt: number }> {
    this.expire();
    return [...this.records].filter(
      (r): r is BodyRecord & { headersAt: number } => r.headersAt !== null && r.read
    );
  }

  private quietFor(headersAt: number, now: number): number {
    if (this.progressWatchers === 0) return 0;
    return now - Math.max(headersAt, this.progressAt, this.watchedSince);
  }

  /** Called with the number of open bodies whenever one opened or ended. */
  onChange(listener: (open: number) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private headersArrived(record: BodyRecord, response: Response): void {
    // The end can be reported before the headers reach the page's code.
    if (!this.records.has(record) || record.dismissedAt !== null) return;
    if (isSynthetic(response)) return this.forget(record);
    if (isSubscription(record.method, response)) return this.dismiss(record);
    // A fetch layer of the page below this module may have changed the address.
    if (!response.redirected) record.timingName = timingNameOf(response.url) ?? record.timingName;
    record.headersAt = performance.now();
    record.response = new WeakRef(response);
    // The page starts to read right after this call returns. The timer keeps
    // the response alive until then; afterwards only the page does.
    setTimeout(() => {
      if (response.bodyUsed) record.read = true;
      this.report();
    }, 0);
    this.recheck ??= setInterval(() => this.report(), RECHECK_MS);
  }

  /**
   * Of the calls for this name that had begun by `startTime`, the nearest to it is the
   * one that ended; of two at the same instant, the one already dismissed.
   */
  private ended(name: string, startTime: number): void {
    let match: BodyRecord | null = null;
    let nearest = Infinity;
    for (const record of this.records) {
      if (record.timingName !== name) continue;
      const waited = startTime - record.calledAt;
      if (waited > MAX_START_DELAY_MS || waited < -CLOCK_SLACK_MS) continue;
      // A call after the start is a retry sent right behind it, unless there is no other.
      const distance = waited >= 0 ? waited : MAX_START_DELAY_MS - waited;
      if (
        distance < nearest ||
        (distance === nearest && record.dismissedAt !== null && match?.dismissedAt === null)
      ) {
        match = record;
        nearest = distance;
      }
    }
    if (match) this.forget(match);
  }

  /**
   * A `<link>` loaded this address. The fetch that takes it over gets no entry of its
   * own, so it ends with this one. Whether a fetch did take it over is not reported:
   * one that did not is then counted until its headers only.
   */
  private preloaded(name: string, startTime: number): void {
    for (const record of this.records) {
      if (record.timingName === name && record.method === 'GET' && record.calledAt >= startTime) {
        return this.forget(record);
      }
    }
    this.preloads.add(name);
    if (this.preloads.size <= MAX_PRELOADS) return;
    for (const oldest of this.preloads) return void this.preloads.delete(oldest);
  }

  private expire(): void {
    const now = performance.now();
    for (const record of this.records) {
      if (record.headersAt === null) continue;
      if (!record.read && record.response?.deref()?.bodyUsed) record.read = true;
      const openMs = now - record.headersAt;
      const quietMs = this.quietFor(record.headersAt, now);
      const over = record.read
        ? quietMs >= this.quietMs || openMs >= this.maxMs
        : openMs >= UNREAD_GRACE_MS;
      if (over) this.dismiss(record);
    }
  }

  /** Stop counting it, and keep it until the browser reports its end. */
  private dismiss(record: BodyRecord): void {
    if (!this.records.has(record) || record.dismissedAt !== null) return;
    record.stopWatchingAbort();
    record.dismissedAt = performance.now();
    record.headersAt = null;
    record.response = null;
    this.prune();
  }

  private forget(record: BodyRecord): void {
    record.stopWatchingAbort();
    this.records.delete(record);
    this.prune();
  }

  /** Forget the dismissed requests whose report can no longer be mistaken. */
  private prune(): void {
    const now = performance.now();
    const watched = new Set<string>();
    for (const record of this.records) {
      if (record.dismissedAt === null) watched.add(record.timingName);
      else if (!watched.has(record.timingName) && now - record.dismissedAt > DISMISSED_KEEP_MS) {
        this.records.delete(record);
      }
    }
  }

  private report(): void {
    const open = this.openRecords();
    if (this.recheck !== null && ![...this.records].some((r) => r.headersAt !== null)) {
      clearInterval(this.recheck);
      this.recheck = null;
    }
    const before = this.reported;
    if (open.length === before.length && open.every((r, i) => r === before[i])) return;
    this.reported = open;
    for (const listener of this.listeners) {
      try {
        listener(open.length);
      } catch {
        // Don't let listener errors break the page's request
      }
    }
  }
}
