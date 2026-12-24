/**
 * Network Capture Sub-module
 *
 * Wraps window.fetch to emit events on failure only (4xx/5xx, network error,
 * timeout, CORS, abort). Coexists with other fetch wrappers (e.g., DevDebugLogger)
 * by chaining rather than replacing.
 */

import type { NetworkCapturedEvent, AnyCapturedEvent } from '../browser-capture-types';
import { replaceMethod } from '../../core/replace-method';
import { recordObservedReport, statusReportKey } from '../observed-reports';

type Emit = (event: AnyCapturedEvent) => void;

interface NetworkOptions {
  ignorePatterns?: string[];
  /** Also skip a request whose URL this predicate matches (exact matching, e.g. the relay's own endpoints). */
  ignore?: (url: string) => boolean;
}

const DEFAULT_IGNORE = ['/api/dev-debug/', '/api/ui-bridge/', 'localhost:9876'];

/**
 * Marks a fetch this capture wrapped (`true`), so a nested install can tell.
 * A cross-bundle contract: a runner bundle and an npm provider of different
 * versions read each other's marker, so it stays the boolean `true` it has
 * always been. It is set while the capture records and deleted on uninstall,
 * and read per call.
 */
const WRAPPED_BY_NETWORK_CAPTURE = Symbol.for('qontinui.ui-bridge.network-capture');

/** Is `fn` a network capture's patch that is still recording? */
function isRecordingCapture(fn: unknown): boolean {
  return (fn as Record<symbol, unknown> | null)?.[WRAPPED_BY_NETWORK_CAPTURE] === true;
}

export function installNetworkCapture(emit: Emit, options?: NetworkOptions): () => void {
  if (typeof window === 'undefined' || typeof window.fetch !== 'function') {
    return () => {};
  }

  const originalFetch = window.fetch;
  // One capture per document is assumed. When this install wraps another
  // network capture's patch that is still recording, that inner one records
  // the observed report for each failure; recording it again would let one
  // failure absorb two resource-status events. Decided per call: an inner
  // capture uninstalled under this one stops recording, and this one then
  // records the report instead.
  const recordsReports = () => !isRecordingCapture(originalFetch);
  const ignorePatterns = options?.ignorePatterns ?? DEFAULT_IGNORE;

  const ignore = options?.ignore;

  function shouldIgnore(url: string): boolean {
    return ignorePatterns.some((p) => url.includes(p)) || ignore?.(url) === true;
  }

  function getMethod(input: RequestInfo | URL, init?: RequestInit): string {
    if (init?.method) return init.method.toUpperCase();
    if (input instanceof Request) return input.method.toUpperCase();
    return 'GET';
  }

  function getUrl(input: RequestInfo | URL): string {
    if (typeof input === 'string') return input;
    if (input instanceof URL) return input.href;
    if (input instanceof Request) return input.url;
    return String(input);
  }

  function toAbsoluteUrl(url: string): string {
    try {
      // Against the document base (`<base href>`), as fetch itself resolves.
      return new URL(url, document.baseURI || window.location.href).href;
    } catch {
      return url;
    }
  }

  // A pass-through once uninstalled (see the cleanup below); dropped then, so
  // a patch left under another wrapper keeps no reference to its buffer.
  let sink: Emit | null = emit;
  /** Read through a call, so a narrowing taken before an await cannot stand in for it. */
  const isRecording = () => sink !== null;
  const patchedFetch = async function patchedFetch(
    input: RequestInfo | URL,
    init?: RequestInit
  ): Promise<Response> {
    const rawUrl = getUrl(input);
    if (!sink || shouldIgnore(rawUrl)) {
      return originalFetch.call(window, input, init);
    }
    // Recorded absolute, the same form as a Resource Timing entry's URL.
    const requestUrl = toAbsoluteUrl(rawUrl);

    const method = getMethod(input, init);
    const start = performance.now();

    try {
      const response = await originalFetch.call(window, input, init);
      const durationMs = Math.round(performance.now() - start);

      if (response.status >= 400) {
        // Reported here, so resource-status does not report it again.
        // An uninstall that landed while this fetch was in flight ends this
        // capture's recording, the report included: the capture over it (if
        // any) now reads this patch as not recording, and records it instead.
        if (isRecording() && recordsReports())
          recordObservedReport(statusReportKey(requestUrl, response.status));
        const event: NetworkCapturedEvent = {
          type: 'network',
          timestamp: Date.now(),
          url: typeof window !== 'undefined' ? window.location.href : '',
          method,
          requestUrl,
          status: response.status,
          statusText: response.statusText,
          durationMs,
          kind: 'http-error',
        };
        sink?.(event);
      }

      return response;
    } catch (err) {
      const durationMs = Math.round(performance.now() - start);
      const errorMessage = err instanceof Error ? err.message : String(err);

      let kind: NetworkCapturedEvent['kind'] = 'network-error';
      if (err instanceof DOMException && err.name === 'AbortError') {
        kind = 'abort';
      } else if (errorMessage.includes('CORS') || errorMessage.includes('cross-origin')) {
        kind = 'cors';
      } else if (errorMessage.includes('timeout') || errorMessage.includes('timed out')) {
        kind = 'timeout';
      }

      const event: NetworkCapturedEvent = {
        type: 'network',
        timestamp: Date.now(),
        url: typeof window !== 'undefined' ? window.location.href : '',
        method,
        requestUrl,
        durationMs,
        kind,
        errorMessage,
      };
      sink?.(event);

      throw err;
    }
  };

  (patchedFetch as unknown as Record<symbol, unknown>)[WRAPPED_BY_NETWORK_CAPTURE] = true;
  replaceMethod(window, 'fetch', patchedFetch);

  // Restore the original only while `window.fetch` still holds OUR patch: a
  // wrapper installed on top of it since is left in place, and this patch
  // underneath it keeps forwarding without recording (no longer marked, so a
  // later capture does not take it for a recording one).
  return () => {
    sink = null;
    delete (patchedFetch as unknown as Record<symbol, unknown>)[WRAPPED_BY_NETWORK_CAPTURE];
    if (window.fetch === patchedFetch) window.fetch = originalFetch;
  };
}
