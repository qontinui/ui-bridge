/**
 * The wait after an action, read and run in one place for every door that
 * runs one: plan `2026-12-13-game-bridge-followups-residue`, Phase 2 (D2).
 *
 * An element action (`ControlActionRequest`) and a component action
 * (`ComponentActionRequest`) both take `waitAfter`, `waitAfterTimeout` and
 * `waitAfterMinStable`. Once the action has succeeded, the door waits until
 * what `waitAfter` names is idle, and the answer carries `idleWaitMs`. Before
 * this module only the element path read those fields, inline in the
 * executor, so a component action (a scene's `camera.set` or `time.resume`)
 * had no wait, and its caller had to send a second request to get one.
 *
 * Two readers and one wait:
 *   - {@link readWaitAfter} reads the fields without a detector. The batch
 *     reader sizes a batch's planned wait with it (`./control-batch.ts`).
 *   - {@link waitAfterRefusal} is what a door calls before the action runs. It
 *     refuses, naming the field, a wait the door cannot run as sent: the shape
 *     is one no wait reads (checked first, as the element path's table checks
 *     it, so every door answers a malformed `waitAfter` alike); the door has no
 *     idle detector; a signal is one the detector does not have; an indicator
 *     is not a CSS selector; a modifier is not a finite number at or above 0;
 *     or, at a wire door, `waitAfterTimeout` is past the wire's bound.
 *   - {@link waitAfterAction} is the wait itself. A wait that does not settle
 *     is not a failure: the action succeeded, and the wait ran. Its answer is
 *     the same success as a wait that settled, with `idleWaitMs` saying how
 *     long the wait took and `idleWaitOutcome` how it ended
 *     ({@link IdleWaitOutcome}): `settled`; `timed_out` when the request's own
 *     `waitAfterTimeout` ran out; `target_gone` when it ended early because its
 *     target went away (a signal unregistered after the check and before the
 *     wait began, or a scene's signal disposed when the scene unmounts);
 *     `detector_disposed` when the detector was destroyed under it; and
 *     `budget_exhausted` when the door's deadline cut it short. The outcome is
 *     read off the detector and the clock, never off an error's message. An
 *     `'idle'` or array wait also stops counting a signal unregistered while it
 *     runs; a single-signal wait runs on, on the signal itself.
 *
 * The wire doors (the server's routes and the React relay) bound the wait two
 * ways. They refuse a `waitAfterTimeout` past `MAX_ACTION_WAIT_TIMEOUT_MS`
 * (`{ maxTimeoutMs }`, `./action-wait.ts`), and they record when the request
 * arrived and pass `waitAfterDeadline` (arrival plus that bound) to the
 * executor, which caps the wait at what is left of it when the wait starts.
 * So the bound holds per request on those doors: a slow action, or a long
 * `waitOptions` wait for the target, leaves this wait less time, down to none
 * (`idleWaitMs: 0`, `budget_exhausted`), and the runner's command is answered
 * inside its budget. A batch's steps share one deadline: its arrival plus the
 * bound that door applies to the batch (`./control-batch.ts`). The executor
 * called in-process gets no deadline: an in-process caller keeps any finite
 * timeout, as it does for `waitOptions`. `@qontinui/ui-bridge-server`'s routes
 * pass no deadline either: they hand the fields to the host's executor, the
 * same recorded gap as their `waitOptions` (`./action-wait.ts`).
 *
 * `waitAfter` asks for a wait when it is anything but `undefined` or `null`.
 * The two modifiers never ask on their own (`./request-field-handling.ts`), so
 * they are read only beside a `waitAfter` that asks, and `undefined` or `null`
 * leaves their defaults.
 */

import { buildActionFailureDetails } from '../diagnostics';
import type { CompositeIdleDetector } from '../idle/composite-idle';
import {
  isWaitAfterShape,
  requestFieldAsks,
  waitAfterShapeRefusal,
} from './request-field-handling';
import type { ComponentActionResponse, ControlActionRequest, IdleWaitOutcome } from './types';
import { waitAfterTargetRefusal } from './wait-after-targets';

