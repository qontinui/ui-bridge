/**
 * The answer for a read whose instrument is not running (no browser capture,
 * no idle detector, no render log, no metrics collector). A default such as `{ errors: [] }`, `{ events: [] }` or
 * `{ healthy: true }` would report a measurement nobody made, so the read
 * answers UNKNOWN as the failure envelope callers already branch on.
 *
 * Zero-dependency on purpose: the in-page command handlers
 * (`react/commandHandlers.ts`, the relay transport) and the direct HTTP
 * transport (`server/handlers.ts`, which lifts it through
 * `liftInnerFailure`) build the SAME inner failure, so the two transports
 * cannot disagree on it, and the server never imports from `react/`.
 *
 * The message LEADS with the code (`CAPTURE_UNAVAILABLE: …`): a relayed failed
 * result reaches the server's `rejectCommand` as its message alone, so the
 * prefix is how `server/relay-handlers.ts` `instrumentUnavailableCode` still
 * recognises it and answers `UB-OBS-PRODUCER-NOT-RUN`.
 */

export type InstrumentUnavailableCode =
  | 'CAPTURE_UNAVAILABLE'
  | 'IDLE_DETECTOR_UNAVAILABLE'
  | 'RENDER_LOG_UNAVAILABLE'
  | 'METRICS_UNAVAILABLE'
  | 'CHANGE_BUFFER_UNAVAILABLE';

/** An inner failed result naming the instrument that never ran. */
export interface InstrumentUnavailable {
  success: false;
  error: string;
  failureDetails: { errorCode: InstrumentUnavailableCode; message: string; timestamp: number };
  timestamp: number;
}

export function createInstrumentUnavailable(
  errorCode: InstrumentUnavailableCode,
  detail: string
): InstrumentUnavailable {
  const timestamp = Date.now();
  const message = `${errorCode}: ${detail}`;
  return {
    success: false,
    error: message,
    failureDetails: { errorCode, message, timestamp },
    timestamp,
  };
}

/** What is missing when nothing more specific is said: no browser capture at all. */
export const NO_BROWSER_CAPTURE = 'No browser capture is installed in this page';

/**
 * A capture read with no capture to read. `subject` names what is therefore
 * UNKNOWN (`"its browser events are UNKNOWN (not none)"`); `missing` names
 * what is not installed, for an arm whose condition is narrower than "no
 * capture at all" (a legacy console-only capture lacks the full event API).
 */
export function noCapture(
  subject: string,
  missing: string = NO_BROWSER_CAPTURE
): InstrumentUnavailable {
  return createInstrumentUnavailable('CAPTURE_UNAVAILABLE', `${missing}, so ${subject}`);
}

/** What is missing when the page's capture is there, but was uninstalled. */
export const CAPTURE_STOPPED = "This page's browser capture has stopped recording";

/**
 * Whether a capture is there and still records. One that was uninstalled, when
 * its provider unmounted for instance, keeps what it recorded, and that is
 * evidence. That it holds nothing is not: since then nothing was watching. A
 * capture that does not say (an older build's, or a duck-typed one) counts as
 * recording.
 */
export function isRecording(capture: object | null | undefined): boolean {
  return capture != null && (capture as { isInstalled?: unknown }).isInstalled !== false;
}

/**
 * Tell the page's console that an instrument could not be installed. As `info`:
 * a capture that does record takes the page's errors and warnings, and what the
 * SDK says about itself must not read as one of them. Best-effort, because
 * nothing that reports may take the host app down.
 */
export function noteUnavailable(message: string, cause: unknown): void {
  try {
    console.info(`[ui-bridge] ${message}`, cause);
  } catch {
    // A page without a usable console has nobody to tell.
  }
}

/**
 * A render log command with no render log to serve it (the app has the
 * `renderLog` feature off, or the handlers' registry supplies none).
 * `consequence` says what is therefore unknown or was not done.
 */
export function noRenderLog(
  consequence: string = 'its entries are UNKNOWN (not none)'
): InstrumentUnavailable {
  return createInstrumentUnavailable(
    'RENDER_LOG_UNAVAILABLE',
    `No render log is running in this page, so ${consequence}`
  );
}

/**
 * An action history or metrics read with no metrics collector to serve it (the
 * app has the `debug` feature off, or the handlers were given none).
 * `consequence` says what is therefore unknown.
 */
export function noMetrics(consequence: string): InstrumentUnavailable {
  return createInstrumentUnavailable(
    'METRICS_UNAVAILABLE',
    `No metrics collector is running in this page, so ${consequence}`
  );
}

/** A change read while no change buffer records: what changed is unknown. */
export function noChangeBuffer(): InstrumentUnavailable {
  return createInstrumentUnavailable(
    'CHANGE_BUFFER_UNAVAILABLE',
    'The change buffer is not enabled, so its changes are UNKNOWN (not none); ' +
      'POST /ai/change-buffer/enable starts it'
  );
}

/**
 * The answer of a read over a capture. One that has stopped still serves what it
 * recorded (the errors that led to a crash, say, which unmounts the provider with
 * the app), marked `recording: false`. Where it holds nothing of what was asked
 * for, the answer is UNKNOWN. Both transports answer through this.
 */
export function fromCapture<T extends object>(
  capture: object,
  subject: string,
  found: readonly unknown[],
  answer: T
): T | (T & { recording: false }) | InstrumentUnavailable {
  if (isRecording(capture)) return answer;
  return found.length > 0 ? { ...answer, recording: false } : noCapture(subject, CAPTURE_STOPPED);
}
