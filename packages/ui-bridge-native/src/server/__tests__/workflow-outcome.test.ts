/**
 * The native workflow engine's verdicts are three-state (plan
 * 2026-11-07-an-sdk-contract-never-counts-a-skipped-check-as-passed, Phase 2):
 * an empty run, an assert with empty `params` and an unsupported step are
 * `unknown`, never a pass, and an unsupported step is FOLDED into the run's
 * verdict rather than skipped out of it.
 */

import { describe, it, expect } from 'vitest';
import { NativeUIBridgeRegistry } from '../../core/registry';
import type { NativeElementRef, Workflow } from '../../core/types';
import { createServerHandlers } from '../handlers';
import { NativeUIBridgeServer } from '../http-server';
import { fakeExecutor, okAction } from '../../control/__fixtures__/action-executor';

function makeRef(): React.RefObject<NativeElementRef> {
  return { current: {} };
}

async function runWorkflow(registry: NativeUIBridgeRegistry, workflow: Workflow) {
  registry.registerWorkflow(workflow);
  const handlers = createServerHandlers(
    registry,
    fakeExecutor({ executeAction: async () => okAction() })
  );
  const response = await handlers.runWorkflow({
    params: { id: workflow.id },
    query: {},
    body: undefined,
  });
  expect(response.success).toBe(true);
  return response.data!;
}