/** How long a wait after an action lasts when the request sends no `waitAfterTimeout`. */
export const DEFAULT_WAIT_AFTER_TIMEOUT_MS = 10000;

/** How long idle must hold when the request sends no `waitAfterMinStable`. */
export const DEFAULT_WAIT_AFTER_MIN_STABLE_MS = 300;

/** What a `waitAfter` names: `'idle'`, signal names, or an indicator. */
export type WaitAfterTarget = NonNullable<ControlActionRequest['waitAfter']>;

/** The request fields that shape the wait after an action. */
export type WaitAfterField = 'waitAfter' | 'waitAfterTimeout' | 'waitAfterMinStable';

/** A request refused for its wait: the field to name, and why. */
export interface WaitAfterRefusal {
  readonly field: WaitAfterField;
  readonly message: string;
}

/** The wait a request asks for, its modifiers resolved. */
export interface WaitAfterSpec {
  readonly target: WaitAfterTarget;
  readonly timeoutMs: number;
  readonly minStableMs: number;
}

/** A request's wait, read: none, the wait it asks for, or refused. */
export type WaitAfterReading =
  | { readonly ok: true; readonly wait: WaitAfterSpec | undefined }
  | { readonly ok: false; readonly refusal: WaitAfterRefusal };

/** A wire door's bound on the wait. See the module comment. */
export interface WaitAfterLimits {
  readonly maxTimeoutMs?: number;
}

/** Why a door that otherwise waits has no idle detector. */
export interface DetectorLoadFailure {
  readonly reason: string;
  /** The page itself rules a detector out, so a retry fails the same way. */
  readonly onThisPage?: true;
}

/** A request field, read from any value: a non-object request carries none. */
function requestField(request: unknown, field: WaitAfterField): unknown {
  return request !== null && typeof request === 'object' ? Reflect.get(request, field) : undefined;
}

/** A modifier's value as a refusal names it. */
function describeModifier(value: unknown): string {
  if (typeof value === 'number') return String(value);
  if (Array.isArray(value)) return 'an array';
  if (typeof value === 'string') return 'a string';
  if (typeof value === 'object') return 'an object';
  return typeof value;
}

/**
 * A modifier read: its default when absent (`undefined` or `null`), the value
 * when it is a finite number at or above 0, otherwise a refusal naming it.
 */
function readModifier(
  request: unknown,
  field: 'waitAfterTimeout' | 'waitAfterMinStable',
  fallback: number
): number | WaitAfterRefusal {
  const value = requestField(request, field);
  if (value === undefined || value === null) return fallback;
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) return value;
  return {
    field,
    message: `The request field '${field}' must be a finite number of milliseconds at or above 0 (found ${describeModifier(value)}). Send one, or leave it out for the default of ${fallback} ms.`,
  };
}

/**
 * Read a request's wait without a detector: no wait, the wait it asks for with
 * its modifiers resolved, or the refusal of a value no door waits on. With
 * `limits.maxTimeoutMs`, a `waitAfterTimeout` above it is refused too.
 */
export function readWaitAfter(request: unknown, limits: WaitAfterLimits = {}): WaitAfterReading {
  const waitAfter = requestField(request, 'waitAfter');
  if (!requestFieldAsks('value', waitAfter)) return { ok: true, wait: undefined };
  if (!isWaitAfterShape(waitAfter)) {
    return {
      ok: false,
      refusal: { field: 'waitAfter', message: waitAfterShapeRefusal(waitAfter) },
    };
  }
  const timeoutMs = readModifier(request, 'waitAfterTimeout', DEFAULT_WAIT_AFTER_TIMEOUT_MS);
  if (typeof timeoutMs !== 'number') return { ok: false, refusal: timeoutMs };
  const minStableMs = readModifier(request, 'waitAfterMinStable', DEFAULT_WAIT_AFTER_MIN_STABLE_MS);
  if (typeof minStableMs !== 'number') return { ok: false, refusal: minStableMs };
  const { maxTimeoutMs } = limits;
  const explicit = requestField(request, 'waitAfterTimeout');
  if (maxTimeoutMs !== undefined && typeof explicit === 'number' && explicit > maxTimeoutMs) {
    return {
      ok: false,
      refusal: {
        field: 'waitAfterTimeout',
        message: `The request field 'waitAfterTimeout' must be at most ${maxTimeoutMs} ms on this door (found ${explicit}): a longer wait would outlast the command that carries it. Send a shorter timeout.`,
      },
    };
  }
  return { ok: true, wait: { target: waitAfter, timeoutMs, minStableMs } };
}

