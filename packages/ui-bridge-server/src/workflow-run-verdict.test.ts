/**
 * The server's `runWorkflow` / `getWorkflowStatus` handlers proxy to the
 * runner's unified workflow engine and lay its run verdict (`outcome`,
 * `outcomeCounts`, `unknownCodes`, read by `runnerRunVerdict`) over the
 * runner's payload (plan
 * 2026-11-07-an-sdk-contract-never-counts-a-skipped-check-as-passed, Phase 2,
 * review round 1). A payload with no verdict is `unknown(not_reported)`,
 * never a pass.
 */

import { describe, it, expect, afterEach, vi } from 'vitest';
import { createHandlers } from './handlers';
import { fakeRegistryLike } from './__fixtures__/registry-like';
import { makeActionExecutorLike } from './__fixtures__/action-executor';

function handlersAnswering(body: unknown) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(JSON.stringify(body), { status: 200 }))
  );
  return createHandlers(fakeRegistryLike(), makeActionExecutorLike());
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('ui-bridge-server workflow handlers carry the runner run verdict', () => {
  it('runWorkflow on a payload with no verdict is unknown(not_reported), the payload kept', async () => {
    const handlers = handlersAnswering({ task_run_id: 'tr-1', status: 'running' });
    const res = await handlers.runWorkflow('wf-1');

    expect(res.success).toBe(true);
    expect(res.data).toMatchObject({
      task_run_id: 'tr-1',
      outcome: 'unknown',
      outcomeCounts: { passed: 0, failed: 0, unknown: 1 },
      unknownCodes: ['not_reported'],
    });
  });

  it('getWorkflowStatus of a completed run whose success is false is failed', async () => {
    const handlers = handlersAnswering({
      success: true,
      data: { runId: 'run-1', status: 'completed', success: false },
    });
    const res = await handlers.getWorkflowStatus('run-1');

    expect(res.data).toMatchObject({ outcome: 'failed', unknownCodes: [] });
  });

  it('getWorkflowStatus of a payload with no status reads status pending, as on the SDK server (review round 11)', async () => {
    const handlers = handlersAnswering({ runId: 'run-1' });
    const res = await handlers.getWorkflowStatus('run-1');

    expect(res.data).toMatchObject({ status: 'pending', outcome: 'unknown' });
  });

  it("getWorkflowStatus passes the runner's own outcome through", async () => {
    const handlers = handlersAnswering({ runId: 'run-1', status: 'completed', outcome: 'passed' });
    const res = await handlers.getWorkflowStatus('run-1');

    expect(res.data).toMatchObject({
      outcome: 'passed',
      outcomeCounts: { passed: 1, failed: 0, unknown: 0 },
    });
  });

  it("never leaks the runner's boolean success beside the verdict, at either level", async () => {
    const handlers = handlersAnswering({
      success: true,
      data: { runId: 'run-1', status: 'completed', success: true },
    });
    const res = await handlers.getWorkflowStatus('run-1');

    expect(res.success).toBe(true); // this server's own envelope
    expect(res.data).toMatchObject({
      runId: 'run-1',
      outcome: 'unknown',
      unknownCodes: ['not_reported'],
    });
    expect(res.data).not.toHaveProperty('success');
    expect(res.data).not.toHaveProperty('data');
  });

  it('reads a START envelope that says success:false as a failed run', async () => {
    const handlers = handlersAnswering({
      success: false,
      data: { task_run_id: 'tr-1', status: 'running' },
    });
    const res = await handlers.runWorkflow('wf-1');

    expect(res.data).toMatchObject({ outcome: 'failed', status: 'failed' });
  });

  it('a status envelope that says success:false is a failed READ, not a failed run (review round 10)', async () => {
    for (const [body, message] of [
      [{ success: false, error: 'task run not found' }, 'task run not found'],
      [
        { success: false, data: { runId: 'run-1', status: 'completed', outcome: 'passed' } },
        'Runner answered success:false for run run-1',
      ],
    ] as const) {
      const res = await handlersAnswering(body).getWorkflowStatus('run-1');

      expect(res.success).toBe(false);
      expect(res.data).toBeUndefined();
      expect(res.error).toContain(message);
    }
  });

  it('runWorkflow is a START route: a start payload claiming a pass is unknown(not_reported)', async () => {
    const handlers = handlersAnswering({
      success: true,
      data: { task_run_id: 'tr-1', status: 'completed', outcome: 'passed' },
    });
    const res = await handlers.runWorkflow('wf-1');

    expect(res.data).toMatchObject({
      task_run_id: 'tr-1',
      runId: 'tr-1',
      // A start answer is a running run, whatever status the runner sent.
      status: 'running',
      outcome: 'unknown',
      unknownCodes: ['not_reported'],
    });
  });

  it('runWorkflow start answer has no steps yet, whatever step list the runner sent', async () => {
    const handlers = handlersAnswering({
      task_run_id: 'tr-3',
      status: 'running',
      steps: [{ stepId: 's1', success: true }],
      totalSteps: 4,
    });
    const res = await handlers.runWorkflow('wf-1');

    expect(res.data).toMatchObject({ steps: [], totalSteps: 0, status: 'running' });
  });

  it('runWorkflow on a start payload whose run already failed is failed', async () => {
    const handlers = handlersAnswering({ task_run_id: 'tr-2', status: 'failed' });
    const res = await handlers.runWorkflow('wf-1');

    expect(res.data).toMatchObject({ outcome: 'failed', status: 'failed' });
  });

  it("maps the runner's `complete` status to completed, still unknown(not_reported) with no outcome", async () => {
    const handlers = handlersAnswering({ runId: 'run-1', status: 'complete' });
    const res = await handlers.getWorkflowStatus('run-1');

    expect(res.data).toMatchObject({
      status: 'completed',
      outcome: 'unknown',
      unknownCodes: ['not_reported'],
    });
  });
});
