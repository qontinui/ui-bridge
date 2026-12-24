/**
 * The SDK server's `runWorkflow` proxies to the runner's unified engine and
 * answers as soon as the run STARTS, so the verdict is read as a running run's
 * (plan 2026-11-07-an-sdk-contract-never-counts-a-skipped-check-as-passed,
 * Phase 2, review round 3): never a pass taken from the start payload.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createHandlers, type RegistryLike } from './handlers';
import { getGlobalRegistry, resetGlobalRegistry } from '../core/registry';
import { createActionExecutor } from '../control/action-executor';

function handlersAnswering(body: unknown) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(JSON.stringify(body), { status: 200 }))
  );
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

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('SDK server runWorkflow reads its start answer as a running run', () => {
  it('a start payload that claims outcome passed is unknown(not_reported)', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const handlers = handlersAnswering({
      success: true,
      data: { task_run_id: 'tr-1', status: 'completed', outcome: 'passed' },
    });
    const res = await handlers.runWorkflow('wf-1');

    expect(res.success).toBe(true);
    expect(res.data).toMatchObject({
      runId: 'tr-1',
      status: 'running',
      outcome: 'unknown',
      unknownCodes: ['not_reported'],
    });
  });

  it('a start payload whose run already failed is failed', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const handlers = handlersAnswering({
      task_run_id: 'tr-2',
      status: 'failed',
    });
    const res = await handlers.runWorkflow('wf-1');

    expect(res.data).toMatchObject({ outcome: 'failed', status: 'failed' });
  });

  it("getWorkflowStatus maps the runner's `complete` status to completed, still unknown(not_reported)", async () => {
    const handlers = handlersAnswering({
      success: true,
      data: { task_run_id: 'tr-3', status: 'complete' },
    });
    const res = await handlers.getWorkflowStatus('tr-3');

    expect(res.data).toMatchObject({
      status: 'completed',
      outcome: 'unknown',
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

  it('getWorkflowStatus of a payload with no status reads status pending', async () => {
    const res = await handlersAnswering({ runId: 'run-1' }).getWorkflowStatus('run-1');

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

  it("getWorkflowStatus never leaks the runner's boolean success beside the verdict", async () => {
    const handlers = handlersAnswering({
      success: true,
      data: { runId: 'run-1', status: 'completed', success: true },
    });
    const res = await handlers.getWorkflowStatus('run-1');

    expect(res.success).toBe(true); // this server's own envelope
    expect(res.data).toMatchObject({ outcome: 'unknown', unknownCodes: ['not_reported'] });
    expect(res.data).not.toHaveProperty('success');
    expect(res.data).not.toHaveProperty('data');
  });

  it('a status envelope that says success:false is a failed READ, not a failed run', async () => {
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

  it('both proxies call the runner on QONTINUI_PORT, and on 9876 without one', async () => {
    const handlers = handlersAnswering({ task_run_id: 'tr-1', status: 'running' });
    const portsCalled = async () => {
      // Stubbed after the handlers are built: `createHandlers` wraps `fetch`.
      const calls: string[] = [];
      vi.stubGlobal('fetch', async (url: string) => {
        calls.push(new URL(url).port);
        return new Response('{"task_run_id":"tr-1","status":"running"}');
      });
      await handlers.runWorkflow('wf-1');
      await handlers.getWorkflowStatus('tr-1');
      return calls;
    };
    try {
      vi.stubEnv('QONTINUI_PORT', '9881');
      expect(await portsCalled()).toEqual(['9881', '9881']);
      vi.stubEnv('QONTINUI_PORT', '');
      expect(await portsCalled()).toEqual(['9876', '9876']);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('sends every field the runner reads, and no routing key', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const handlers = handlersAnswering({ task_run_id: 'tr-1', status: 'running' });
    let sent: unknown;
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      sent = JSON.parse(String(init.body));
      return new Response('{"task_run_id":"tr-1","status":"running"}');
    });
    const request = {
      overrides: { model: 'm' },
      arguments: 'a b',
      monitorIndex: 2,
      tabId: 'tab-1',
      __callerUserId: 'user-1',
    };
    await handlers.runWorkflow('wf-1', request as Parameters<typeof handlers.runWorkflow>[1]);

    expect(sent).toEqual({
      overrides: { model: 'm' },
      arguments: 'a b',
      monitor_index: 2,
      force_fresh_start: false,
    });
  });

  it('a runner that cannot be reached and one that answers an error are told apart', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const handlers = handlersAnswering({});
    const both = async (fetchStub: () => Promise<Response>) => {
      vi.stubGlobal('fetch', fetchStub);
      return [await handlers.runWorkflow('wf-1'), await handlers.getWorkflowStatus('tr-1')];
    };

    for (const res of await both(async () => Promise.reject(new TypeError('fetch failed')))) {
      expect(res).toMatchObject({ success: false, code: 'UB-OBS-APP-UNREACHABLE' });
      expect(res.error).toContain('http://127.0.0.1:');
    }
    for (const res of await both(async () => new Response('Internal error', { status: 500 }))) {
      expect(res).toMatchObject({
        success: false,
        code: 'UB-OBS-PRODUCER-FAILED',
        error: 'Runner returned 500: Internal error',
      });
    }
    for (const res of await both(async () => new Response('<html>', { status: 200 }))) {
      expect(res).toMatchObject({ success: false, code: 'UB-OBS-PRODUCER-FAILED' });
      expect(res.error).toContain('<html>');
    }
  });

  it('an id the runner does not hold is not-found, not a runner fault', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const handlers = handlersAnswering({});
    vi.stubGlobal(
      'fetch',
      async () =>
        new Response('{"success":false,"error":"Unified workflow missing: wf-1"}', { status: 404 })
    );
    expect(await handlers.runWorkflow('wf-1')).toMatchObject({
      success: false,
      code: 'UB-ELEM-NOT-FOUND',
      error: 'Runner returned 404: Unified workflow missing: wf-1',
    });

    // The runner's `/task-runs/:id` answers an unknown run with a 200 `null`.
    vi.stubGlobal('fetch', async () => new Response('null', { status: 200 }));
    expect(await handlers.getWorkflowStatus('tr-9')).toMatchObject({
      success: false,
      code: 'UB-ELEM-NOT-FOUND',
    });
  });

  it('a start answer with no run id gets none: no invented run-<time> id', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const handlers = handlersAnswering({ success: true, data: { status: 'running' } });
    const res = await handlers.runWorkflow('wf-1');

    expect(res.data).toMatchObject({ runId: '', outcome: 'unknown' });
  });
});
