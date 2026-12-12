/**
 * The `runWorkflow` / `getWorkflowStatus` commands map a run's three-state
 * verdict onto the command envelope (plan
 * 2026-11-07-an-sdk-contract-never-counts-a-skipped-check-as-passed, Phase 2,
 * review round 1). The relay and the runner's WebSocket envelope read a
 * command as failed only from `success: false`, and a `WorkflowRunResponse`
 * carries no `success`: only a `passed` run is a successful command; a failed,
 * never-run or unknown one is `success: false` with an `error`.
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { executeCommand, type BridgeAccess } from './commandHandlers';
import { resetGlobalRegistry, UIBridgeRegistry } from '../core/registry';
import { DefaultActionExecutor } from '../control/action-executor';
import { DefaultWorkflowEngine } from '../control/workflow-engine';
import type { Workflow } from '../core/types';

let registry: UIBridgeRegistry;
let engine: DefaultWorkflowEngine;

function bridge(): BridgeAccess {
  return {
    elements: [],
    getElement: () => undefined,
    components: [],
    workflows: [],
    runWorkflow: (id) => engine.run(id),
    getWorkflowStatus: (runId) => engine.getRunStatus(runId),
  };
}

function register(workflow: Workflow): void {
  registry.registerWorkflow(workflow);
}

beforeEach(() => {
  resetGlobalRegistry();
  registry = new UIBridgeRegistry();
  engine = new DefaultWorkflowEngine(registry, new DefaultActionExecutor(registry));
});

describe('runWorkflow as a command', () => {
  it('a passed run is a successful command', async () => {
    register({ id: 'wf', name: 'wf', steps: [{ id: 'c', type: 'custom', handler: () => 1 }] });
    const answer = (await executeCommand('runWorkflow', { id: 'wf' }, bridge())) as Record<
      string,
      unknown
    >;
    expect(answer.success).toBe(true);
    expect(answer.outcome).toBe('passed');
  });

  it('a failed run is a failed command carrying the run error', async () => {
    register({
      id: 'wf',
      name: 'wf',
      steps: [
        {
          id: 'c',
          type: 'custom',
          handler: () => {
            throw new Error('boom');
          },
        },
      ],
    });
    const answer = (await executeCommand('runWorkflow', { id: 'wf' }, bridge())) as Record<
      string,
      unknown
    >;
    expect(answer).toMatchObject({ success: false, outcome: 'failed', error: 'boom' });
  });

  it('a workflow that does not exist is a failed command', async () => {
    const answer = (await executeCommand('runWorkflow', { id: 'nope' }, bridge())) as Record<
      string,
      unknown
    >;
    expect(answer).toMatchObject({
      success: false,
      status: 'failed',
      outcome: 'unknown',
      error: 'Workflow not found: nope',
    });
  });

  it('an unknown run (no steps) is NOT a successful command; the error names the outcome', async () => {
    register({ id: 'wf', name: 'wf', steps: [] });
    const answer = (await executeCommand('runWorkflow', { id: 'wf' }, bridge())) as Record<
      string,
      unknown
    >;
    expect(answer).toMatchObject({
      success: false,
      outcome: 'unknown',
      error: 'workflow outcome unknown (no_results)',
    });
  });

  it('getWorkflowStatus of a finished passed run is a successful command, of a failed one not', async () => {
    register({ id: 'ok', name: 'ok', steps: [{ id: 'c', type: 'custom', handler: () => 1 }] });
    const run = await engine.run('ok');
    const status = (await executeCommand(
      'getWorkflowStatus',
      { runId: run.runId },
      bridge()
    )) as Record<string, unknown>;
    expect(status).toMatchObject({ success: true, outcome: 'passed' });

    register({ id: 'empty', name: 'empty', steps: [] });
    const empty = await engine.run('empty');
    const emptyStatus = (await executeCommand(
      'getWorkflowStatus',
      { runId: empty.runId },
      bridge()
    )) as Record<string, unknown>;
    expect(emptyStatus).toMatchObject({ success: false, outcome: 'unknown' });
  });

  it('getWorkflowStatus of a run cancelled mid-step is not a successful command', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    register({
      id: 'wf',
      name: 'wf',
      steps: [
        { id: 'c1', type: 'custom', handler: () => 1 },
        {
          id: 'c2',
          type: 'custom',
          handler: async () => {
            await gate;
            return 1;
          },
        },
      ],
    });
    const pending = engine.run('wf');
    await vi.waitFor(async () => {
      const [active] = await engine.listActiveRuns();
      expect(active.steps).toHaveLength(1);
    });
    const [active] = await engine.listActiveRuns();
    await engine.cancel(active.runId);
    const status = (await executeCommand(
      'getWorkflowStatus',
      { runId: active.runId },
      bridge()
    )) as Record<string, unknown>;
    expect(status).toMatchObject({
      success: false,
      status: 'cancelled',
      outcome: 'unknown',
      // Not finished: the verdict is not in yet, as well as capped by the cancel.
      unknownCodes: ['not_reported', 'not_attempted_by_policy'],
    });

    release();
    const done = await pending;
    const finished = (await executeCommand(
      'getWorkflowStatus',
      { runId: done.runId },
      bridge()
    )) as Record<string, unknown>;
    expect(finished).toMatchObject({ success: false, outcome: 'unknown' });
  });
});