describe('native runWorkflow — three-state verdicts', () => {
  it('a run with no steps is unknown(no_results), never a pass', async () => {
    const run = await runWorkflow(new NativeUIBridgeRegistry(), {
      id: 'wf-empty',
      name: 'Empty',
      steps: [],
    });

    expect(run.status).toBe('completed');
    expect(run.outcome).toBe('unknown');
    expect(run.unknownCodes).toEqual(['no_results']);
    expect(run.outcomeCounts).toEqual({ passed: 0, failed: 0, unknown: 0 });
  });

  it('an assert with empty params is unknown(no_expectation)', async () => {
    const registry = new NativeUIBridgeRegistry();
    registry.registerElement('btn', makeRef(), { type: 'button' });
    const run = await runWorkflow(registry, {
      id: 'wf-assert-empty',
      name: 'Assert nothing',
      steps: [{ id: 'a1', type: 'assert', target: 'btn', params: {} }],
    });

    expect(run.steps[0]).toMatchObject({ outcome: 'unknown', code: 'no_expectation' });
    expect(run.outcome).toBe('unknown');
    expect(run.unknownCodes).toEqual(['no_expectation']);
  });

  it('an assert over an empty registry is unknown(producer_not_run); a missing target in a populated one fails', async () => {
    const empty = await runWorkflow(new NativeUIBridgeRegistry(), {
      id: 'wf-assert-unregistered',
      name: 'Assert over nothing',
      steps: [{ id: 'a1', type: 'assert', target: 'btn', params: { mounted: false } }],
    });
    expect(empty.steps[0]).toMatchObject({ outcome: 'unknown', code: 'producer_not_run' });
    expect(empty.outcome).toBe('unknown');

    const registry = new NativeUIBridgeRegistry();
    registry.registerElement('present', makeRef(), { type: 'button' });
    const missing = await runWorkflow(registry, {
      id: 'wf-assert-missing',
      name: 'Assert a missing target',
      steps: [{ id: 'a1', type: 'assert', target: 'absent', params: { mounted: false } }],
    });
    expect(missing.steps[0].outcome).toBe('failed');
    expect(missing.outcome).toBe('failed');
    expect(missing.status).toBe('failed');
  });

  it('an assert whose expectation holds passes', async () => {
    const registry = new NativeUIBridgeRegistry();
    registry.registerElement('btn', makeRef(), { type: 'button' });
    const run = await runWorkflow(registry, {
      id: 'wf-assert-holds',
      name: 'Assert holds',
      steps: [{ id: 'a1', type: 'assert', target: 'btn', params: { mounted: true } }],
    });

    expect(run.steps[0].error).toBeUndefined();
    expect(run.steps[0].outcome).toBe('passed');
    expect(run.outcome).toBe('passed');
    expect(run.outcomeCounts).toEqual({ passed: 1, failed: 0, unknown: 0 });
  });

  it('one unsupported step plus one passing action is unknown(capability_unavailable_in_build)', async () => {
    const run = await runWorkflow(new NativeUIBridgeRegistry(), {
      id: 'wf-unsupported',
      name: 'Unsupported + pass',
      steps: [
        { id: 'n1', type: 'navigate' },
        { id: 'e1', type: 'element-action', target: 'btn', action: 'press' },
      ],
    });

    expect(run.steps.map((s) => [s.stepId, s.outcome, s.code])).toEqual([
      ['n1', 'unknown', 'capability_unavailable_in_build'],
      ['e1', 'passed', undefined],
    ]);
    expect(run.status).toBe('completed');
    expect(run.outcome).toBe('unknown');
    expect(run.outcomeCounts).toEqual({ passed: 1, failed: 0, unknown: 1 });
    expect(run.unknownCodes).toEqual(['capability_unavailable_in_build']);
  });

  it('a failed step stops the run and records the later steps as unknown(not_attempted_by_policy)', async () => {
    const run = await runWorkflow(new NativeUIBridgeRegistry(), {
      id: 'wf-fail',
      name: 'Fail then one more',
      steps: [
        { id: 'w1', type: 'wait' },
        { id: 'l1', type: 'log', params: { message: 'never' } },
      ],
    });

    expect(run.status).toBe('failed');
    expect(run.steps.map((s) => [s.stepId, s.outcome, s.code])).toEqual([
      ['w1', 'failed', undefined],
      ['l1', 'unknown', 'not_attempted_by_policy'],
    ]);
    expect(run.outcome).toBe('failed');
  });

  it('the stepCompleted and completed events carry the verdict, so an unknown step or empty run is not read as done', async () => {
    const registry = new NativeUIBridgeRegistry();
    const stepEvents: unknown[] = [];
    const completedEvents: unknown[] = [];
    registry.on('workflow:stepCompleted', (e) => {
      stepEvents.push(e.data);
    });
    registry.on('workflow:completed', (e) => {
      completedEvents.push(e.data);
    });

    await runWorkflow(registry, {
      id: 'wf-events',
      name: 'Unsupported step',
      steps: [{ id: 'n1', type: 'navigate' }],
    });
    await runWorkflow(registry, { id: 'wf-events-empty', name: 'Empty', steps: [] });

    expect(stepEvents).toEqual([
      expect.objectContaining({
        outcome: 'unknown',
        code: 'capability_unavailable_in_build',
      }),
    ]);
    expect(completedEvents).toEqual([
      expect.objectContaining({
        workflowId: 'wf-events',
        outcome: 'unknown',
        unknownCodes: ['capability_unavailable_in_build'],
      }),
      expect.objectContaining({
        workflowId: 'wf-events-empty',
        outcome: 'unknown',
        unknownCodes: ['no_results'],
      }),
    ]);
  });

  it('a JSON-RPC sequence step that runs an unknown workflow is not a successful step', async () => {
    const registry = new NativeUIBridgeRegistry();
    registry.registerWorkflow({ id: 'wf-seq', name: 'Empty', steps: [] });
    const server = new NativeUIBridgeServer(
      registry,
      fakeExecutor({ executeAction: async () => okAction() })
    );

    const raw = await server.handleWebSocketMessage(
      'c1',
      JSON.stringify({
        id: 1,
        method: 'sequence',
        params: { steps: [{ method: 'control/workflow/wf-seq/run' }, { method: 'health' }] },
      })
    );
    const reply = JSON.parse(raw ?? '{}') as {
      result: { success: boolean; data: { completedSteps: number; results: unknown[] } };
    };

    expect(reply.result.success).toBe(false);
    // The sequence stops at the undecided run: the step after it never ran.
    expect(reply.result.data.completedSteps).toBe(1);
    expect(reply.result.data.results).toEqual([
      expect.objectContaining({
        method: 'control/workflow/wf-seq/run',
        result: expect.objectContaining({
          success: true,
          data: expect.objectContaining({ outcome: 'unknown' }),
        }),
      }),
    ]);
  });

  it('a sequence step that is not a workflow run is judged by its envelope, whatever outcome its data carries', async () => {
    const registry = new NativeUIBridgeRegistry();
    // An action response that happens to carry an `outcome` field is not a
    // workflow verdict: the action succeeded.
    const extra = { outcome: 'failed' };
    const server = new NativeUIBridgeServer(
      registry,
      fakeExecutor({ executeAction: async () => ({ ...okAction(), ...extra }) })
    );

    const raw = await server.handleWebSocketMessage(
      'c1',
      JSON.stringify({
        id: 2,
        method: 'sequence',
        params: {
          steps: [
            { method: 'control/element/btn/action', params: { action: 'click' } },
            { method: 'health' },
          ],
        },
      })
    );
    const reply = JSON.parse(raw ?? '{}') as {
      result: { success: boolean; data: { completedSteps: number } };
    };

    expect(reply.result.data.completedSteps).toBe(2);
    expect(reply.result.success).toBe(true);
  });

  it('a log-only run checks nothing: unknown(no_results), and log steps stay out of the fold', async () => {
    const registry = new NativeUIBridgeRegistry();
    const logOnly = await runWorkflow(registry, {
      id: 'wf-log',
      name: 'Log only',
      steps: [
        { id: 'l1', type: 'log', params: { message: 'hello' } },
        { id: 'l2', type: 'log' },
      ],
    });
    // A log step records no verdict at all — not `passed`.
    expect(logOnly.steps.map((s) => [s.outcome, s.inVerdict])).toEqual([
      [undefined, false],
      [undefined, false],
    ]);
    expect(logOnly.outcome).toBe('unknown');
    expect(logOnly.unknownCodes).toEqual(['no_results']);
    expect(logOnly.outcomeCounts).toEqual({ passed: 0, failed: 0, unknown: 0 });

    const withAction = await runWorkflow(registry, {
      id: 'wf-log-action',
      name: 'Log and act',
      steps: [
        { id: 'l1', type: 'log' },
        { id: 'a1', type: 'element-action', target: 'btn', action: 'press' },
      ],
    });
    expect(withAction.outcome).toBe('passed');
    expect(withAction.outcomeCounts).toEqual({ passed: 1, failed: 0, unknown: 0 });
  });

  it('a custom step resolving a three-state outcome is taken at its word, as in the SDK engine', async () => {
    const run = await runWorkflow(new NativeUIBridgeRegistry(), {
      id: 'wf-custom',
      name: 'Custom verdicts',
      steps: [
        { id: 'c1', type: 'custom', handler: () => ({ outcome: 'passed' }) },
        {
          id: 'c2',
          type: 'custom',
          handler: () => ({ outcome: 'unknown', code: 'input_missing' }),
        },
        { id: 'c3', type: 'custom', handler: () => ({ outcome: 'unknown', code: 'bogus' }) },
        { id: 'c4', type: 'custom', handler: () => ({ outcome: 'failed', error: 'drifted' }) },
        { id: 'c5', type: 'custom', handler: () => 'ok' },
      ],
    });

    expect(run.steps.map((s) => [s.stepId, s.outcome, s.code])).toEqual([
      ['c1', 'passed', undefined],
      ['c2', 'unknown', 'input_missing'],
      ['c3', 'unknown', 'not_reported'],
      ['c4', 'failed', undefined],
      ['c5', 'unknown', 'not_attempted_by_policy'],
    ]);
    expect(run.steps[3].error).toBe('drifted');
    expect(run.outcome).toBe('failed');
  });

  it('a custom step resolving { success: false } still fails', async () => {
    const run = await runWorkflow(new NativeUIBridgeRegistry(), {
      id: 'wf-custom-false',
      name: 'Custom refusal',
      steps: [{ id: 'c1', type: 'custom', handler: () => ({ success: false }) }],
    });
    expect(run.steps[0]).toMatchObject({
      outcome: 'failed',
      error: 'Custom handler returned failure',
    });
  });

  it("a log step's stepCompleted event carries no outcome, matching the fold that leaves it out", async () => {
    const registry = new NativeUIBridgeRegistry();
    const stepEvents: Array<Record<string, unknown>> = [];
    registry.on('workflow:stepCompleted', (e) => {
      stepEvents.push(e.data as Record<string, unknown>);
    });

    await runWorkflow(registry, {
      id: 'wf-log-events',
      name: 'Log then act',
      steps: [
        { id: 'l1', type: 'log' },
        { id: 'e1', type: 'element-action', target: 'btn', action: 'press' },
      ],
    });

    expect(stepEvents).toHaveLength(2);
    expect(stepEvents[0]).not.toHaveProperty('outcome');
    expect(stepEvents[0].inVerdict).toBe(false);
    // The step record the event embeds carries no verdict either.
    expect(stepEvents[0].step).not.toHaveProperty('outcome');
    expect(stepEvents[0].step).toMatchObject({ stepId: 'l1', inVerdict: false });
    expect(stepEvents[1]).toMatchObject({ outcome: 'passed' });
    expect(stepEvents[1]).not.toHaveProperty('inVerdict');
  });

  it('a custom step resolving an outcome the engine cannot read is unknown(not_reported), never a pass', async () => {
    const res = await runWorkflow(new NativeUIBridgeRegistry(), {
      id: 'wf-custom-odd',
      name: 'Unreadable verdicts',
      steps: [
        { id: 'c1', type: 'custom', handler: () => ({ outcome: 'skipped' }) },
        { id: 'c2', type: 'custom', handler: () => ({ outcome: 'Unknown' }) },
        { id: 'c3', type: 'custom', handler: () => ({ outcome: 'passed' }) },
      ],
    });

    expect(res.steps.map((s) => [s.stepId, s.outcome, s.code])).toEqual([
      ['c1', 'unknown', 'not_reported'],
      ['c2', 'unknown', 'not_reported'],
      ['c3', 'passed', undefined],
    ]);
    expect(res.steps[0].unknownDetail).toBe(
      'Custom handler returned an unrecognised outcome: "skipped"'
    );
    expect(res.outcome).toBe('unknown');
  });

  it('an assert with NO params is a malformed step and fails; empty params stays unknown', async () => {
    const registry = new NativeUIBridgeRegistry();
    registry.registerElement('btn', makeRef(), { type: 'button' });
    const run = await runWorkflow(registry, {
      id: 'wf-assert-absent',
      name: 'Assert without params',
      steps: [
        { id: 'a1', type: 'assert', target: 'btn' },
        { id: 'a2', type: 'assert', target: 'btn', params: {} },
      ],
    });

    expect(run.steps.map((s) => [s.stepId, s.outcome, s.code])).toEqual([
      ['a1', 'failed', undefined],
      ['a2', 'unknown', 'not_attempted_by_policy'],
    ]);
    expect(run.steps[0].error).toBe('assert step requires params (the expected state)');
  });

  it('a sequence run step whose answer has no readable passed outcome is not a successful step', async () => {
    for (const data of [{ runId: 'r1' }, { outcome: 'Passed' }, null]) {
      const server = new NativeUIBridgeServer(
        new NativeUIBridgeRegistry(),
        fakeExecutor({ executeAction: async () => okAction() })
      );
      // The run route answers a shape the verdict check cannot read as passed.
      const handlers = Reflect.get(server, 'handlers') as Record<string, unknown>;
      handlers.runWorkflow = async () => ({ success: true, data, timestamp: 0 });

      const raw = await server.handleWebSocketMessage(
        'c1',
        JSON.stringify({
          id: 3,
          method: 'sequence',
          params: { steps: [{ method: 'control/workflow/wf/run' }, { method: 'health' }] },
        })
      );
      const reply = JSON.parse(raw ?? '{}') as {
        result: { success: boolean; data: { completedSteps: number } };
      };
      expect(reply.result.success).toBe(false);
      expect(reply.result.data.completedSteps).toBe(1);
    }
  });
});
