/**
 * The error reads both transports answer: snapshots, error sessions, health and
 * the composite report. The HTTP handlers (`server/handlers.ts`) and the page's
 * own commands (`./page-error-reads.ts`) build their answers here, so the two
 * cannot disagree on a shape or on when a read is UNKNOWN.
 *
 * The page keeps its snapshot buffer and session manager ON the capture instance
 * ({@link attachErrorSnapshots}), not in a module map: the injected bundle and an
 * app's bundle are two module instances, and a module map in one is invisible to
 * the other.
 */

import { queryByNonRoleOrRole } from '../core/interactive';
import {
  CAPTURE_STOPPED,
  fromCapture,
  isRecording,
  noCapture,
  type InstrumentUnavailable,
} from '../core/instrument-unavailable';
import { isContentRedacted, readScrubbedText } from '../core/redaction';
import type { AnyCapturedEvent, BrowserEventType } from './browser-capture-types';
import type { DetectedErrorOverlay } from './captures/framework-overlays';
import { filterBySeverity } from './error-severity';
import {
  ErrorSessionManager,
  type BaselineComparison,
  type ErrorSession,
  type ErrorSessionSummary,
} from './error-session';
import {
  ErrorSnapshotBuffer,
  type ErrorSnapshot,
  type ErrorSnapshotAction,
  type ErrorSnapshotPageState,
} from './error-snapshot';
import { computeHealthReport, type HealthReport } from './health-score';

/** What these reads need of a capture: the full event API. */
export interface ErrorReadCapture {
  getSince(ts: number): AnyCapturedEvent[];
  getRecent(n?: number): AnyCapturedEvent[];
  getByType(type: BrowserEventType): AnyCapturedEvent[];
  getFrameworkOverlays?(): DetectedErrorOverlay[];
  subscribe?(cb: (event: AnyCapturedEvent) => void): () => void;
}

/** What is missing when a capture feeds no error sessions and snapshots. */
export const NO_FEEDING_CAPTURE =
  'No browser capture feeding error sessions and snapshots is installed';

/** Whether a command's answer is the UNKNOWN refusal rather than its data. */
export function isUnavailable(answer: unknown): answer is InstrumentUnavailable {
  return (
    typeof answer === 'object' &&
    answer !== null &&
    (answer as { success?: unknown }).success === false
  );
}

// ---------------------------------------------------------------------------
// Page state
// ---------------------------------------------------------------------------

/** The page as it is now, as an error snapshot carries it. */
export function errorPageState(registry: {
  getAllElements(): readonly unknown[];
}): ErrorSnapshotPageState {
  // Extract visible error text from elements with alert roles or error classes
  const visibleErrors: string[] = [];
  if (typeof document !== 'undefined') {
    // `role="alert"` by ARIA's token rule (`role="Alert"` too), not an
    // exact `[role="alert"]` match.
    const errorElements = queryByNonRoleOrRole(
      document,
      '.error, .toast-error, .error-message, [data-error]',
      ['alert']
    );
    errorElements.forEach((el) => {
      const htmlEl = el as HTMLElement;
      // §4.6: an error/alert element inside a redaction boundary must not
      // leak its text through the error-snapshot sweep.
      if (isContentRedacted(htmlEl)) return;
      // maxLen goes through readScrubbedText so the cut is code-point-safe
      // (a raw .slice here could split an emoji and break the JSON response).
      const text = readScrubbedText(htmlEl, undefined, { maxLen: 200 });
      if (text) visibleErrors.push(text);
    });
  }
  return {
    url: typeof window !== 'undefined' ? window.location.href : '',
    title: typeof document !== 'undefined' ? document.title : '',
    elementCount: registry.getAllElements().length,
    visibleErrors,
  };
}

// ---------------------------------------------------------------------------
// Error sessions
// ---------------------------------------------------------------------------

/**
 * An {@link ErrorSessionManager} over one capture that also knows whether the
 * capture stopped at any time during a session, so that the session's counts do
 * not cover all of it, even where the capture has been installed again.
 */
export class TrackedErrorSessions {
  readonly manager = new ErrorSessionManager();
  /** The capture's stop count at each session's start, and at its end. */
  private readonly spans = new Map<string, { from: number; to?: number }>();

