/**
 * `awaitWorkflowVerdict` and `resolveWorkflowVerdictWait` — the wait the
 * servers' WebSocket `executeWorkflow` puts between a run's start and its
 * answer (plan 2026-11-07-an-sdk-contract-never-counts-a-skipped-check-as-passed,
 * Phase 2, review round 6).
 */

import { describe, it, expect, vi } from 'vitest';
import {
  awaitWorkflowVerdict,
  resolveWorkflowVerdictWait,
  DEFAULT_WORKFLOW_VERDICT_FIRST_POLL_MS,
  type WorkflowRunAnswer,
} from '../workflow-command-answer';
import { WORKFLOW_ANSWER_GRACE_MS } from '../../core/websocket-client';
import type { WorkflowRunResponse } from '../types';

function run(fields: Partial<WorkflowRunResponse>): WorkflowRunResponse {
  return {
    workflowId: 'wf-1',
    runId: 'tr-1',
    status: 'running',
    outcome: 'unknown',
    outcomeCounts: { passed: 0, failed: 0, unknown: 1 },
    unknownCodes: ['not_reported'],
    steps: [],
    totalSteps: 0,
    startedAt: 0,
    ...fields,
  };
}

const answer = (fields: Partial<WorkflowRunResponse>): WorkflowRunAnswer => ({
  success: true,
  data: run(fields),
});

describe('awaitWorkflowVerdict', () => {
  it('polls at least once even when the start answer already reads a terminal status', async () => {
    const getStatus = vi.fn(async () => answer({ status: 'completed', outcome: 'passed' }));
    const res = await awaitWorkflowVerdict(answer({ status: 'completed' }), getStatus, {
      timeoutMs: 100,
      pollIntervalMs: 1,
    });

    expect(getStatus).toHaveBeenCalledTimes(1);
    expect(res.success).toBe(true);
  });

  it('settles as soon as a poll reads failed, whatever the status', async () => {
    const getStatus = vi.fn(async () => answer({ status: 'running', outcome: 'failed' }));
    const res = await awaitWorkflowVerdict(answer({}), getStatus, {
      timeoutMs: 5_000,
      pollIntervalMs: 1,
    });

    expect(getStatus).toHaveBeenCalledTimes(1);
    expect(res).toMatchObject({ success: false, data: { outcome: 'failed' } });
  });

  it('races a hung status read against the time left', async () => {
    const getStatus = vi.fn(() => new Promise<WorkflowRunAnswer>(() => {}));
    const started = Date.now();
    const res = await awaitWorkflowVerdict(answer({}), getStatus, {
      timeoutMs: 50,
      pollIntervalMs: 1,
      firstPollTimeoutMs: 10,
    });

    expect(Date.now() - started).toBeLessThan(1_000);
    expect(res.error).toBe(
      'the run reported no final verdict within 50ms: workflow outcome unknown (not_reported) [run tr-1]'
    );
  });

  it('a run with no id is not polled, and its error names no id', async () => {
    const getStatus = vi.fn(async () => answer({ status: 'completed', outcome: 'passed' }));
    const onStarted = vi.fn();
    const res = await awaitWorkflowVerdict(answer({ runId: '', outcome: 'passed' }), getStatus, {
      onStarted,
    });

    expect(getStatus).not.toHaveBeenCalled();
    expect(onStarted).not.toHaveBeenCalled();
    expect(res).toMatchObject({
      success: false,
      error: 'the run has no id to follow it by: workflow outcome unknown (not_reported)',
      data: { outcome: 'unknown', unknownCodes: ['not_reported'] },
    });
  });

  it('announces the run id before the first poll', async () => {
    const order: string[] = [];
    await awaitWorkflowVerdict(
      answer({}),
      async () => {
        order.push('poll');
        return answer({ status: 'completed', outcome: 'passed' });
      },
      { pollIntervalMs: 1, onStarted: (id) => order.push(`started ${id}`) }
    );
    expect(order).toEqual(['started tr-1', 'poll']);
  });
});

