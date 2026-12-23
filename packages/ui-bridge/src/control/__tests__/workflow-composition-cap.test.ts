/**
 * The workflow-level composition check caps the run's verdict (plan
 * 2026-11-07-an-sdk-contract-never-counts-a-skipped-check-as-passed, Phase 2,
 * review round 3): the engine's own evidence that the WHOLE run did not do only
 * what its steps predicted outranks the steps' passes. `Failure`,
 * `Contradiction` and `Surprise` make the run `failed`; `Partial` caps it at
 * `unknown`, with `hit_test_unmeasurable` when a visibility was not measured and
 * `input_missing` otherwise; `Confirmed` leaves the fold alone.
 *
 * `computeVerification` is replaced so each composition outcome can be driven
 * directly; the end-to-end Surprise and Confirmed cases are in
 * `workflow-composition.test.ts`.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const composition = vi.hoisted(() => ({
  outcome: 'Confirmed',
  unobservable: [] as Array<{ elementId: string; property: 'visible'; side: 'post' }>,
  scopeMiss: false,
  /** Called while the composition check runs, i.e. before the run has finished. */
  during: undefined as (() => void) | undefined,
}));

vi.mock('../effect-containment', async (importOriginal) => {
  const original = await importOriginal<typeof import('../effect-containment')>();
  return {
    ...original,
    predictsOutsideScope: () => composition.scopeMiss,
    computeVerification: () => {
      composition.during?.();
      return { outcome: composition.outcome, unobservable: composition.unobservable };
    },
  };
});

import { UIBridgeRegistry } from '../../core/registry';
import { DefaultActionExecutor } from '../action-executor';
import { DefaultWorkflowEngine } from '../workflow-engine';
import { resetGlobalActionWindowRegistry } from '../action-window-registry';
import { resetGlobalEffectStore } from '../effect-store';

describe('composition caps the workflow run verdict', () => {
  let registry: UIBridgeRegistry;
  let container: HTMLDivElement;

  beforeEach(() => {
    registry = new UIBridgeRegistry();
    container = document.createElement('div');
    document.body.appendChild(container);
    resetGlobalActionWindowRegistry();
    resetGlobalEffectStore();
    const btn = document.createElement('button');
    btn.setAttribute('data-testid', 'btn');
    container.appendChild(btn);
    registry.registerElement('btn', btn, { type: 'button', label: 'btn', reveals: ['panel'] });
    registry.registerWorkflow({
      id: 'wf',
      name: 'wf',
      steps: [{ id: 's1', type: 'element-action', target: 'btn', action: 'click' }],
    });
  });

  afterEach(() => {
    composition.during = undefined;
    composition.unobservable = [];
    composition.scopeMiss = false;
    document.body.removeChild(container);
    resetGlobalActionWindowRegistry();
    resetGlobalEffectStore();
  });

  async function runWith(outcome: string) {
    composition.outcome = outcome;
    const engine = new DefaultWorkflowEngine(registry, new DefaultActionExecutor(registry), {
      enableEffectComposition: true,
    });
    const res = await engine.run('wf');
    expect(res.steps.map((s) => s.outcome)).toEqual(['passed']);
    expect(res.compositionVerification?.outcome).toBe(outcome);
    return res;
  }

  it('Confirmed leaves the passed fold alone', async () => {
    const res = await runWith('Confirmed');
    expect(res.outcome).toBe('passed');
    expect(res.unknownCodes).toEqual([]);
    expect(res.error).toBeUndefined();
  });

  for (const outcome of ['Failure', 'Contradiction', 'Surprise']) {
    it(`${outcome} makes the run failed though every step passed`, async () => {
      const res = await runWith(outcome);
      expect(res.outcome).toBe('failed');
      expect(res.outcomeCounts).toEqual({ passed: 1, failed: 0, unknown: 0 });
      expect(res.error).toBe(`the workflow's composed effect verification read ${outcome}`);
    });
  }

  it('a run polled while its composition check is running is not yet completed (review round 9)', async () => {
    composition.outcome = 'Confirmed';
    const engine = new DefaultWorkflowEngine(registry, new DefaultActionExecutor(registry), {
      enableEffectComposition: true,
    });
    let polled: Promise<Awaited<ReturnType<typeof engine.listActiveRuns>>> | undefined;
    // `listActiveRuns` reads the run synchronously, so this is the run as a
    // poll would see it mid-composition.
    composition.during = () => {
      polled = engine.listActiveRuns();
    };
    const res = await engine.run('wf');

    const during = await polled;
    expect(during).toHaveLength(1);
    expect(during?.[0]).toMatchObject({ status: 'running', outcome: 'unknown' });
    expect(res).toMatchObject({ status: 'completed', outcome: 'passed' });
  });

  it('Partial caps the run at unknown(input_missing)', async () => {
    const res = await runWith('Partial');
    expect(res.outcome).toBe('unknown');
    expect(res.unknownCodes).toEqual(['input_missing']);
  });

  it('Partial over an unmeasured visibility caps it at unknown(hit_test_unmeasurable)', async () => {
    composition.unobservable = [{ elementId: 'panel', property: 'visible', side: 'post' }];
    const res = await runWith('Partial');
    expect(res.outcome).toBe('unknown');
    expect(res.unknownCodes).toEqual(['hit_test_unmeasurable']);
  });

  it('Partial over both an unmeasured visibility and a scope miss names both', async () => {
    composition.unobservable = [{ elementId: 'panel', property: 'visible', side: 'post' }];
    composition.scopeMiss = true;
    const res = await runWith('Partial');
    expect(res.unknownCodes).toEqual(['hit_test_unmeasurable', 'input_missing']);
  });
});