  constructor(private readonly capture: object | null) {}

  private stops(): number {
    return (this.capture as { stopCount?: number } | null)?.stopCount ?? 0;
  }

  private seal(id: string, cutOffElsewhere = false): void {
    const span = this.spans.get(id);
    if (!span) return;
    // A capture that is stopped now, and does not count its stops, or is no
    // longer the page's, still marks the session: -1 equals no count.
    span.to = !cutOffElsewhere && isRecording(this.capture) ? this.stops() : -1;
  }

  cutOff(id: string): boolean {
    const span = this.spans.get(id);
    return span !== undefined && (span.to ?? this.stops()) !== span.from;
  }

  start(label?: string): ErrorSession {
    const previous = this.manager.getActive();
    if (previous) this.seal(previous.id);
    const session = this.manager.startSession(label);
    this.spans.set(session.id, { from: this.stops() });
    return session;
  }

  /**
   * End the active session: its summary (`null` with none active), marked
   * `recording: false` where a stop cut it off, or UNKNOWN where it was cut off
   * and counted nothing. `cutOffElsewhere` says the session's capture is no
   * longer the page's, so it can never make up what it missed.
   */
  end(
    cutOffElsewhere = false
  ): (ErrorSessionSummary & { recording?: false }) | null | InstrumentUnavailable {
    const active = this.manager.getActive()?.getSummary();
    const partial =
      active !== undefined &&
      (cutOffElsewhere || this.cutOff(active.id) || !isRecording(this.capture));
    if (partial && active.totalEventCount === 0) {
      // Refused before a stopped capture's session is touched. One that is
      // recording again can never make up what it missed, so it is ended.
      if (cutOffElsewhere || isRecording(this.capture)) {
        this.seal(active.id, cutOffElsewhere);
        this.manager.endSession();
      }
      return noCapture("the error session's errors are UNKNOWN (not none)", CAPTURE_STOPPED);
    }
    if (active) this.seal(active.id, cutOffElsewhere);
    const summary = this.manager.endSession();
    if (!summary || !partial) return summary;
    return { ...summary, recording: false };
  }

  /** As {@link listErrorSessions}, over this capture's sessions alone. */
  list(): ErrorSessionSummary[] | InstrumentUnavailable {
    return listErrorSessions([this]);
  }

  /** Every session, and those of them whose counts cover all their time. */
  tally(): { total: number; complete: ErrorSessionSummary[] } {
    const sessions = this.manager.getSessions();
    const stoppedNow = !isRecording(this.capture);
    const complete = sessions.filter(
      (session) => !this.cutOff(session.id) && !(stoppedNow && session.endedAt === undefined)
    );
    return { total: sessions.length, complete };
  }
}

/**
 * The sessions of `holders` whose counts cover all their time. A session that a
 * stop cut off is left out, as is one still open on a capture that is stopped
 * now. Where nothing is left to list, it is UNKNOWN.
 */
export function listErrorSessions(
  holders: Iterable<TrackedErrorSessions>
): ErrorSessionSummary[] | InstrumentUnavailable {
  let total = 0;
  const complete: ErrorSessionSummary[] = [];
  for (const holder of holders) {
    const tally = holder.tally();
    total += tally.total;
    complete.push(...tally.complete);
  }
  if (complete.length === 0 && total > 0) {
    return noCapture("its error sessions' counts are UNKNOWN (not final)", CAPTURE_STOPPED);
  }
  return complete;
}

// ---------------------------------------------------------------------------
// Health and report
// ---------------------------------------------------------------------------

/** The capture's health, where any visible framework error overlay means broken. */
export function computePageHealth(capture: ErrorReadCapture, windowMs?: number): HealthReport {
  const report = computeHealthReport(capture, { windowMs });
  const overlays = capture.getFrameworkOverlays?.() ?? [];
  if (overlays.length > 0) {
    report.status = 'broken';
    report.score = Math.min(report.score, 10);
    const overlayNames = overlays.map((o) => o.framework).join(', ');
    report.summary = `Broken: ${overlayNames} error overlay visible. ${report.summary}`;
  }
  return report;
}