/**
 * Why `request`'s wait cannot run on a door holding `detector`, or `undefined`
 * when it can, or when the request asks for no wait. A door calls it before the
 * action runs: the wait itself treats every failure as non-fatal, so
 * a wait refused only afterwards would answer success with no wait. A door
 * whose detector failed to load passes why as `detectorLoadFailure`, so the
 * refusal names the failure instead of telling the caller the door never waits,
 * and advises a retry only where one can help.
 */
export function waitAfterRefusal(
  request: unknown,
  detector: CompositeIdleDetector | null | undefined,
  limits: WaitAfterLimits = {},
  detectorLoadFailure?: DetectorLoadFailure
): WaitAfterRefusal | undefined {
  const waitAfter = requestField(request, 'waitAfter');
  if (!requestFieldAsks('value', waitAfter)) return undefined;
  if (!isWaitAfterShape(waitAfter)) {
    return { field: 'waitAfter', message: waitAfterShapeRefusal(waitAfter) };
  }
  if (detector == null) {
    return {
      field: 'waitAfter',
      message:
        detectorLoadFailure === undefined
          ? "This door cannot honour the request field 'waitAfter' (it has no idle detector to wait with). Send the request without it."
          : detectorLoadFailure.onThisPage
            ? `This door cannot honour the request field 'waitAfter' on this page: ${detectorLoadFailure.reason}. Send the request without it.`
            : `This door cannot honour the request field 'waitAfter' now: its idle detector failed to load (${detectorLoadFailure.reason}). Retry the request, or send it without 'waitAfter'.`,
    };
  }
  const target = waitAfterTargetRefusal(waitAfter, () => detector.getSignalNames());
  if (target !== undefined) return { field: 'waitAfter', message: target };
  const reading = readWaitAfter(request, limits);
  return reading.ok ? undefined : reading.refusal;
}

/**
 * The detector a wait after an action runs on: the three waits it may call, and
 * `isDestroyed`, which is optional because a duck-typed detector, or a
 * `CompositeIdleDetector` from another installed copy of this package, may not
 * have it (`classifyWaitEnd` reads its absence as not destroyed).
 */
export type WaitAfterDetector = Pick<
  CompositeIdleDetector,
  'waitForIdle' | 'waitForSignal' | 'waitFor'
> &
  Partial<Pick<CompositeIdleDetector, 'isDestroyed'>>;

/** How a wait after an action went: how long it took, and how it ended. */
export interface WaitAfterResult {
  readonly idleWaitMs: number;
  readonly outcome: IdleWaitOutcome;
}

/**
 * Wait for idle after an action, as `waitAfter` names it, and answer how long
 * the wait took (`idleWaitMs`) and how it ended (`outcome`).
 *
 * `deadline` is the door's `waitAfterDeadline`, a `performance.now()` time:
 * the wait runs for `min(timeout, deadline - now)`, and not at all when that is
 * at or below 0 (`idleWaitMs: 0`, `budget_exhausted`). Without one it runs for
 * `timeout`.
 *
 * The outcome is decided without reading the wait's error, whose message is
 * untyped prose, in this order: the wait resolved (`settled`) — checked
 * first, so a wait that resolved and whose detector was torn down before this
 * continuation ran still answers `settled`; the wait failed and the detector
 * was destroyed (`detector_disposed`); it failed once its
 * effective timeout had passed (`timed_out` when that was the request's own
 * timeout, `budget_exhausted` when the deadline shortened it); it failed
 * sooner (`target_gone`). "Once its effective timeout had passed" allows the
 * clocks' slack ({@link TIMEOUT_CLOCK_SLACK_MS}), so a wait sent with
 * `waitAfterTimeout: 0` that ends at once, or one that fails inside the last
 * millisecond before its timeout, is `timed_out` (or `budget_exhausted`),
 * never `target_gone`: within that slack a target that went away cannot be
 * told from a timeout that ran out.
 */
