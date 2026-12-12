/**
 * A workflow run and its `assert` steps are three-state (plan
 * 2026-11-07-an-sdk-contract-never-counts-a-skipped-check-as-passed, Phase 2):
 * a run that ran nothing, an assert with nothing to compare and an assert over
 * an empty registry are `unknown`, never a pass; a cancelled run stays
 * `cancelled`; an `unknown` step does not stop the run, a failed one does, and
 * every step it leaves unrun is recorded `unknown(not_attempted_by_policy)`.
 *
 * Drives the real {@link DefaultWorkflowEngine} + {@link DefaultActionExecutor}
 * against a jsdom DOM.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { UIBridgeRegistry } from '../../core/registry';
import { DefaultActionExecutor } from '../action-executor';
import { DefaultWorkflowEngine } from '../workflow-engine';
import { resetGlobalActionWindowRegistry } from '../action-window-registry';
import { resetGlobalEffectStore } from '../effect-store';
import type { Workflow } from '../../core/types';

describe('DefaultWorkflowEngine — three-state run and assert verdicts', () => {
  let registry: UIBridgeRegistry;
  let executor: DefaultActionExecutor;
  let engine: DefaultWorkflowEngine;
  let container: HTMLDivElement;

  beforeEach(() => {
    registry = new UIBridgeRegistry();
    executor = new DefaultActionExecutor(registry);
    engine = new DefaultWorkflowEngine(registry, executor);
    container = document.createElement('div');
    document.body.appendChild(container);
    resetGlobalActionWindowRegistry();
    resetGlobalEffectStore();
  });

  afterEach(() => {
    document.body.removeChild(container);
    resetGlobalActionWindowRegistry();
    resetGlobalEffectStore();
  });

  function registerButton(id: string): void {
    const el = document.createElement('button');
    el.setAttribute('data-testid', id);
    container.appendChild(el);
    registry.registerElement(id, el, { type: 'button', label: id });
  }

  function run(workflow: Workflow) {
    registry.registerWorkflow(workflow);
    return engine.run(workflow.id);
  }

  it('a run with no steps is unknown(no_results), never a pass', async () => {
    const res = await run({ id: 'wf-empty', name: 'Empty', steps: [] });

    expect(res.status).toBe('completed');
    expect(res.outcome).toBe('unknown');
    expect(res.unknownCodes).toEqual(['no_results']);
    expect(res.outcomeCounts).toEqual({ passed: 0, failed: 0, unknown: 0 });
  });

  it('a run of one passing step passes', async () => {
    const res = await run({
      id: 'wf-one',
      name: 'One',
      steps: [{ id: 'c1', type: 'custom', handler: () => 'ok' }],
    });

    expect(res.outcome).toBe('passed');
    expect(res.outcomeCounts).toEqual({ passed: 1, failed: 0, unknown: 0 });
    expect(res.unknownCodes).toEqual([]);
    expect(res.steps[0]).toMatchObject({ outcome: 'passed' });
    expect(res.steps[0].code).toBeUndefined();
  });

  it('an assert step with expectedState: {} is unknown(no_expectation)', async () => {
    registerButton('btn');
    const res = await run({
      id: 'wf-assert-empty',
      name: 'Assert nothing',
      steps: [{ id: 'a1', type: 'assert', target: 'btn', expectedState: {} }],
    });

    expect(res.steps[0]).toMatchObject({ outcome: 'unknown', code: 'no_expectation' });
    expect(res.steps[0].unknownDetail).toMatch(/nothing to judge/);
    expect(res.outcome).toBe('unknown');
    expect(res.unknownCodes).toEqual(['no_expectation']);
    expect(res.status).toBe('completed');
  });

  it('an assert over an empty registry is unknown(producer_not_run)', async () => {
    const res = await run({
      id: 'wf-assert-unregistered',
      name: 'Assert over nothing',
      steps: [{ id: 'a1', type: 'assert', target: 'btn', expectedState: { enabled: true } }],
    });

    expect(res.steps[0]).toMatchObject({ outcome: 'unknown', code: 'producer_not_run' });
    expect(res.outcome).toBe('unknown');
    expect(res.unknownCodes).toEqual(['producer_not_run']);
  });

  it('an assert whose target is missing from a POPULATED registry fails', async () => {
    registerButton('present');
    const res = await run({
      id: 'wf-assert-missing',
      name: 'Assert a missing target',
      steps: [{ id: 'a1', type: 'assert', target: 'absent', expectedState: { enabled: true } }],
    });

    expect(res.steps[0].outcome).toBe('failed');
    expect(res.steps[0].code).toBeUndefined();
    expect(res.steps[0].error).toMatch(/Element not found for assertion: absent/);
    expect(res.outcome).toBe('failed');
    expect(res.status).toBe('failed');
  });

  it('an assert whose expectation holds passes, and one whose expectation is wrong fails', async () => {
    registerButton('btn');
    const pass = await run({
      id: 'wf-assert-holds',
      name: 'Assert holds',
      steps: [{ id: 'a1', type: 'assert', target: 'btn', expectedState: { enabled: true } }],
    });
    expect(pass.outcome).toBe('passed');

    const fail = await run({
      id: 'wf-assert-wrong',
      name: 'Assert wrong',
      steps: [{ id: 'a1', type: 'assert', target: 'btn', expectedState: { enabled: false } }],
    });
    expect(fail.steps[0].outcome).toBe('failed');
    expect(fail.outcome).toBe('failed');
  });

  it('an unknown step does not stop the run; a later step still runs', async () => {
    let ranAfter = false;
    const res = await run({
      id: 'wf-unknown-continues',
      name: 'Unknown then pass',
      steps: [
        { id: 'a1', type: 'assert', target: 'btn', expectedState: {} },
        {
          id: 'c2',
          type: 'custom',
          handler: () => {
            ranAfter = true;
            return 'ok';
          },
        },
      ],
    });

    expect(ranAfter).toBe(true);
    expect(res.steps.map((s) => s.outcome)).toEqual(['unknown', 'passed']);
    expect(res.outcome).toBe('unknown');
    expect(res.outcomeCounts).toEqual({ passed: 1, failed: 0, unknown: 1 });
    expect(res.status).toBe('completed');
  });

  it('a failed step stops the run and records every later step as unknown(not_attempted_by_policy)', async () => {
    let ranAfter = false;
    const res = await run({
      id: 'wf-fail-stops',
      name: 'Fail then two more',
      steps: [
        {
          id: 'c1',
          type: 'custom',
          handler: () => {
            throw new Error('boom');
          },
        },
        {
          id: 'c2',
          type: 'custom',
          handler: () => {
            ranAfter = true;
          },
        },
        { id: 'c3', type: 'custom', handler: () => 'ok' },
      ],
    });

    expect(ranAfter).toBe(false);
    expect(res.status).toBe('failed');
    expect(res.error).toBe('boom');
    expect(res.steps.map((s) => [s.stepId, s.outcome, s.code])).toEqual([
      ['c1', 'failed', undefined],
      ['c2', 'unknown', 'not_attempted_by_policy'],
      ['c3', 'unknown', 'not_attempted_by_policy'],
    ]);
    expect(res.outcome).toBe('failed');
    expect(res.outcomeCounts).toEqual({ passed: 0, failed: 1, unknown: 2 });
    expect(res.unknownCodes).toEqual(['not_attempted_by_policy']);
  });

  it('a cancelled run with one passed step is unknown and keeps status cancelled', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    registry.registerWorkflow({
      id: 'wf-cancel',
      name: 'Cancelled mid-run',
      steps: [
        {
          id: 'c1',
          type: 'custom',
          handler: async () => {
            await gate;
            return 'ok';
          },
        },
        { id: 'c2', type: 'custom', handler: () => 'ok' },
      ],
    });

    const pending = engine.run('wf-cancel');
    const [active] = await engine.listActiveRuns();
    expect(active).toBeDefined();
    expect(await engine.cancel(active.runId)).toBe(true);
    release();
    const res = await pending;

    expect(res.status).toBe('cancelled');
    expect(res.error).toBe('Workflow cancelled by user');
    expect(res.steps.map((s) => [s.stepId, s.outcome, s.code])).toEqual([
      ['c1', 'passed', undefined],
      ['c2', 'unknown', 'not_attempted_by_policy'],
    ]);
    expect(res.outcome).toBe('unknown');
    expect(res.unknownCodes).toEqual(['not_attempted_by_policy']);
  });

  it('a missing workflow id answers status failed, unknown(producer_not_run), with error set', async () => {
    const res = await engine.run('no-such-workflow');

    expect(res.status).toBe('failed');
    expect(res.outcome).toBe('unknown');
    expect(res.unknownCodes).toEqual(['producer_not_run']);
    expect(res.outcomeCounts).toEqual({ passed: 0, failed: 0, unknown: 0 });
    expect(res.error).toBe('Workflow not found: no-such-workflow');
    expect(res.steps).toEqual([]);
  });

  it('an engine that throws outside any step answers unknown(producer_failed), recording the unrun steps', async () => {
    // Composition captures a pre-snapshot before the first step; make that
    // capture throw so the engine fails outside every step.
    vi.spyOn(executor, 'getSnapshot').mockRejectedValue(new Error('snapshot unavailable'));
    const throwingEngine = new DefaultWorkflowEngine(registry, executor, {
      enableEffectComposition: true,
    });
    registry.registerWorkflow({
      id: 'wf-engine-throws',
      name: 'Engine throws',
      steps: [{ id: 'c1', type: 'custom', handler: () => 'ok' }],
    });

    const res = await throwingEngine.run('wf-engine-throws');

    expect(res.status).toBe('failed');
    expect(res.error).toBe('snapshot unavailable');
    expect(res.outcome).toBe('unknown');
    expect(res.steps.map((s) => [s.stepId, s.outcome, s.code])).toEqual([
      ['c1', 'unknown', 'not_attempted_by_policy'],
    ]);
    // For the SDK engine `outcomeCounts` counts `steps`; the engine failure is a
    // run-level code. (A runner-proxied run counts its one run-level verdict.)
    expect(res.outcomeCounts).toEqual({ passed: 0, failed: 0, unknown: 1 });
    expect(res.unknownCodes).toEqual(['not_attempted_by_policy', 'producer_failed']);
  });

  it('a run cancelled before the engine throws keeps status cancelled', async () => {
    let reject!: (e: Error) => void;
    vi.spyOn(executor, 'getSnapshot').mockReturnValue(
      new Promise((_, r) => {
        reject = r;
      })
    );
    const throwingEngine = new DefaultWorkflowEngine(registry, executor, {
      enableEffectComposition: true,
    });
    registry.registerWorkflow({
      id: 'wf-cancel-then-throw',
      name: 'Cancel then throw',
      steps: [{ id: 'c1', type: 'custom', handler: () => 'ok' }],
    });

    const pending = throwingEngine.run('wf-cancel-then-throw');
    const [active] = await throwingEngine.listActiveRuns();
    expect(await throwingEngine.cancel(active.runId)).toBe(true);
    reject(new Error('snapshot unavailable'));
    const res = await pending;

    expect(res.status).toBe('cancelled');
    expect(res.error).toBe('Workflow cancelled by user');
    expect(res.outcome).toBe('unknown');
    expect(res.steps).toHaveLength(1);
    expect(res.steps[0]).toMatchObject({ outcome: 'unknown', code: 'not_attempted_by_policy' });
  });

  it('a run polled mid-way is unknown(not_reported), however its steps so far went', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    registry.registerWorkflow({
      id: 'wf-poll',
      name: 'Polled mid-run',
      steps: [
        { id: 'c1', type: 'custom', handler: () => 'ok' },
        {
          id: 'c2',
          type: 'custom',
          handler: async () => {
            await gate;
            return 'ok';
          },
        },
      ],
    });

    const pending = engine.run('wf-poll');
    // Let step 1 finish and step 2 start.
    await vi.waitFor(async () => {
      const [active] = await engine.listActiveRuns();
      expect(active.steps).toHaveLength(1);
    });
    const [active] = await engine.listActiveRuns();
    const polled = await engine.getRunStatus(active.runId);

    expect(polled?.status).toBe('running');
    expect(polled?.steps.map((s) => s.outcome)).toEqual(['passed']);
    expect(polled?.outcome).toBe('unknown');
    expect(polled?.unknownCodes).toEqual(['not_reported']);
    expect(polled?.outcomeCounts).toEqual({ passed: 1, failed: 0, unknown: 0 });
    expect(active.outcome).toBe('unknown');

    release();
    const done = await pending;
    expect(done.outcome).toBe('passed');
    expect(done.unknownCodes).toEqual([]);
  });

  it('a run cancelled mid-step and polled before the step returns is not a pass', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    registry.registerWorkflow({
      id: 'wf-cancel-poll',
      name: 'Cancel, then poll',
      steps: [
        { id: 'c1', type: 'custom', handler: () => 'ok' },
        {
          id: 'c2',
          type: 'custom',
          handler: async () => {
            await gate;
            return 'ok';
          },
        },
        { id: 'c3', type: 'custom', handler: () => 'ok' },
      ],
    });

    const pending = engine.run('wf-cancel-poll');
    await vi.waitFor(async () => {
      const [active] = await engine.listActiveRuns();
      expect(active.steps).toHaveLength(1);
    });
    const [active] = await engine.listActiveRuns();
    expect(await engine.cancel(active.runId)).toBe(true);
    const polled = await engine.getRunStatus(active.runId);

    expect(polled?.status).toBe('cancelled');
    expect(polled?.steps.map((s) => s.outcome)).toEqual(['passed']);
    expect(polled?.outcome).toBe('unknown');
    expect(polled?.unknownCodes).toEqual(['not_reported', 'not_attempted_by_policy']);

    release();
    const done = await pending;
    expect(done.status).toBe('cancelled');
    expect(done.outcome).toBe('unknown');
  });

  it('a cancelled run whose every step passed is still unknown(not_attempted_by_policy)', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    registry.registerWorkflow({
      id: 'wf-cancel-last',
      name: 'Cancelled during its last step',
      steps: [
        {
          id: 'c1',
          type: 'custom',
          handler: async () => {
            await gate;
            return 'ok';
          },
        },
      ],
    });

    const pending = engine.run('wf-cancel-last');
    const [active] = await engine.listActiveRuns();
    expect(await engine.cancel(active.runId)).toBe(true);
    release();
    const res = await pending;

    expect(res.status).toBe('cancelled');
    expect(res.steps.map((s) => s.outcome)).toEqual(['passed']);
    expect(res.outcomeCounts).toEqual({ passed: 1, failed: 0, unknown: 0 });
    expect(res.outcome).toBe('unknown');
    expect(res.unknownCodes).toEqual(['not_attempted_by_policy']);
  });

  it("an engine error after a failed step keeps the step's error first", async () => {
    // The failed step carries a signature, so the stop-on-failure branch runs
    // composition verification, whose post-snapshot capture then throws.
    const real = executor.getSnapshot.bind(executor);
    vi.spyOn(executor, 'getSnapshot')
      .mockImplementationOnce(real)
      .mockRejectedValueOnce(new Error('post-snapshot unavailable'));
    const composingEngine = new DefaultWorkflowEngine(registry, executor, {
      enableEffectComposition: true,
      signatureRegistry: {
        resolve: () => ({
          predicts: () => ({}),
          scope: {},
          reversibility: 'reversible',
          settleMs: 0,
        }),
        resolveComponentSignature: () => undefined,
      },
    });
    registry.registerWorkflow({
      id: 'wf-fail-then-engine',
      name: 'Fail, then the engine throws',
      steps: [{ id: 'e1', type: 'element-action', target: 'absent', action: 'click' }],
    });

    const res = await composingEngine.run('wf-fail-then-engine');

    expect(res.status).toBe('failed');
    expect(res.steps[0].outcome).toBe('failed');
    const stepError = res.steps[0].error ?? '';
    expect(stepError).not.toBe('');
    expect(res.error).toBe(
      `${stepError}; the workflow engine then failed: post-snapshot unavailable`
    );
    expect(res.outcome).toBe('failed');
    expect(res.unknownCodes).toEqual(['producer_failed']);
  });

  // ── Review round 4 ─────────────────────────────────────────────────────────

  it('an assert step with NO expectedState is a malformed step: failed, the run stopped', async () => {
    registerButton('btn');
    const res = await run({
      id: 'wf-assert-absent',
      name: 'Assert without expectation',
      steps: [
        { id: 'a1', type: 'assert', target: 'btn' },
        { id: 'c1', type: 'custom', handler: () => 'ok' },
      ],
    });

    expect(res.steps.map((s) => [s.stepId, s.outcome, s.code])).toEqual([
      ['a1', 'failed', undefined],
      ['c1', 'unknown', 'not_attempted_by_policy'],
    ]);
    expect(res.steps[0].error).toBe('Assert step requires target and expectedState');
    expect(res.outcome).toBe('failed');
  });

  it('a custom step resolving { success: false } is failed and stops the run', async () => {
    const res = await run({
      id: 'wf-custom-false',
      name: 'Custom refusal',
      steps: [
        { id: 'c1', type: 'custom', handler: () => ({ success: false, error: 'nope' }) },
        { id: 'c2', type: 'custom', handler: () => 'ok' },
      ],
    });

    expect(res.steps.map((s) => [s.stepId, s.outcome])).toEqual([
      ['c1', 'failed'],
      ['c2', 'unknown'],
    ]);
    expect(res.steps[0].error).toBe('nope');
    expect(res.error).toBe('nope');
    expect(res.outcome).toBe('failed');
  });

  it('a custom step resolving a three-state outcome is taken at its word', async () => {
    const res = await run({
      id: 'wf-custom-outcome',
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
      ],
    });

    expect(res.steps.map((s) => [s.stepId, s.outcome, s.code])).toEqual([
      ['c1', 'passed', undefined],
      ['c2', 'unknown', 'input_missing'],
      ['c3', 'unknown', 'not_reported'],
      ['c4', 'failed', undefined],
    ]);
    expect(res.steps[3].error).toBe('drifted');
    expect(res.outcome).toBe('failed');
  });

  it("a step that fails while the run is being cancelled appends its error to the cancellation's", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    registry.registerWorkflow({
      id: 'wf-cancel-fail',
      name: 'Cancelled, then the step fails',
      steps: [
        {
          id: 'c1',
          type: 'custom',
          handler: async () => {
            await gate;
            throw new Error('step broke');
          },
        },
        { id: 'c2', type: 'custom', handler: () => 'ok' },
      ],
    });

    const pending = engine.run('wf-cancel-fail');
    const [active] = await engine.listActiveRuns();
    expect(await engine.cancel(active.runId)).toBe(true);
    release();
    const res = await pending;

    expect(res.status).toBe('cancelled');
    expect(res.outcome).toBe('failed');
    expect(res.error).toBe('Workflow cancelled by user; step c1 then failed: step broke');
  });

  it('a run polled with its first step in flight keeps no_results beside not_reported, and is listed active after cancel', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    registry.registerWorkflow({
      id: 'wf-zero-poll',
      name: 'First step in flight',
      steps: [
        {
          id: 'c1',
          type: 'custom',
          handler: async () => {
            await gate;
            return 'ok';
          },
        },
      ],
    });

    const pending = engine.run('wf-zero-poll');
    const [active] = await engine.listActiveRuns();
    expect(active.steps).toHaveLength(0);
    expect(active.outcome).toBe('unknown');
    expect(active.unknownCodes).toEqual(['no_results', 'not_reported']);

    // Cancelled while its step is in flight, the run has not finished: it is
    // still active.
    expect(await engine.cancel(active.runId)).toBe(true);
    const stillActive = await engine.listActiveRuns();
    expect(stillActive.map((r) => [r.runId, r.status])).toEqual([[active.runId, 'cancelled']]);

    release();
    await pending;
    expect(await engine.listActiveRuns()).toEqual([]);
  });

  it('a custom step resolving an outcome the engine cannot read is unknown(not_reported), never a pass', async () => {
    const res = await run({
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
});
