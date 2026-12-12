/**
 * How a workflow run is answered as a COMMAND — over the relay/IPC seam
 * (`react/commandHandlers.ts`) and the servers' WebSocket `executeWorkflow`.
 *
 * Those transports read a command as failed only from a boolean `success`,
 * and a `WorkflowRunResponse` carries no `success`: its verdict is the
 * three-state `outcome`. So the verdict is mapped onto the command envelope
 * here, once: only an `outcome` of `'passed'` is a successful command. A
 * `failed` run, and an `unknown` one (nothing checked, still running,
 * cancelled, never run), are `success: false`, with `error` the run's own or
 * one naming the outcome and its `unknownCodes`. A value that carries no
 * `outcome` at all is not a run that showed anything held, so it is not a
 * successful command either. An unknown never renders as a pass.
 */

import type { WorkflowRunResponse } from './types';

/** The command-level reading of a run: whether it succeeded, and why not. */
export interface WorkflowCommandVerdict {
  success: boolean;
  error?: string;
}

/** Read a workflow run (or whatever a handler answered for one) as a command. */
export function workflowCommandVerdict(run: unknown): WorkflowCommandVerdict {
  if (typeof run !== 'object' || run === null) {
    return { success: false, error: 'workflow run answered no run' };
  }
  const verdict = run as Partial<WorkflowRunResponse>;
  if (typeof verdict.outcome !== 'string') {
    return { success: false, error: verdict.error ?? 'workflow run reported no outcome' };
  }
  if (verdict.outcome === 'passed') return { success: true };
  const codes = verdict.unknownCodes?.length ? ` (${verdict.unknownCodes.join(', ')})` : '';
  return {
    success: false,
    error: verdict.error ?? `workflow outcome ${verdict.outcome}${codes}`,
  };
}

/**
 * The run with its command verdict laid over it (`success`, and `error` when
 * it did not succeed) — the relay/IPC answer for `runWorkflow` and
 * `getWorkflowStatus`. A non-object is wrapped as a failed command.
 */
export function workflowCommandAnswer(run: unknown): Record<string, unknown> {
  const verdict = workflowCommandVerdict(run);
  const body = typeof run === 'object' && run !== null ? run : {};
  return verdict.success
    ? { ...body, success: true }
    : { ...body, success: false, error: verdict.error };
}

/**
 * How long a WebSocket `executeWorkflow` waits for a run's final verdict by
 * default, how often it polls for it, and the longest wait a CLIENT may ask
 * for. The wait is counted from before the run is started (`startedAt`), so
 * the start's own latency is inside it, and the default stays under the
 * bundled client's default answer wait (30 s = this default + its 5 s grace):
 * with neither side configured the server answers before the client gives up,
 * unless a single start or status read outlasts the grace. A server configured with a
 * longer `timeoutMs` needs its clients to pass a matching `timeoutMs`; a
 * client that still gives up first keeps the run id the server announced in
 * its `workflowStarted` message.
 */
export const DEFAULT_WORKFLOW_VERDICT_TIMEOUT_MS = 25_000;
export const DEFAULT_WORKFLOW_VERDICT_POLL_MS = 500;
export const DEFAULT_WORKFLOW_VERDICT_MAX_TIMEOUT_MS = 600_000;
/**
 * The least time the FIRST status poll gets to answer, however little of the
 * wait is left (the start itself may have used it all up). Kept BELOW the
 * bundled client's 5 s answer grace, so a server whose start used up the wait
 * — overrunning it by less than the grace minus this floor (about 1 s, less
 * network transit) — still answers before that client gives up. A longer
 * overrun reaches a client that has already given up, which still holds the
 * run id from the server's `workflowStarted` message.
 */
export const DEFAULT_WORKFLOW_VERDICT_FIRST_POLL_MS = 4_000;