describe('awaitWorkflowVerdict — start latency and abandonment', () => {
  it('counts the wait from startedAt, so time spent before it is inside the budget', async () => {
    const getStatus = vi.fn(async () => answer({ status: 'running' }));
    const res = await awaitWorkflowVerdict(answer({}), getStatus, {
      timeoutMs: 50,
      pollIntervalMs: 1,
      startedAt: Date.now() - 1_000,
    });

    expect(getStatus).toHaveBeenCalledTimes(1);
    expect(res.error).toContain('within 50ms');
  });

  it('an aborted signal stops polling and answers unknown(not_reported)', async () => {
    const abandon = new AbortController();
    const getStatus = vi.fn(async () => {
      abandon.abort();
      return answer({ status: 'running' });
    });
    const res = await awaitWorkflowVerdict(answer({}), getStatus, {
      timeoutMs: 5_000,
      pollIntervalMs: 1,
      signal: abandon.signal,
    });

    expect(getStatus).toHaveBeenCalledTimes(1);
    expect(res).toMatchObject({
      success: false,
      error:
        'the wait was abandoned (the client went away): workflow outcome unknown (not_reported) [run tr-1]',
    });
  });
});

describe('awaitWorkflowVerdict — a start that already holds its verdict (review round 9)', () => {
  const passedStart = () =>
    answer({
      status: 'completed',
      outcome: 'passed',
      outcomeCounts: { passed: 1, failed: 0, unknown: 0 },
      unknownCodes: [],
    });
  const slowPoll = (ms: number, fields: Partial<WorkflowRunResponse>) =>
    vi.fn(
      () =>
        new Promise<WorkflowRunAnswer>((resolve) => setTimeout(() => resolve(answer(fields)), ms))
    );

  it('a passed terminal start whose start used up the wait, and whose poll is slow, is passed', async () => {
    const getStatus = slowPoll(200, { status: 'running' });
    const res = await awaitWorkflowVerdict(passedStart(), getStatus, {
      timeoutMs: 50,
      pollIntervalMs: 1,
      firstPollTimeoutMs: 20,
      startedAt: Date.now() - 26_000,
    });

    expect(getStatus).toHaveBeenCalledTimes(1);
    expect(res).toMatchObject({ success: true, data: { outcome: 'passed', status: 'completed' } });
  });

  it('a passed terminal start whose polls all error is passed', async () => {
    const getStatus = vi.fn(
      async (): Promise<WorkflowRunAnswer> => ({ success: false, error: 'evicted' })
    );
    const res = await awaitWorkflowVerdict(passedStart(), getStatus, {
      timeoutMs: 30,
      pollIntervalMs: 1,
    });

    expect(getStatus).toHaveBeenCalled();
    expect(res).toMatchObject({ success: true, data: { outcome: 'passed' } });
  });

  it('a terminal start is not the verdict once a poll has answered with a newer, running run (review round 11)', async () => {
    const getStatus = vi.fn(async () => answer({ status: 'running' }));
    const res = await awaitWorkflowVerdict(passedStart(), getStatus, {
      timeoutMs: 30,
      pollIntervalMs: 1,
    });

    expect(getStatus).toHaveBeenCalled();
    expect(res).toMatchObject({
      success: false,
      data: { outcome: 'unknown', unknownCodes: ['not_reported'] },
    });
  });

  it('a non-terminal start is still unknown(not_reported) when no poll answers', async () => {
    const getStatus = vi.fn(
      async (): Promise<WorkflowRunAnswer> => ({ success: false, error: 'evicted' })
    );
    const res = await awaitWorkflowVerdict(answer({ outcome: 'passed' }), getStatus, {
      timeoutMs: 30,
      pollIntervalMs: 1,
    });

    expect(res).toMatchObject({ success: false, data: { outcome: 'unknown' } });
  });

  it('the first poll gets the default floor however little of the wait is left', async () => {
    const getStatus = slowPoll(700, { status: 'completed', outcome: 'passed', unknownCodes: [] });
    const res = await awaitWorkflowVerdict(answer({}), getStatus, {
      pollIntervalMs: 1,
      startedAt: Date.now() - 26_000,
    });

    expect(res).toMatchObject({ success: true, data: { outcome: 'passed' } });
  });

  it('a status reader that throws is an unanswered poll, not a rejection', async () => {
    const getStatus = vi.fn(async (): Promise<WorkflowRunAnswer> => {
      throw new Error('this is undefined');
    });
    const res = await awaitWorkflowVerdict(answer({}), getStatus, {
      timeoutMs: 30,
      pollIntervalMs: 1,
    });

    expect(getStatus).toHaveBeenCalled();
    expect(res).toMatchObject({
      success: false,
      error:
        'the run reported no final verdict within 30ms: workflow outcome unknown (not_reported) [run tr-1]',
    });
  });

  it('a status reader that throws synchronously is an unanswered poll too', async () => {
    const getStatus = vi.fn((): Promise<WorkflowRunAnswer> => {
      throw new TypeError('cannot read properties of undefined');
    });
    const res = await awaitWorkflowVerdict(answer({}), getStatus, {
      timeoutMs: 30,
      pollIntervalMs: 1,
    });

    expect(res).toMatchObject({ success: false, data: { outcome: 'unknown' } });
  });
});

