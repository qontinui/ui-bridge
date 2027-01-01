/**
 * Network Idle Detector
 *
 * Tracks in-flight network requests and reports idle when no requests have
 * been pending for `debounceMs`. A fetch is pending until its body has arrived,
 * not only its headers (`../network/open-bodies.ts`).
 *
 * Two modes of operation:
 * 1. **Standalone** (default) — patches fetch/XHR directly.
 * 2. **Tracker-driven** — subscribes to a `NetworkRequestTracker` for events,
 *    eliminating redundant fetch/XHR patching when a tracker already exists.
 */

import type {
  NetworkActivitySource,
  IdleSignal,
  NetworkSignalStatus,
  NetworkIdleConfig,
  PendingRequest,
  SignalWaitOptions,
  SignalTransitionCallback,
} from './types';

import { putBackMethods, replaceMethod } from '../core/replace-method';
import type { PutBack } from '../core/replace-method';
import { OpenBodies } from '../network/open-bodies';
import type { OpenBody, OpenBodySource } from '../network/open-bodies';
import { redactRequestUrl } from '../network/redact-request-url';
import { getMethod, getSignal, getUrl } from '../network/tracker';

interface TrackedRequest {
  url: string;
  method: string;
  startedAt: number;
  /** The tracker's own id of the request (tracker-driven mode). */
  sourceId?: string;
}

/** What a page that waited in vain was waiting for. Never a query string. */
export function describePendingRequest(request: PendingRequest): string {
  const name = `${request.method} ${redactRequestUrl(request.url).url}`;
  const seconds = (ms: number): string => `${(ms / 1000).toFixed(1)} s`;
  return request.phase === 'body'
    ? `${name}, body still arriving for ${seconds(request.bodyOpenMs ?? 0)}`
    : `${name}, no response for ${seconds(request.durationMs)}`;
}

export class NetworkIdleDetector implements IdleSignal<NetworkSignalStatus> {
  readonly name = 'network';
  readonly weight: number;

  private pending = new Map<number, TrackedRequest>();
  private nextId = 0;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private _isIdle = true;
  private debounceMs: number;
  private ignorePatterns: RegExp[];
  private trackXHR: boolean;
  private listeners: Array<SignalTransitionCallback<NetworkSignalStatus>> = [];
  private installed = false;

  /** What puts back each method this detector replaced (standalone mode only). */
  private readonly replaced: PutBack[] = [];

  // Tracker-driven mode
  private tracker: NetworkActivitySource | null = null;
  private trackerUnsubscribe: (() => void) | null = null;

  /**
   * The bodies still arriving: the tracker's, or this detector's own in
   * standalone mode. `null` for a tracker that does not know them (an app's
   * own, older one), whose requests then end at their headers.
   */
  private bodies: OpenBodySource | null = null;
  private ownBodies: OpenBodies | null = null;
  private stopWatchingBodies: () => void = () => {};
  private stopReportingProgress: (() => void) | null = null;
  private installedAt: number | undefined;

  // Event callbacks for external consumers (e.g., composite emitting bridge events)
  onRequestStart?: (data: { url: string; method: string; pendingCount: number }) => void;
  onRequestEnd?: (data: {
    url: string;
    method: string;
    status?: number;
    durationMs: number;
    pendingCount: number;
  }) => void;

  constructor(
    config: NetworkIdleConfig & { weight?: number; tracker?: NetworkActivitySource } = {}
  ) {
    this.weight = config.weight ?? 0.9;
    this.debounceMs = config.debounceMs ?? 500;
    this.ignorePatterns = (config.ignorePatterns ?? []).map((p) => new RegExp(p));
    this.trackXHR = config.trackXHR ?? true;
    this.tracker = config.tracker ?? null;
  }

  /**
   * Start watching. All or nothing, as the tracker's own `install`: where the
   * page does not let its fetch or XHR be replaced, this throws with nothing
   * patched, since a detector that called itself installed there would call the
   * page idle.
   */
  install(): void {
    if (this.installed) return;
    // Without a shared tracker this patches the global fetch; in a server
    // runtime (no page) that would observe the server's own calls. Stay
    // uninstalled there, as the DOM signals do.
    if (!this.tracker && typeof document === 'undefined') return;

    if (this.tracker) {
      this.installTrackerSubscription();
    } else {
      try {
        this.installFetchInterceptor();
        if (this.trackXHR && typeof XMLHttpRequest !== 'undefined') {
          this.installXHRInterceptor();
        }
      } catch (error) {
        putBackMethods(this.replaced);
        throw error;
      }
      this.ownBodies = new OpenBodies();
      this.ownBodies.start();
      this.bodies = this.ownBodies;
    }
    this.stopWatchingBodies = this.bodies?.onChange(() => this.bodiesChanged()) ?? (() => {});
    this.installedAt = Date.now();
    this.installed = true;
    // Whatever was already running when this detector was made.
    if (this.pending.size > 0 || this.openBodies().length > 0) this._isIdle = false;
  }