/** Options for {@link awaitWorkflowVerdict}. */
export interface AwaitWorkflowVerdictOptions {
  /** Longest wait for a terminal status, in ms. */
  timeoutMs?: number;
  /** Interval between status polls, in ms. */
  pollIntervalMs?: number;
  /**
   * The least time the first status poll gets to answer
   * (`DEFAULT_WORKFLOW_VERDICT_FIRST_POLL_MS`, 4 s, when unset).
   */
  firstPollTimeoutMs?: number;
  /**
   * The ceiling on a wait a client asks for (`resolveWorkflowVerdictWait`);
   * `DEFAULT_WORKFLOW_VERDICT_MAX_TIMEOUT_MS` (10 min) when unset.
   */
  maxTimeoutMs?: number;
  /** Called with the run's id once the run has started, before the first poll. */
  onStarted?: (runId: string) => void;
  /**
   * When the wait began (epoch ms) — taken BEFORE the run was started, so the
   * start's latency counts against `timeoutMs`. Defaults to now.
   */
  startedAt?: number;
  /**
   * Abandons the wait (e.g. the client disconnected): polling stops, and the
   * run is answered `unknown(not_reported)` unless it already reads failed.
   */
  signal?: AbortSignal;
}

/**
 * The wait options for one `executeWorkflow`: the server's own, with the
 * client's requested `timeoutMs` applied only when it is a finite number
 * `>= 0`, clamped to `maxTimeoutMs`. Anything else (a string, `NaN`, a
 * negative) is ignored, so a client cannot make the server poll forever.
 */
export function resolveWorkflowVerdictWait(
  requested: unknown,
  options: AwaitWorkflowVerdictOptions = {}
): AwaitWorkflowVerdictOptions {
  if (typeof requested !== 'number' || !Number.isFinite(requested) || requested < 0) {
    return { ...options };
  }
  const max = options.maxTimeoutMs ?? DEFAULT_WORKFLOW_VERDICT_MAX_TIMEOUT_MS;
  return { ...options, timeoutMs: Math.min(requested, max) };
}

/** A handler's answer for a run: the `APIResponse` shape, reduced. */
export interface WorkflowRunAnswer {
  success: boolean;
  data?: WorkflowRunResponse;
  error?: string;
}

const TERMINAL_RUN_STATUSES: ReadonlySet<string> = new Set(['completed', 'failed', 'cancelled']);

/** The run as one whose verdict has not come in: `failed` stays, else `unknown(not_reported)`. */
function notReported(run: WorkflowRunResponse): WorkflowRunResponse {
  if (run.outcome === 'failed') return run;
  return {
    ...run,
    outcome: 'unknown',
    unknownCodes: [...(run.unknownCodes ?? []).filter((c) => c !== 'not_reported'), 'not_reported'],
  };
}

/** Resolves `null` after `ms`, or as soon as `signal` aborts; the cleanup cancels both. */
function expiry(ms: number, signal?: AbortSignal): { done: Promise<null>; cancel: () => void } {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  const done = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), Math.max(ms, 0));
    if (signal) {
      onAbort = () => resolve(null);
      signal.addEventListener('abort', onAbort, { once: true });
    }
  });
  return {
    done,
    cancel: () => {
      clearTimeout(timer);
      if (signal && onAbort) signal.removeEventListener('abort', onAbort);
    },
  };
}

/**
 * A run's status reader. It may be a user-supplied (`Partial`) handler, so a
 * `null` / `undefined` answer is tolerated and read as a poll that did not
 * answer.
 */
export type WorkflowStatusReader = (runId: string) => Promise<WorkflowRunAnswer | null | undefined>;

/** The sentinel `pollWithin` races a status read against: no reader can return it. */
const POLL_EXPIRED: unique symbol = Symbol('poll expired');

/** `getStatus(runId)`, or `null` when it has not answered within `ms` (or the wait is abandoned). */
async function pollWithin(
  getStatus: WorkflowStatusReader,
  runId: string,
  ms: number,
  signal?: AbortSignal
): Promise<WorkflowRunAnswer | null> {
  const expired = expiry(ms, signal);
  // A status reader that throws — or answers nothing at all — is a poll that
  // did not answer, not a crash of the whole command nor the end of the wait:
  // it reads as `{ success: false }` and the wait goes on.
  const answered = Promise.resolve()
    .then(() => getStatus(runId))
    .then(
      (answer): WorkflowRunAnswer =>
        answer ?? { success: false, error: 'the status reader answered nothing' }
    )
    .catch(
      (error: unknown): WorkflowRunAnswer => ({
        success: false,
        error: error instanceof Error ? error.message : String(error),
      })
    );
  try {
    const polled = await Promise.race([
      answered,
      expired.done.then((): typeof POLL_EXPIRED => POLL_EXPIRED),
    ]);
    return polled === POLL_EXPIRED ? null : polled;
  } finally {
    expired.cancel();
  }
}