describe('awaitWorkflowVerdict — review round 10', () => {
  const terminalStart = (outcome: 'passed' | 'unknown') =>
    answer({
      status: 'completed',
      outcome,
      outcomeCounts: { passed: outcome === 'passed' ? 1 : 0, failed: 0, unknown: 0 },
      unknownCodes: [],
    });

  it('with no status reader, a terminal start answer settles on its own verdict', async () => {
    const res = await awaitWorkflowVerdict(terminalStart('passed'), undefined, {});

    expect(res).toMatchObject({ success: true, data: { outcome: 'passed', status: 'completed' } });
  });

  it('with no status reader, a non-terminal start is still unknown(not_reported)', async () => {
    const res = await awaitWorkflowVerdict(answer({ outcome: 'passed' }), undefined, {});

    expect(res).toMatchObject({
      success: false,
      error:
        'the run cannot be followed to its verdict: workflow outcome unknown (not_reported) [run tr-1]',
    });
  });

  it("the default first-poll floor is below the bundled client's answer grace", async () => {
    expect(DEFAULT_WORKFLOW_VERDICT_FIRST_POLL_MS).toBeLessThan(WORKFLOW_ANSWER_GRACE_MS);
    // And the server answers within it: a start that used up the wait and a
    // first poll that hangs still answer before the client's grace runs out.
    vi.useFakeTimers();
    try {
      let answered = false;
      const res = awaitWorkflowVerdict(answer({}), () => new Promise<WorkflowRunAnswer>(() => {}), {
        timeoutMs: 1_000,
        pollIntervalMs: 1,
        startedAt: Date.now() - 1_000,
      }).then((r) => {
        answered = true;
        return r;
      });
      await vi.advanceTimersByTimeAsync(WORKFLOW_ANSWER_GRACE_MS - 1);
      expect(answered).toBe(true);
      expect((await res).success).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  for (const nothing of [null, undefined]) {
    it(`a status reader answering ${String(nothing)} is an unanswered poll, not the end of the wait`, async () => {
      let calls = 0;
      const getStatus = vi.fn(async (): Promise<WorkflowRunAnswer | null | undefined> => {
        calls += 1;
        return calls === 1
          ? nothing
          : answer({ status: 'completed', outcome: 'passed', unknownCodes: [] });
      });
      const res = await awaitWorkflowVerdict(answer({}), getStatus, {
        timeoutMs: 2_000,
        pollIntervalMs: 1,
      });

      expect(getStatus).toHaveBeenCalledTimes(2);
      expect(res).toMatchObject({ success: true, data: { outcome: 'passed' } });
    });
  }
});

describe('resolveWorkflowVerdictWait', () => {
  it('takes a finite, non-negative requested wait, clamped to the ceiling', () => {
    expect(resolveWorkflowVerdictWait(1_000, { timeoutMs: 5 }).timeoutMs).toBe(1_000);
    expect(resolveWorkflowVerdictWait(0, { timeoutMs: 5 }).timeoutMs).toBe(0);
    expect(resolveWorkflowVerdictWait(1e12, {}).timeoutMs).toBe(600_000);
    expect(resolveWorkflowVerdictWait(1e12, { maxTimeoutMs: 30 }).timeoutMs).toBe(30);
  });

  it('ignores a string, a non-finite or a negative wait', () => {
    for (const bad of ['5000', Number.NaN, Number.POSITIVE_INFINITY, -1, null, undefined]) {
      expect(resolveWorkflowVerdictWait(bad, { timeoutMs: 7 }).timeoutMs).toBe(7);
    }
  });
});