/** Whether the health saw an error, or anything else that makes it not `healthy`. */
function holdsErrors({ status, breakdown }: HealthReport): boolean {
  return status !== 'healthy' || breakdown.crashes + breakdown.errors > 0;
}

/**
 * The health of a read that holds errors. A stopped capture's is never
 * `healthy`: nobody has watched the page since, and `healthy` would read as "no
 * errors". `recording: false` on the answer says the rest.
 */
function heldHealth(capture: object, health: HealthReport): HealthReport {
  if (isRecording(capture) || health.status !== 'healthy') return health;
  return {
    ...health,
    status: 'degraded',
    score: Math.min(health.score, 90),
    summary:
      'Degraded: the capture has stopped recording, and it holds errors from before it stopped',
  };
}

/**
 * The health read. A stopped capture that holds errors in the window is served,
 * marked; one that holds none there is UNKNOWN.
 */
export function healthAnswer(capture: ErrorReadCapture, windowMs?: number) {
  const report = computePageHealth(capture, windowMs);
  return fromCapture(
    capture,
    'its health is UNKNOWN (not healthy)',
    holdsErrors(report) ? [report] : [],
    heldHealth(capture, report)
  );
}

/** The error snapshots read over `buffer`, which `capture` feeds. */
export function snapshotsAnswer(capture: object, buffer: ErrorSnapshotBuffer, limit = 10) {
  const snapshots = buffer.getRecent(limit);
  return fromCapture(capture, 'its error snapshots are UNKNOWN (not none)', snapshots, {
    snapshots,
    count: snapshots.length,
  });
}

/** The composite error report. */
export interface ErrorReport {
  health: HealthReport;
  recentErrors: AnyCapturedEvent[];
  activeSession: (ErrorSessionSummary & { recording?: false }) | null;
  snapshots: ErrorSnapshot[];
}

/**
 * The composite report: health, the last 30 s of errors, the active session and
 * the newest snapshots. A stopped capture that holds any error, snapshot
 * included, is served and marked. An active session that a stop cut off is
 * marked, and one that shows nothing for its trouble makes the report UNKNOWN:
 * it would read as "no errors". `cutOffElsewhere` as in
 * {@link TrackedErrorSessions.end}.
 */
export function errorReportAnswer(
  capture: ErrorReadCapture,
  sessions: TrackedErrorSessions,
  buffer: ErrorSnapshotBuffer,
  cutOffElsewhere = false
): ErrorReport | (ErrorReport & { recording: false }) | InstrumentUnavailable {
  const subject = 'its error report is UNKNOWN (not healthy)';
  const health = computePageHealth(capture);
  const recentErrors = filterBySeverity(capture.getSince(Date.now() - 30_000), 'error');
  let activeSession: ErrorReport['activeSession'] =
    sessions.manager.getActive()?.getSummary() ?? null;
  if (activeSession && (cutOffElsewhere || sessions.cutOff(activeSession.id))) {
    if (activeSession.totalEventCount === 0) return noCapture(subject, CAPTURE_STOPPED);
    activeSession = { ...activeSession, recording: false };
  }
  const snapshots = buffer.getRecent(5);
  const sessionErrors = activeSession
    ? activeSession.bySeverity.crash + activeSession.bySeverity.error
    : 0;
  const held =
    holdsErrors(health) || recentErrors.length > 0 || snapshots.length > 0 || sessionErrors > 0;
  return fromCapture(capture, subject, held ? [health] : [], {
    health: held ? heldHealth(capture, health) : health,
    recentErrors,
    activeSession,
    snapshots,
  });
}

// ---------------------------------------------------------------------------
// Baselines
// ---------------------------------------------------------------------------

/** Store the capture's errors as the baseline `label`, unless it has stopped. */
export function captureBaselineAnswer(
  capture: ErrorReadCapture,
  baselines: ErrorSessionManager,
  label: string
): { label: string; capturedAt: number; fingerprintCount: number } | InstrumentUnavailable {
  // No baseline is stored: an unmeasured one would make every later error new.
  if (!isRecording(capture)) {
    return noCapture('its baseline errors are UNKNOWN (not zero)', CAPTURE_STOPPED);
  }
  const baseline = baselines.captureBaseline(label, capture);
  return { label, capturedAt: baseline.capturedAt, fingerprintCount: baseline.fingerprints.size };
}