export async function waitAfterAction(
  detector: WaitAfterDetector,
  waitAfter: WaitAfterTarget,
  timeout: number,
  minStableMs: number,
  deadline?: number
): Promise<WaitAfterResult> {
  const idleWaitStart = performance.now();
  const remaining = deadline === undefined ? Infinity : deadline - idleWaitStart;
  const capped = remaining < timeout;
  if (capped && remaining <= 0) return { idleWaitMs: 0, outcome: 'budget_exhausted' };
  const effective = capped ? remaining : timeout;
  let settled: boolean;
  try {
    const options = { timeout: effective, minStableMs };
    if (waitAfter === 'idle') {
      await detector.waitForIdle(options);
    } else if (typeof waitAfter === 'string') {
      await detector.waitForSignal(waitAfter, options);
    } else if (Array.isArray(waitAfter)) {
      await detector.waitFor(waitAfter, options);
    } else {
      // An indicator: a CSS selector to disappear.
      await detector.waitFor([waitAfter], options);
    }
    settled = true;
  } catch {
    // A failed wait is non-fatal: the action itself succeeded. A target refused
    // as sent never gets here, since `waitAfterRefusal` ran before the action.
    settled = false;
  }
  const idleWaitMs = performance.now() - idleWaitStart;
  return { idleWaitMs, outcome: classifyWaitEnd(detector, settled, idleWaitMs, effective, capped) };
}

/**
 * The clocks' slack when a wait's timeout is compared with its measured length:
 * a detector times a wait in whole `Date.now()` milliseconds, this module in
 * `performance.now()`, so a wait that ran its timeout out can measure up to a
 * millisecond short of it here.
 */
const TIMEOUT_CLOCK_SLACK_MS = 1;

/**
 * How a wait ended — see {@link waitAfterAction} for the order. `settled` is
 * read before `isDestroyed`: a wait that resolved is settled even when its
 * detector was destroyed before this ran. A failure at or
 * past `effectiveTimeoutMs - TIMEOUT_CLOCK_SLACK_MS` is the timeout's, so an
 * immediate end under a 0 ms timeout, or an early end inside the slack, is
 * `timed_out` / `budget_exhausted` rather than `target_gone`.
 *
 * A detector without `isDestroyed` (a duck-typed stand-in, or a
 * `CompositeIdleDetector` from another installed copy of this package that
 * predates the method) is read as not destroyed: the action has already
 * succeeded, so classifying how its wait ended must not throw.
 */
function classifyWaitEnd(
  detector: WaitAfterDetector,
  settled: boolean,
  idleWaitMs: number,
  effectiveTimeoutMs: number,
  capped: boolean
): IdleWaitOutcome {
  if (settled) return 'settled';
  if (detector.isDestroyed?.() === true) return 'detector_disposed';
  if (idleWaitMs >= effectiveTimeoutMs - TIMEOUT_CLOCK_SLACK_MS) {
    return capped ? 'budget_exhausted' : 'timed_out';
  }
  return 'target_gone';
}

/**
 * A component action's answer to a request refused for its wait, in the
 * executor's own refusal shape, so a wire door that refuses before it calls
 * the executor answers as the executor would. `startTime` is the door's
 * `performance.now()` when the request arrived.
 */
export function componentWaitAfterRefusalResponse(
  componentId: string,
  request: unknown,
  refusal: WaitAfterRefusal,
  startTime: number
): ComponentActionResponse {
  const action =
    request !== null && typeof request === 'object' ? Reflect.get(request, 'action') : undefined;
  const requestId =
    request !== null && typeof request === 'object' ? Reflect.get(request, 'requestId') : undefined;
  return {
    success: false,
    error: refusal.message,
    failureDetails: buildActionFailureDetails('UB-VALIDATION-ERROR', refusal.message, {
      elementId: componentId,
      context: { action, fields: [refusal.field] },
      durationMs: performance.now() - startTime,
    }),
    durationMs: performance.now() - startTime,
    timestamp: Date.now(),
    requestId: typeof requestId === 'string' ? requestId : undefined,
  };
}