/**
 * Run a workflow to its FINAL verdict and answer it as a command — the
 * WebSocket `executeWorkflow` of both servers.
 *
 * The servers' `runWorkflow` is a START route: its answer is the run as it
 * started, `failed` or `unknown(not_reported)`, never `passed`. Read as a
 * command that would fail every run that started, so this waits: a start
 * answer that already FAILED is answered at once; otherwise `getStatus(runId)`
 * is polled — at least once, even when the start answer already reads a
 * terminal status — until the run reads `failed` or its `status` is terminal
 * (`completed` / `failed` / `cancelled`), or `timeoutMs` passes. Each poll is
 * raced against the time left, so a hung status read cannot stretch the wait.
 * The final run is then read by {@link workflowCommandVerdict}: only `passed`
 * succeeds.
 *
 * Whatever the answer, `data` is the run, and a failed answer's `error` names
 * the outcome, its codes and the run id (`[run <id>]`) — so a caller never
 * loses the run it started. A run with no id cannot be followed: it is
 * answered at once as `unknown(not_reported)` (unless it failed), its error
 * naming no id. A run still not terminal at the deadline is
 * `unknown(not_reported)` (`failed` if it already reads failed).
 */
export async function awaitWorkflowVerdict(
  start: WorkflowRunAnswer,
  getStatus: WorkflowStatusReader | undefined,
  options: AwaitWorkflowVerdictOptions = {}
): Promise<WorkflowRunAnswer> {
  if (!start.success || typeof start.data !== 'object' || start.data === null) {
    return {
      success: false,
      ...(start.data ? { data: start.data } : {}),
      error: start.error ?? 'workflow run answered no run',
    };
  }
  let run = start.data;
  const runId = typeof run.runId === 'string' ? run.runId : '';
  const settle = (final: WorkflowRunResponse, why?: string): WorkflowRunAnswer => {
    const verdict = workflowCommandVerdict(final);
    if (verdict.success) return { success: true, data: final };
    const reason = why ? `${why}: ${verdict.error}` : verdict.error;
    return { success: false, data: final, error: runId ? `${reason} [run ${runId}]` : reason };
  };

  if (run.outcome === 'failed') return settle(run);
  if (!runId) return settle(notReported(run), 'the run has no id to follow it by');
  // A start answer that already reads a terminal status carries its own
  // verdict: it is the fallback when the run cannot be followed, or when no
  // poll answers in time (or every poll errors), rather than a not-reported run.
  // Once any poll has answered with a run, that newer reading wins: a start
  // that read terminal followed by polls reading `running` is not a pass.
  const startRun = run;
  let observed = false;
  const fallback = (why: string): WorkflowRunAnswer =>
    !observed && TERMINAL_RUN_STATUSES.has(startRun.status)
      ? settle(startRun)
      : settle(notReported(run), why);
  if (!getStatus) return fallback('the run cannot be followed to its verdict');

  options.onStarted?.(runId);
  const { signal } = options;
  const abandoned = (): WorkflowRunAnswer =>
    settle(notReported(run), 'the wait was abandoned (the client went away)');
  const timeoutMs = options.timeoutMs ?? DEFAULT_WORKFLOW_VERDICT_TIMEOUT_MS;
  const pollMs = options.pollIntervalMs ?? DEFAULT_WORKFLOW_VERDICT_POLL_MS;
  const firstPollMs = options.firstPollTimeoutMs ?? DEFAULT_WORKFLOW_VERDICT_FIRST_POLL_MS;
  const deadline = (options.startedAt ?? Date.now()) + timeoutMs;
  let first = true;
  do {
    if (signal?.aborted) return abandoned();
    const left = Math.max(deadline - Date.now(), 0);
    const pause = expiry(Math.min(pollMs, left), signal);
    await pause.done;
    pause.cancel();
    if (signal?.aborted) return abandoned();
    // The first poll always gets at least `firstPollMs` to answer.
    const budget = Math.max(deadline - Date.now(), first ? firstPollMs : 0);
    first = false;
    const polled = await pollWithin(getStatus, runId, budget, signal);
    if (signal?.aborted) return abandoned();
    if (!polled) break;
    if (!polled.success || !polled.data) continue;
    observed = true;
    run = { ...polled.data, runId: polled.data.runId || runId };
    if (run.outcome === 'failed' || TERMINAL_RUN_STATUSES.has(run.status)) return settle(run);
  } while (Date.now() < deadline);

  return fallback(`the run reported no final verdict within ${timeoutMs}ms`);
}
