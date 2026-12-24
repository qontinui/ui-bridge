/**
 * WebSocket `executeWorkflow` answers a run's FINAL verdict (plan
 * 2026-11-07-an-sdk-contract-never-counts-a-skipped-check-as-passed, Phase 2,
 * review round 5). The server's `runWorkflow` only STARTS a run on the
 * runner, so the command polls `getWorkflowStatus` until the run is terminal
 * or the wait times out. Only a `passed` run succeeds; every other answer
 * names the outcome and the run id, and carries the run (with its `runId`).
 *
 * Driven through the REAL `createHandlers()` with `fetch` stubbed as the
 * runner: a start answer, then the status polls.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { UIBridgeWSHandler, type WebSocketLike } from './websocket-handler';
import type { WorkflowRunResponse } from '../control/types';
import { createHandlers, type RegistryLike } from './handlers';
import { getGlobalRegistry, resetGlobalRegistry } from '../core/registry';
import { createActionExecutor } from '../control/action-executor';

function fakeWs(): WebSocketLike & { sent: string[] } {
  const sent: string[] = [];
  return {
    sent,
    readyState: 1,
    send(data: string) {
      sent.push(data);
    },
    close() {},
    onmessage: null,
    onclose: null,
    onerror: null,
  };
}

/** Stub the runner: the start route answers `start`, each status poll the next of `polls` (the last repeats). */
function stubRunner(start: unknown, polls: unknown[], startDelayMs = 0) {
  const calls: string[] = [];
  const queue = [...polls];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      calls.push(url);
      if (url.endsWith('/run') && startDelayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, startDelayMs));
      }
      const body = url.endsWith('/run') ? start : queue.length > 1 ? queue.shift() : queue[0];
      return new Response(JSON.stringify(body), { status: 200 });
    })
  );
  return calls;
}

function realHandlers() {
  resetGlobalRegistry();
  const registry = getGlobalRegistry();
  const registryLike: RegistryLike = {
    getAllElements: () => registry.getAllElements(),
    getElement: (id) => registry.getElement(id),
    getAllComponents: () => registry.getAllComponents(),
    getComponent: (id) => registry.getComponent(id),
    createSnapshot: () => registry.createSnapshot() as ReturnType<RegistryLike['createSnapshot']>,
  };
  return createHandlers(registryLike, createActionExecutor(registry));
}

/**
 * The server's wait where the test expects the run's own verdict. It is far
 * longer than the stubbed polls need, so a loaded machine cannot use it up
 * before the terminal poll. A test about the wait running out passes its own short
 * one.
 */
const VERDICT_WAIT = { timeoutMs: 30_000, pollIntervalMs: 1 };

/** How long a test waits for the handler: longer than any wait `executeWorkflow` is given here. */
const REPLY_TIMEOUT_MS = 60_000;

async function executeWorkflow(
  payload: Record<string, unknown> = {},
  workflowVerdict: Record<string, unknown> = VERDICT_WAIT,
  handlers: ConstructorParameters<typeof UIBridgeWSHandler>[0] = realHandlers()
) {
  const handler = new UIBridgeWSHandler(handlers, { log: () => {}, workflowVerdict });
  const ws = fakeWs();
  handler.handleConnection(ws);
  const before = ws.sent.length;
  ws.onmessage!({
    data: JSON.stringify({
      type: 'executeWorkflow',
      id: 'm1',
      timestamp: 0,
      payload: { workflowId: 'wf-1', ...payload },
    }),
  });
  const replies = () => ws.sent.slice(before).map((raw) => JSON.parse(raw));
  await vi.waitFor(() => expect(replies().some((r) => r.type === 'response')).toBe(true), {
    timeout: REPLY_TIMEOUT_MS,
  });
  const all = replies();
  const responses = all.filter((r) => r.type === 'response');
  expect(responses).toHaveLength(1);
  return Object.assign(
    responses[0].payload as {
      success: boolean;
      error?: string;
      data?: { runId?: string; status?: string; outcome?: string; unknownCodes?: string[] };
    },
    { started: all.filter((r) => r.type === 'workflowStarted') }
  );
}