/**
 * Compare the active session, or with none the capture's recent errors, against
 * the baseline `label`; `null` when there is no such baseline. `missing` names
 * what is not installed when there is no `capture` to compare with.
 * `cutOffElsewhere` as in {@link TrackedErrorSessions.end}.
 */
export function compareBaselineAnswer(
  capture: ErrorReadCapture | undefined,
  baselines: ErrorSessionManager,
  label: string,
  {
    sessions,
    cutOffElsewhere = false,
    missing,
  }: { sessions?: TrackedErrorSessions; cutOffElsewhere?: boolean; missing?: string } = {}
): BaselineComparison | null | InstrumentUnavailable {
  const subject = 'its current errors are UNKNOWN (not zero)';
  // The answer is a count, and one that stopped growing is no current count.
  if (capture && !isRecording(capture)) return noCapture(subject, CAPTURE_STOPPED);
  const baseline = baselines.getBaseline(label);
  if (!baseline) return null;
  if (!capture) return noCapture(subject, missing);
  const active = sessions?.manager.getActive();
  if (sessions && active) {
    if (cutOffElsewhere || sessions.cutOff(active.id)) {
      return noCapture("the error session's errors are UNKNOWN (not zero)", CAPTURE_STOPPED);
    }
    return active.compareToBaseline(baseline);
  }
  return baselines.compareToBaseline(label, capture);
}

// ---------------------------------------------------------------------------
// The page's state on the capture
// ---------------------------------------------------------------------------

/** What a capture carries for the page's error reads. */
export interface CaptureErrorState {
  snapshots: ErrorSnapshotBuffer;
  sessions: TrackedErrorSessions;
  /** Stop feeding, and remove the state from the capture. Idempotent. */
  detach(): void;
}

/** `Symbol.for`, so two copies of this module in one realm agree on it. */
const ERROR_STATE = Symbol.for('@qontinui/ui-bridge.captureErrorState');

type Carrier = { [ERROR_STATE]?: CaptureErrorState };

/** The state {@link attachErrorSnapshots} put on `capture`, if any. */
export function errorStateOf(capture: object): CaptureErrorState | undefined {
  return (capture as Carrier)[ERROR_STATE];
}

export interface AttachErrorSnapshotsOptions {
  /** The registry whose elements a snapshot counts, read at each error. */
  getRegistry: () => { getAllElements(): readonly unknown[] };
  /** As {@link ErrorSnapshotBuffer}: `undefined` when nothing records actions. */
  getRecentActions: () => ErrorSnapshotAction[] | undefined;
  /** Snapshots a retired capture took, for this one's buffer to start with. */
  carriedSnapshots?: readonly ErrorSnapshot[];
}

/**
 * Feed an error snapshot buffer and an error session manager from `capture` and
 * hold both on it. The subscription outlives `uninstall()` and reinstall. Returns
 * the detach, for when the instance is discarded. A second call on the same
 * capture changes nothing; a capture without `subscribe` gets no state, and its
 * reads answer UNKNOWN.
 */
export function attachErrorSnapshots(
  capture: object,
  { getRegistry, getRecentActions, carriedSnapshots }: AttachErrorSnapshotsOptions
): () => void {
  const existing = errorStateOf(capture);
  if (existing) return existing.detach;
  const feed = capture as Pick<ErrorReadCapture, 'subscribe'>;
  if (typeof feed.subscribe !== 'function') return () => {};

  const snapshots = new ErrorSnapshotBuffer({
    capturePageState: () => errorPageState(getRegistry()),
    getRecentActions,
  });
  if (carriedSnapshots) snapshots.adopt(carriedSnapshots);
  const sessions = new TrackedErrorSessions(capture);
  const unsubscribe = feed.subscribe((event) => {
    sessions.manager.recordEvent(event);
    snapshots.processEvent(event);
  });
  const state: CaptureErrorState = {
    snapshots,
    sessions,
    detach: () => {
      unsubscribe();
      if (errorStateOf(capture) === state) delete (capture as Carrier)[ERROR_STATE];
    },
  };
  Object.defineProperty(capture, ERROR_STATE, { value: state, configurable: true });
  return state.detach;
}
