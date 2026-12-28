/**
 * The page's error commands (`react/commandHandlers.ts`, the relay transport),
 * answered from the state the capture carries (`./error-state.ts`) in the shapes
 * the HTTP handlers answer.
 */

import {
  CAPTURE_STOPPED,
  isRecording,
  noCapture,
  type InstrumentUnavailable,
} from '../core/instrument-unavailable';
import {
  captureBaselineAnswer,
  compareBaselineAnswer,
  errorReportAnswer,
  errorStateOf,
  healthAnswer,
  listErrorSessions,
  NO_FEEDING_CAPTURE,
  snapshotsAnswer,
  type CaptureErrorState,
  type ErrorReadCapture,
  type TrackedErrorSessions,
} from './error-state';
import { ErrorSessionManager } from './error-session';

const NO_FULL_CAPTURE = 'No full browser event capture is installed';

/** `capture`, if it has the full event API the health and baselines read. */
function fullCapture(capture: object | undefined): ErrorReadCapture | undefined {
  return typeof (capture as Partial<ErrorReadCapture> | undefined)?.getSince === 'function'
    ? (capture as ErrorReadCapture)
    : undefined;
}

/** What the page's error reads remember between calls. */
interface PageErrorReadsState {
  /** The page's baselines. They outlive a provider that replaces the capture. */
  baselines: ErrorSessionManager;
  /**
   * The sessions holding the session this page last started. A provider that
   * replaces the capture leaves it open on the old one, which saw only part of it.
   */
  started: TrackedErrorSessions | null;
  /**
   * Every capture's sessions this page started one on. Like the baselines, the
   * history outlives a provider that replaces the capture.
   */
  history: Set<TrackedErrorSessions>;
}

/**
 * `Symbol.for`, so two copies of this module in one realm (the ESM and CJS
 * builds, or two entry points bundled separately) share baselines and history.
 * Bump the version suffix when the holder's shape or the error fingerprinting
 * changes, so copies from different releases do not adopt each other's state.
 * Callers pass the page's one capture: a second live capture reads as a
 * replaced one.
 */
const PAGE_STATE = Symbol.for('@qontinui/ui-bridge.pageErrorReads.v1');

/** The realm's one {@link PageErrorReadsState}, created on first use. */
function pageState(): PageErrorReadsState {
  const carrier = globalThis as { [PAGE_STATE]?: PageErrorReadsState };
  return (carrier[PAGE_STATE] ??= {
    baselines: new ErrorSessionManager(),
    started: null,
    history: new Set(),
  });
}

/** How many captures' sessions are kept; each holds on to its capture. */
const MAX_HISTORY = 50;

/** The sessions holding an open session, if it is not on `state`'s capture. */
function openElsewhere(state: CaptureErrorState): TrackedErrorSessions | null {
  const { started } = pageState();
  return started && started !== state.sessions && started.manager.getActive() ? started : null;
}

/** The state of `capture`, or the refusal naming what is missing for `subject`. */
function feeding(
  capture: object | undefined,
  subject: string
): { capture: ErrorReadCapture; state: CaptureErrorState } | { refused: InstrumentUnavailable } {
  if (!capture) return { refused: noCapture(subject) };
  const state = errorStateOf(capture);
  if (!state) return { refused: noCapture(subject, NO_FEEDING_CAPTURE) };
  return { capture: capture as ErrorReadCapture, state };
}

export function pageHealthReport(capture: object | undefined, windowMs?: number) {
  const subject = 'its health is UNKNOWN (not healthy)';
  const full = fullCapture(capture);
  if (!full) return noCapture(subject, capture && NO_FULL_CAPTURE);
  return healthAnswer(full, windowMs);
}

const MISSING_LABEL = { success: false, error: 'Missing required "label" field in request body' };

export function pageCaptureBaseline(capture: object | undefined, label?: string) {
  if (!label) return MISSING_LABEL;
  const full = fullCapture(capture);
  if (!full) {
    return noCapture('its baseline errors are UNKNOWN (not zero)', capture && NO_FULL_CAPTURE);
  }
  return captureBaselineAnswer(full, pageState().baselines, label);
}

export function pageCompareBaseline(capture: object | undefined, label?: string) {
  if (!label) return MISSING_LABEL;
  const full = fullCapture(capture);
  const state = full && errorStateOf(full);
  const elsewhere = state ? openElsewhere(state) : null;
  const answer = compareBaselineAnswer(full, pageState().baselines, label, {
    sessions: elsewhere ?? state?.sessions,
    cutOffElsewhere: elsewhere !== null,
    missing: capture && NO_FULL_CAPTURE,
  });
  return answer ?? { success: false, error: `Baseline '${label}' not found` };
}

export function pageErrorSnapshots(capture: object | undefined, limit?: number) {
  const source = feeding(capture, 'its error snapshots are UNKNOWN (not none)');
  if ('refused' in source) return source.refused;
  return snapshotsAnswer(source.capture, source.state.snapshots, limit);
}

export function pageErrorReport(capture: object | undefined) {
  const source = feeding(capture, 'its error report is UNKNOWN (not healthy)');
  if ('refused' in source) return source.refused;
  const elsewhere = openElsewhere(source.state);
  return errorReportAnswer(
    source.capture,
    elsewhere ?? source.state.sessions,
    source.state.snapshots,
    elsewhere !== null
  );
}

export function pageStartErrorSession(capture: object | undefined, label?: string) {
  const subject = 'its errors are UNKNOWN, and an error session cannot be started';
  const source = feeding(capture, subject);
  if ('refused' in source) return source.refused;
  if (!isRecording(source.capture)) return noCapture(subject, CAPTURE_STOPPED);
  openElsewhere(source.state)?.end(true);
  const page = pageState();
  const { history } = page;
  const started = (page.started = source.state.sessions);
  history.add(started);
  if (history.size > MAX_HISTORY) history.delete(history.values().next().value!);
  return { sessionId: started.start(label).id };
}

export function pageEndErrorSession(capture: object | undefined) {
  // Refused before the session is touched: its errors are unmeasured.
  const source = feeding(capture, "the error session's errors are UNKNOWN (not none)");
  if ('refused' in source) return source.refused;
  const elsewhere = openElsewhere(source.state);
  return elsewhere ? elsewhere.end(true) : source.state.sessions.end();
}

export function pageErrorSessions(capture: object | undefined) {
  const subject = "its error sessions' counts are UNKNOWN (not final)";
  const source = feeding(capture, subject);
  if ('refused' in source) return source.refused;
  // The capture's own store too: the other bundle may have started one on it.
  return listErrorSessions(new Set([...pageState().history, source.state.sessions]));
}
