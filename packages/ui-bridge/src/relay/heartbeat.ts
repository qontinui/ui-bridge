/**
 * The relay client's heartbeat loop: `POST {basePath}/heartbeat` on a timer and
 * on every server `ping`, through one throttle, and what the client does with
 * the answer.
 *
 * Pacing (plan
 * 2026-11-08-ui-bridge-relay-client-drops-refused-results-and-heartbeats-silently,
 * D5):
 *
 * - `setInterval` alone cannot hold the cadence — browsers clamp timers in
 *   hidden tabs to ~1 firing per minute — so the beat is ALSO driven by the
 *   server's `ping` events, which arrive as bytes on the open command stream
 *   and are not throttled. Both clocks go through {@link maybeSendHeartbeat},
 *   which collapses them to one cadence and never overlaps an in-flight beat.
 *   The throttle window is the interval narrowed by {@link HEARTBEAT_JITTER_MS}, so
 *   a clock firing a few ms early is not skipped: the steady cadence stays one
 *   beat per interval and the merged ceiling is ⌈60 000 / 9 000⌉ = 7 a minute
 *   at the default 10 s interval.
 * - A 429 or 503 carrying `Retry-After` silences both clocks until it passes,
 *   clamped to {@link HEARTBEAT_MAX_SUPPRESS_MS} so a bogus header cannot
 *   silence a tab for longer.
 * - A refused beat (non-2xx, or no answer at all) is reported through
 *   `onError` once per run of refusals; the next 2xx re-arms the report.
 * - Waiting for a beat's status is bounded at {@link HEARTBEAT_TIMEOUT_FACTOR}
 *   intervals (reported as a beat with no answer), and so, separately, is
 *   reading a 2xx answer's body (reported distinctly: the beat was accepted).
 *   `stop()` aborts and settles an in-flight beat at once; nothing a beat
 *   learns after `stop()` is reported.
 *
 * Recovery from the answer: `tabRegistered: false` says no relay instance
 * holds a stream for this tab; the stream is reopened only after
 * {@link UNREGISTERED_BEFORE_RECONNECT} consecutive such answers (D4), while a
 * stream that really died fails its own read and reconnects through the
 * stream lifecycle regardless. And `ownershipAssigned: false` that its ownership
 * claim was refused (reported once per run; `STREAM_IDENTITY_CHANGED`
 * reopens the stream under the page's current identity).
 */

import { parseRetryAfter } from './result-post';

/** How much earlier than a full interval a beat may start (D5). */
export const HEARTBEAT_JITTER_MS = 1000;
/** The longest a `Retry-After` may silence the heartbeat (D5). */
export const HEARTBEAT_MAX_SUPPRESS_MS = 60_000;
/**
 * Consecutive `tabRegistered: false` answers before the client reopens its
 * stream (D4): one can come from an instance not holding the stream, or a
 * moment-stale presence read, and must not reopen a healthy stream.
 */
export const UNREGISTERED_BEFORE_RECONNECT = 2;
/**
 * A beat's wait for its status, and then for its 2xx body, is each abandoned
 * after this many intervals, so one hung POST cannot hold the loop's in-flight
 * flag (and with it every later beat) forever. Above one interval so a slow
 * answer still lands; a beat hung from t=0 frees the loop at 1.5 intervals, so
 * the next timer tick at 2 intervals beats — inside the relay's default
 * 3-interval active window.
 */
export const HEARTBEAT_TIMEOUT_FACTOR = 1.5;

/** Raised when a beat's status, or its 2xx body, outlives its bound. */
class HeartbeatTimeoutError extends Error {
  constructor(
    readonly timeoutMs: number,
    readonly stage: 'status' | 'body'
  ) {
    super(`heartbeat ${stage} did not arrive within ${timeoutMs} ms`);
    this.name = 'HeartbeatTimeoutError';
  }
}

/** Settles an in-flight beat when the loop stops. */
class HeartbeatStoppedError extends Error {
  constructor() {
    super('heartbeat loop stopped');
    this.name = 'HeartbeatStoppedError';
  }
}

