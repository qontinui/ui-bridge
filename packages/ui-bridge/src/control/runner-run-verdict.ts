/**
 * The verdict of a run of the RUNNER's unified workflow engine.
 *
 * The SDK server's `runWorkflow` / `getWorkflowStatus` handlers (here and in
 * `@qontinui/ui-bridge-server`) proxy to that engine; this SDK's own engine
 * (`control/workflow-engine.ts`) does not answer those routes. The runner's
 * payload reports no per-step verdicts there, so the fold is over ONE
 * run-level verdict, read in this order — a contradiction in the payload is
 * settled before its own `outcome` is believed:
 *
 * 1. a run the runner reports `failed` / `error`, or a boolean
 *    `success: false` (whatever its `status`), is `failed`;
 * 2. a run still `running` / `pending` / `in_progress` is
 *    `unknown(not_reported)` — its verdict is not in yet;
 * 3. a run `cancelled` / `canceled` / `stopped` is `failed` if its own `outcome` says so,
 *    else `unknown(not_attempted_by_policy)` — a stopped run did not
 *    establish the workflow, whatever it reports;
 * 4. an explicit three-state `outcome` (with its `code` when `unknown`) —
 *    but `passed` only from a run whose status maps to `completed`
 *    (`runnerRunStatus`): a pass reported by a queued, paused or status-less
 *    run is not a verdict yet, so it reads `unknown(not_reported)`;
 * 5. anything else — a `completed` status that carries no verdict — is
 *    `unknown(not_reported)`, never a pass.
 */

import { foldOutcomes, type FoldedOutcome } from '../observation/outcome';
import { isUnknownCode } from '../observation/observation';
import type { WorkflowRunStatus } from './types';

/**
 * The runner's run statuses, mapped onto `WorkflowRunStatus`. `complete` and
 * `completed`, `success` all mean the run finished — which says nothing about
 * whether it passed: that is `runnerRunVerdict`'s to read, and a finished run
 * with no explicit `outcome` is still `unknown(not_reported)`.
 */
const RUNNER_RUN_STATUS: Record<string, WorkflowRunStatus> = {
  in_progress: 'running',
  running: 'running',
  pending: 'pending',
  queued: 'pending',
  complete: 'completed',
  completed: 'completed',
  success: 'completed',
  failed: 'failed',
  error: 'failed',
  cancelled: 'cancelled',
  stopped: 'cancelled',
  canceled: 'cancelled',
};

/** The runner's run status as a `WorkflowRunStatus`; an unrecognised one is `pending`. */
export function runnerRunStatus(status: unknown): WorkflowRunStatus {
  return (typeof status === 'string' && RUNNER_RUN_STATUS[status]) || 'pending';
}

/** The fields of a runner run payload the verdict is read from. */
export interface RunnerRunPayload {
  outcome?: unknown;
  code?: unknown;
  status?: unknown;
  success?: unknown;
}

export function runnerRunVerdict(data: RunnerRunPayload): FoldedOutcome {
  if (data.status === 'failed' || data.status === 'error' || data.success === false) {
    return foldOutcomes([{ outcome: 'failed' }]);
  }
  if (data.status === 'running' || data.status === 'pending' || data.status === 'in_progress') {
    return foldOutcomes([{ outcome: 'unknown', code: 'not_reported' }]);
  }
  const reported = data.outcome;
  if (runnerRunStatus(data.status) === 'cancelled') {
    return foldOutcomes([
      reported === 'failed'
        ? { outcome: 'failed' }
        : { outcome: 'unknown', code: 'not_attempted_by_policy' },
    ]);
  }
  if (reported === 'failed') return foldOutcomes([{ outcome: 'failed' }]);
  if (reported === 'passed') {
    return runnerRunStatus(data.status) === 'completed'
      ? foldOutcomes([{ outcome: 'passed' }])
      : foldOutcomes([{ outcome: 'unknown', code: 'not_reported' }]);
  }
  if (reported === 'unknown') {
    return foldOutcomes([
      { outcome: 'unknown', code: isUnknownCode(data.code) ? data.code : 'not_reported' },
    ]);
  }
  return foldOutcomes([{ outcome: 'unknown', code: 'not_reported' }]);
}

/**
 * The verdict of a runner run that has only STARTED — the answer of a
 * `runWorkflow` start route: `failed` if the start answer already says it
 * failed (`runnerRunVerdict`), else the verdict of a running run,
 * `unknown(not_reported)` — never a pass taken from a start payload, whatever
 * `outcome` or `status` it carries. A status poll uses `runnerRunVerdict`.
 */
export function startedRunVerdict(data: RunnerRunPayload): FoldedOutcome {
  const reported = runnerRunVerdict(data);
  return reported.outcome === 'failed' ? reported : runnerRunVerdict({ status: 'running' });
}
