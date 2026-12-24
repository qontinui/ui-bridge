/**
 * The answer for a read whose instrument is not running (no browser capture,
 * no idle detector, no render log). A default such as `{ errors: [] }`, `{ events: [] }` or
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
  | 'RENDER_LOG_UNAVAILABLE';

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
