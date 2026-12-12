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

  it('a start answer with no run id gets none: no invented run-<time> id', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const handlers = handlersAnswering({ success: true, data: { status: 'running' } });
    const res = await handlers.runWorkflow('wf-1');

    expect(res.data).toMatchObject({ runId: '', outcome: 'unknown' });
  });
});