  /**
   * Tell the open bodies that the page shows progress, so a silent one can be
   * given up. Call {@link progressed} on every change of the page from then on.
   */
  watchProgress(): void {
    this.stopReportingProgress ??= this.bodies?.watchProgress() ?? null;
  }

  progressed(): void {
    this.bodies?.progressed();
  }

  destroy(): void {
    if (!this.installed) return;
    this.installed = false;

    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }

    this.pending.clear();
    this.listeners = [];
    this.stopWatchingBodies();
    this.stopReportingProgress?.();
    this.stopReportingProgress = null;
    this.ownBodies?.stop();
    this.ownBodies = null;
    this.bodies = null;

    if (this.trackerUnsubscribe) {
      // Tracker-driven mode: just unsubscribe
      this.trackerUnsubscribe();
      this.trackerUnsubscribe = null;
    } else {
      // Standalone mode: restore patched globals
      putBackMethods(this.replaced);
    }
  }

  isIdle(): boolean {
    return this._isIdle && this.openBodies().length === 0;
  }

  getStatus(): NetworkSignalStatus {
    const now = Date.now();
    const pendingRequests: PendingRequest[] = [];

    for (const tracked of this.pending.values()) {
      pendingRequests.push({
        url: tracked.url,
        method: tracked.method,
        startedAt: tracked.startedAt,
        durationMs: now - tracked.startedAt,
        phase: 'headers',
      });
    }
    const open = this.openBodies();
    for (const body of open) {
      const durationMs = Math.round(performance.now() - body.calledAt);
      pendingRequests.push({
        url: body.url,
        method: body.method,
        startedAt: now - durationMs,
        durationMs,
        phase: 'body',
        bodyOpenMs: Math.round(body.openMs),
      });
    }
    const observedSince = this.tracker?.observedSince ?? this.installedAt;

    return {
      idle: this._isIdle && open.length === 0,
      pendingCount: pendingRequests.length,
      pendingRequests,
      ...(observedSince !== undefined ? { observedSince } : {}),
      timestamp: now,
    };
  }

  async waitForIdle(options?: SignalWaitOptions): Promise<NetworkSignalStatus> {
    const timeout = options?.timeout ?? 30000;
    const minStable = options?.minStableMs ?? 0;

    return new Promise<NetworkSignalStatus>((resolve, reject) => {
      const startTime = Date.now();
      let stableSince: number | null = null;

      const check = () => {
        const status = this.getStatus();

        if (status.idle) {
          if (!stableSince) stableSince = Date.now();
          if (Date.now() - stableSince >= minStable) {
            return resolve(status);
          }
        } else {
          stableSince = null;
        }

        if (Date.now() - startTime > timeout) {
          return reject(
            new Error(
              `Network idle timeout after ${timeout}ms. ` +
                `${status.pendingCount} requests still pending` +
                (status.pendingCount > 0
                  ? `: ${status.pendingRequests.map(describePendingRequest).join('; ')}.`
                  : '.')
            )
          );
        }

        setTimeout(check, 50);
      };

      check();
    });
  }

  onTransition(callback: SignalTransitionCallback<NetworkSignalStatus>): () => void {
    this.listeners.push(callback);
    return () => {
      const idx = this.listeners.indexOf(callback);
      if (idx >= 0) this.listeners.splice(idx, 1);
    };
  }

  // ==========================================================================
  // Private
  // ==========================================================================

  /**
   * Subscribe to a NetworkRequestTracker's events instead of patching
   * fetch/XHR directly. The idle detector only cares about request
   * start/end — not the full request metadata.
   */
  private installTrackerSubscription(): void {
    const tracker = this.tracker!;
    this.bodies = tracker.bodies ?? null;
    for (const { request } of tracker.getInFlight?.() ?? []) {
      if (this.shouldIgnore(request.url)) continue;
      this.pending.set(this.nextId++, {
        url: request.url,
        method: request.method,
        startedAt: request.startedAt,
        sourceId: request.id,
      });
    }
    this.trackerUnsubscribe = tracker.onEvent((event) => {
      const url = event.entry.request.url;
      const method = event.entry.request.method;

      // Apply the same ignore patterns used in standalone mode
      if (this.shouldIgnore(url)) return;

      if (event.type === 'request-start') {
        this.trackRequest(url, method, event.entry.request.id);
      } else {
        // request-complete or request-error
        let matchedId: number | null = null;
        for (const [id, tracked] of this.pending) {
          if (tracked.sourceId === event.entry.request.id) {
            matchedId = id;
            break;
          }
        }

        if (matchedId !== null) {
          const statusCode =
            event.type === 'request-error'
              ? (event.entry.response?.statusCode ?? 0)
              : event.entry.response?.statusCode;
          this.completeRequest(matchedId, statusCode);
        }
      }
    });
  }

  private shouldIgnore(url: string): boolean {
    return this.ignorePatterns.some((re) => re.test(url));
  }

  /** The open bodies this detector waits for. */
  private openBodies(): OpenBody[] {
    return this.bodies?.list().filter((body) => !this.shouldIgnore(body.url)) ?? [];
  }

  private bodiesChanged(): void {
    if (this.openBodies().length > 0) this.becomeBusy();
    // A debounce already running goes on: an ignored body's end must not restart it.
    else if (this.pending.size === 0 && !this._isIdle && !this.idleTimer) this.scheduleIdle();
  }

  private becomeBusy(): void {
    // Cancel any pending idle timer
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }

    // Transition to busy
    if (this._isIdle) {
      this._isIdle = false;
      this.notifyTransition();
    }
  }

  private trackRequest(url: string, method: string, sourceId?: string): number {
    const id = this.nextId++;
    this.pending.set(id, { url, method, startedAt: Date.now(), sourceId });
    this.becomeBusy();

    this.onRequestStart?.({
      url,
      method,
      pendingCount: this.pending.size,
    });

    return id;
  }

  private completeRequest(id: number, status?: number): void {
    const tracked = this.pending.get(id);
    if (!tracked) return;

    this.pending.delete(id);

    this.onRequestEnd?.({
      url: tracked.url,
      method: tracked.method,
      status,
      durationMs: Date.now() - tracked.startedAt,
      pendingCount: this.pending.size,
    });

    if (this.pending.size === 0 && this.openBodies().length === 0) {
      this.scheduleIdle();
    }
  }

  private scheduleIdle(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);

    this.idleTimer = setTimeout(() => {
      this.idleTimer = null;
      if (this.pending.size === 0 && !this._isIdle && this.openBodies().length === 0) {
        this._isIdle = true;
        this.notifyTransition();
      }
    }, this.debounceMs);
  }

  private notifyTransition(): void {
    const status = this.getStatus();
    for (const listener of this.listeners) {
      try {
        listener(this._isIdle, status);
      } catch {
        // Don't let listener errors break the detector
      }
    }
  }

  private installFetchInterceptor(): void {
    const original = globalThis.fetch;
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const self = this;

    const watchedFetch = function (
      input: RequestInfo | URL,
      init?: RequestInit
    ): Promise<Response> {
      const url = getUrl(input);
      const method = getMethod(input, init);

      if (!self.installed || self.shouldIgnore(url)) {
        return original.call(globalThis, input, init);
      }

      const id = self.trackRequest(url, method);
      const body = self.ownBodies?.begin({ url, method, signal: getSignal(input, init) });

      return original.call(globalThis, input, init).then(
        (response) => {
          body?.headersArrived(response);
          self.completeRequest(id, response.status);
          return response;
        },
        (error) => {
          body?.failed();
          self.completeRequest(id, 0);
          throw error;
        }
      );
    };
    this.replaced.push(replaceMethod(globalThis, 'fetch', watchedFetch));
  }

  private installXHRInterceptor(): void {
    const originalOpen = XMLHttpRequest.prototype.open;
    const originalSend = XMLHttpRequest.prototype.send;
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const self = this;

    // Patch open to capture URL and method
    const watchedOpen = function (
      this: XMLHttpRequest,
      method: string,
      url: string | URL,
      async?: boolean,
      username?: string | null,
      password?: string | null
    ) {
      (
        this as XMLHttpRequest & { __uiBridgeMethod?: string; __uiBridgeUrl?: string }
      ).__uiBridgeMethod = method;
      (this as XMLHttpRequest & { __uiBridgeUrl?: string }).__uiBridgeUrl =
        typeof url === 'string' ? url : url.href;
      return originalOpen.call(this, method, url, async ?? true, username, password);
    };
    this.replaced.push(replaceMethod(XMLHttpRequest.prototype, 'open', watchedOpen));

    // Patch send to track the request
    const watchedSend = function (
      this: XMLHttpRequest,
      body?: Document | XMLHttpRequestBodyInit | null
    ) {
      const xhr = this as XMLHttpRequest & {
        __uiBridgeMethod?: string;
        __uiBridgeUrl?: string;
        __uiBridgeTrackId?: number;
      };
      const url = xhr.__uiBridgeUrl || '';
      const method = (xhr.__uiBridgeMethod || 'GET').toUpperCase();

      if (!self.installed || self.shouldIgnore(url)) {
        return originalSend.call(this, body);
      }

      const id = self.trackRequest(url, method);
      xhr.__uiBridgeTrackId = id;

      xhr.addEventListener('loadend', () => {
        self.completeRequest(id, xhr.status);
      });

      return originalSend.call(this, body);
    };
    this.replaced.push(replaceMethod(XMLHttpRequest.prototype, 'send', watchedSend));
  }
}