const START = { success: true, data: { task_run_id: 'tr-1', status: 'running' } };
const status = (data: Record<string, unknown>) => ({ success: true, data });

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('UIBridgeWSHandler executeWorkflow waits for the final verdict (real handlers)', () => {
  it('a run that goes running -> complete with outcome passed succeeds, with its runId', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const calls = stubRunner(START, [
      status({ status: 'running' }),
      status({ status: 'complete', outcome: 'passed' }),
    ]);
    const reply = await executeWorkflow();

    expect(reply.success).toBe(true);
    expect(reply.error).toBeUndefined();
    expect(reply.data).toMatchObject({ runId: 'tr-1', status: 'completed', outcome: 'passed' });
    expect(calls.filter((u) => u.includes('/task-runs/tr-1'))).toHaveLength(2);
  });

  it('a run that ends failed is not a success; the error names the outcome and the run', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    stubRunner(START, [status({ status: 'failed', error: 'step 3 broke' })]);
    const reply = await executeWorkflow();

    expect(reply.success).toBe(false);
    expect(reply.error).toBe('step 3 broke [run tr-1]');
    expect(reply.data).toMatchObject({ runId: 'tr-1', status: 'failed', outcome: 'failed' });
  });

  it('a run that never becomes terminal times out unknown(not_reported), naming the run', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    stubRunner(START, [status({ status: 'running' })]);
    const reply = await executeWorkflow({ timeoutMs: 20 });

    expect(reply.success).toBe(false);
    expect(reply.error).toBe(
      'the run reported no final verdict within 20ms: workflow outcome unknown (not_reported) [run tr-1]'
    );
    expect(reply.data).toMatchObject({
      runId: 'tr-1',
      status: 'running',
      outcome: 'unknown',
      unknownCodes: ['not_reported'],
    });
  });

  it('a start answer whose run already failed is answered at once, without polling', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const calls = stubRunner({ task_run_id: 'tr-9', status: 'failed' }, [
      status({ status: 'complete', outcome: 'passed' }),
    ]);
    const reply = await executeWorkflow();

    expect(reply.success).toBe(false);
    expect(reply.data).toMatchObject({ runId: 'tr-9', outcome: 'failed' });
    expect(reply.error).toContain('[run tr-9]');
    expect(calls).toHaveLength(1);
  });

  it('announces the run (workflowStarted, with its runId) before it waits', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    stubRunner(START, [status({ status: 'complete', outcome: 'passed' })]);
    const reply = await executeWorkflow();

    expect(reply.started).toHaveLength(1);
    expect(reply.started[0]).toMatchObject({
      requestId: 'm1',
      payload: { workflowId: 'wf-1', runId: 'tr-1' },
    });
  });

  it('a start answer that already reads complete is still polled: the poll decides', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const calls = stubRunner({ task_run_id: 'tr-1', status: 'complete' }, [
      status({ status: 'complete', outcome: 'passed' }),
    ]);
    const reply = await executeWorkflow();

    expect(reply.success).toBe(true);
    expect(reply.data).toMatchObject({ runId: 'tr-1', outcome: 'passed' });
    expect(calls.length).toBeGreaterThan(1);
  });

  it('a runner status envelope reading success:false is an unanswered poll: the wait goes on', async () => {
    stubRunner(START, [
      { success: false, data: { status: 'completed', outcome: 'passed' } },
      status({ status: 'complete', outcome: 'failed' }),
    ]);
    const res = await executeWorkflow();

    expect(res.data).toMatchObject({ outcome: 'failed' });
  });

  it('ignores a timeoutMs that is not a finite number >= 0, and clamps a huge one', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    stubRunner(START, [status({ status: 'running' })]);
    const asString = await executeWorkflow(
      { timeoutMs: '5000' },
      { timeoutMs: 200, pollIntervalMs: 1 }
    );
    expect(asString.error).toContain('within 200ms');

    stubRunner(START, [status({ status: 'running' })]);
    const huge = await executeWorkflow(
      { timeoutMs: 1e12 },
      { timeoutMs: 200, pollIntervalMs: 1, maxTimeoutMs: 30 }
    );
    expect(huge.error).toContain('within 30ms');
  });

  it("counts the start's latency against the wait", async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    // The start alone takes longer than the whole 50 ms wait, so only the one
    // guaranteed poll is left.
    const calls = stubRunner(START, [status({ status: 'running' })], 120);
    const reply = await executeWorkflow({}, { timeoutMs: 50, pollIntervalMs: 1 });

    expect(reply.error).toContain('within 50ms');
    expect(calls.filter((u) => u.includes('/task-runs/tr-1'))).toHaveLength(1);
  });

  it('a client that disconnects abandons the wait: polling stops', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const calls = stubRunner(START, [status({ status: 'running' })]);
    const handler = new UIBridgeWSHandler(realHandlers(), {
      log: () => {},
      // Longer than the test waits for the first poll, so only the disconnect
      // can stop the polling.
      workflowVerdict: { timeoutMs: 2 * REPLY_TIMEOUT_MS, pollIntervalMs: 5 },
    });
    const ws = fakeWs();
    handler.handleConnection(ws);
    ws.onmessage!({
      data: JSON.stringify({
        type: 'executeWorkflow',
        id: 'm1',
        timestamp: 0,
        payload: { workflowId: 'wf-1' },
      }),
    });
    const polls = () => calls.filter((u) => u.includes('/task-runs/tr-1')).length;
    await vi.waitFor(() => expect(polls()).toBeGreaterThan(0), { timeout: REPLY_TIMEOUT_MS });
    ws.onclose!();
    await new Promise((resolve) => setTimeout(resolve, 20));
    const afterClose = polls();
    await new Promise((resolve) => setTimeout(resolve, 100));

    expect(polls()).toBe(afterClose);
  });
});