export interface HeartbeatConfig {
  basePath: string;
  heartbeatIntervalMs: number;
  /** The beat's JSON body, built fresh for every beat. */
  buildBody: () => Record<string, unknown>;
  /** The beat's request headers, resolved fresh for every beat. */
  headers: () => Record<string, string>;
  isStopped: () => boolean;
  isOpaqueOrigin: () => boolean;
  /** Close and reopen the command stream. */
  forceReconnect: () => void;
  onError: (message: string, error?: unknown) => void;
}

export interface HeartbeatLoop {
  /** Beat now unless throttled, in flight, or suppressed by `Retry-After`. */
  maybeSendHeartbeat(): void;
  /** Send the boot beat and start the timer. */
  start(): void;
  /** Stop the timer. Idempotent. */
  stop(): void;
}

export function createHeartbeatLoop(config: HeartbeatConfig): HeartbeatLoop {
  const {
    basePath,
    heartbeatIntervalMs,
    buildBody,
    headers,
    isStopped,
    isOpaqueOrigin,
    forceReconnect,
    onError,
  } = config;
  const throttleMs = Math.max(0, heartbeatIntervalMs - HEARTBEAT_JITTER_MS);
  const beatTimeoutMs = Math.round(heartbeatIntervalMs * HEARTBEAT_TIMEOUT_FACTOR);
  /** Aborted by `stop()`: an in-flight beat's POST ends with the loop. */
  const stopController = new AbortController();

  let heartbeatInterval: ReturnType<typeof setInterval> | null = null;
  let lastHeartbeatStartedAt = 0;
  let heartbeatInFlight = false;
  /** No beat from either clock before this epoch ms (a `Retry-After`). */
  let heartbeatSuppressedUntil = 0;
  /** Whether the current run of refused beats has been reported. */
  let refusalReported = false;
  /** Whether the current run of heartbeats has had its ownership claim refused. */
  let ownershipRefused = false;
  /** Consecutive answers that read `tabRegistered: false`. */
  let unregisteredRun = 0;

  const reportRefusal = (detail: string, error?: unknown) => {
    if (refusalReported || isStopped()) return;
    refusalReported = true;
    onError(
      `[UIBridge] Relay refused this tab's heartbeat (${detail}); ` +
        'the tab may age out of the relay until a beat is accepted.',
      error
    );
  };

  /** Whether the current run of 2xx answers whose body never arrived has been reported. */
  let slowBodyReported = false;

  /** Act on a 2xx answer's payload: the stream and ownership recovery hints. */
  const applyRecovery = (data: unknown) => {
    const root = data as { data?: unknown } | null;
    const payload = (root?.data ?? root) as {
      tabRegistered?: unknown;
      ownershipAssigned?: unknown;
      ownerChangeRejected?: unknown;
    } | null;
    // Recovery: the server reports whether any relay instance holds a
    // stream for our tabId. If not on UNREGISTERED_BEFORE_RECONNECT answers
    // in a row (e.g. a silent stream drop), force a full reconnect. A `true`
    // or an omitted field (an older server, or an unreadable bus) resets
    // the count.
    if (payload?.tabRegistered === false) {
      unregisteredRun++;
      if (unregisteredRun >= UNREGISTERED_BEFORE_RECONNECT) {
        unregisteredRun = 0;
        forceReconnect();
      }
    } else {
      unregisteredRun = 0;
    }
    // A refused ownership claim leaves this tab unregistered, and a
    // scoped caller cannot reach an unregistered tab. Report it once
    // per run of refusals rather than failing silently on every beat.
    // `STREAM_IDENTITY_CHANGED` says the stream this page holds is
    // bound to an identity the page no longer has (a re-login):
    // reopening it under the current one is the fix.
    if (payload?.ownershipAssigned === false) {
      const reason =
        typeof payload.ownerChangeRejected === 'string' ? payload.ownerChangeRejected : 'unknown';
      if (reason === 'STREAM_IDENTITY_CHANGED') forceReconnect();
      if (!ownershipRefused && !isStopped()) {
        ownershipRefused = true;
        onError(
          `[UIBridge] Relay refused this tab's ownership claim (${reason}); ` +
            'scoped callers cannot reach the tab until it registers under the authenticated user.'
        );
      }
    } else {
      ownershipRefused = false;
    }
  };

  const sendHeartbeat = async () => {
    if (heartbeatInFlight || isOpaqueOrigin()) return;
    heartbeatInFlight = true;
    lastHeartbeatStartedAt = Date.now();
    // This beat's abort (its bound expiring, or the loop stopping), and the
    // promise `stop()` rejects so the beat settles at once.
    const attempt = new AbortController();
    let settleOnStop: (e: unknown) => void = () => {};
    const stoppedWhileInFlight = new Promise<never>((_, reject) => {
      settleOnStop = reject;
    });
    stoppedWhileInFlight.catch(() => {}); // only ever observed through a race
    const onStop = () => {
      settleOnStop(new HeartbeatStoppedError());
      attempt.abort();
    };
    stopController.signal.addEventListener('abort', onStop, { once: true });

    /** `p`, raced against its own bound and against `stop()`. */
    const bounded = async <T>(p: Promise<T>, stage: 'status' | 'body'): Promise<T> => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const expired = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          // Settle first, so the race reads the bound — not the abort it causes.
          reject(new HeartbeatTimeoutError(beatTimeoutMs, stage));
          attempt.abort();
        }, beatTimeoutMs);
      });
      expired.catch(() => {}); // only ever observed through the race
      try {
        return await Promise.race([p, expired, stoppedWhileInFlight]);
      } finally {
        clearTimeout(timer);
      }
    };

    try {
      let resp: Response;
      try {
        resp = await bounded(
          fetch(`${basePath}/heartbeat`, {
            method: 'POST',
            headers: headers(),
            body: JSON.stringify(buildBody()),
            signal: attempt.signal,
          }),
          'status'
        );
      } catch (e) {
        if (isStopped()) return;
        reportRefusal(
          e instanceof HeartbeatTimeoutError ? `no answer within ${e.timeoutMs} ms` : 'no answer',
          e
        );
        return;
      }
      if (isStopped()) return;
      if (resp.ok) {
        // Accepted: the status bound has ended. Its body carries only
        // recovery hints, read under a bound of its own.
        refusalReported = false;
        let data: unknown;
        try {
          data = await bounded(resp.json() as Promise<unknown>, 'body');
        } catch (e) {
          if (isStopped()) return;
          if (e instanceof HeartbeatTimeoutError && !slowBodyReported) {
            slowBodyReported = true;
            onError(
              `[UIBridge] Relay accepted this tab's heartbeat but its answer body did not arrive within ${e.timeoutMs} ms; ` +
                'its recovery hints were skipped.'
            );
          }
          return; // an older server's body carries no recovery payload
        }
        if (isStopped()) return;
        slowBodyReported = false;
        applyRecovery(data);
        return;
      }
      const status = typeof resp.status === 'number' ? resp.status : 0;
      let suppressedFor: number | null = null;
      if (status === 429 || status === 503) {
        const wait = parseRetryAfter(resp.headers?.get?.('Retry-After'), Date.now());
        if (wait !== null) {
          suppressedFor = Math.min(wait, HEARTBEAT_MAX_SUPPRESS_MS);
          heartbeatSuppressedUntil = Date.now() + suppressedFor;
        }
      }
      reportRefusal(
        suppressedFor === null
          ? `HTTP ${status}`
          : `HTTP ${status}, pausing beats for ${suppressedFor} ms per Retry-After`
      );
    } finally {
      stopController.signal.removeEventListener('abort', onStop);
      heartbeatInFlight = false;
    }
  };

  const maybeSendHeartbeat = () => {
    if (isStopped()) return;
    const now = Date.now();
    if (now < heartbeatSuppressedUntil) return;
    if (now - lastHeartbeatStartedAt < throttleMs) return;
    void sendHeartbeat();
  };

  return {
    maybeSendHeartbeat,
    start() {
      void sendHeartbeat();
      heartbeatInterval = setInterval(() => maybeSendHeartbeat(), heartbeatIntervalMs);
    },
    stop() {
      stopController.abort();
      if (heartbeatInterval) {
        clearInterval(heartbeatInterval);
        heartbeatInterval = null;
      }
    },
  };
}