/** A run as a handlers object reports it. */
function runAs(fields: Partial<WorkflowRunResponse>): WorkflowRunResponse {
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

/** Handlers as a class instance: its status reader reads `this`. */
class InstanceHandlers {
  private readonly finalRun = runAs({
    status: 'completed',
    outcome: 'passed',
    outcomeCounts: { passed: 1, failed: 0, unknown: 0 },
    unknownCodes: [],
  });

  async runWorkflow() {
    return { success: true, data: runAs({}), timestamp: 0 };
  }

  async getWorkflowStatus(runId: string) {
    return { success: true, data: { ...this.finalRun, runId }, timestamp: 0 };
  }
}

describe('executeWorkflow status polls (review round 9)', () => {
  it('calls a class-instance getWorkflowStatus with its `this`', async () => {
    const reply = await executeWorkflow({}, VERDICT_WAIT, new InstanceHandlers());

    expect(reply.success).toBe(true);
    expect(reply.data).toMatchObject({ runId: 'tr-1', outcome: 'passed' });
  });

  it('a status reader that throws still gets the client an answer: unknown(not_reported)', async () => {
    const reply = await executeWorkflow(
      {},
      { timeoutMs: 30, pollIntervalMs: 1, firstPollTimeoutMs: 10 },
      {
        runWorkflow: async () => ({ success: true, data: runAs({}), timestamp: 0 }),
        getWorkflowStatus: async () => {
          throw new Error('run evicted');
        },
      }
    );

    expect(reply.success).toBe(false);
    expect(reply.data).toMatchObject({ outcome: 'unknown', unknownCodes: ['not_reported'] });
    expect(reply.error).toContain('[run tr-1]');
  });
});
