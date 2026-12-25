/**
 * Which cause a `Partial` composition names (review follow-up of ui-bridge#778,
 * plan 2026-12-05-ui-bridge-dom-hit-test-that-sampled-nothing-reads-visible,
 * Phase 2): `hit_test_unmeasurable` only when an unmeasured visibility left
 * something unread, never because one was merely listed in `unobservable`.
 *
 * The real composer and verifier run; the page is scripted through the
 * executor's snapshots. `workflow-composition-cap.test.ts` drives each
 * composition outcome directly.
 */

import { describe, expect, it, vi } from 'vitest';
import { makeElementState } from '../../core/__fixtures__/element-builders';
import { UIBridgeRegistry } from '../../core/registry';
import type { ElementState } from '../../core/types';
import { makeControlSnapshot } from '../__fixtures__/control-snapshot';
import { DefaultActionExecutor } from '../action-executor';
import type { EffectSignature, PredictedDelta } from '../effect-types';
import type { ControlSnapshot } from '../types';
import { DefaultWorkflowEngine } from '../workflow-engine';

const BOX = { x: 0, y: 0, width: 10, height: 10, top: 0, right: 10, bottom: 10, left: 0 };
const VISIBLE: Partial<ElementState> = { visible: true, rect: BOX };
const UNMEASURED: Partial<ElementState> = {
  visible: false,
  visibilityReason: 'unmeasured',
  rect: BOX,
};

type Page = Record<string, Partial<ElementState>>;

function pageOf(states: Page): ControlSnapshot {
  return makeControlSnapshot({
    elements: Object.entries(states).map(([id, state]) => ({
      id,
      type: 'button',
      actions: ['click'],
      state: makeElementState(state),
      registeredAt: 0,
      mounted: true,
    })),
  });
}

/** Run a one-click workflow predicting `predicted` in `scopeIds`, over a page going `before` → `after`. */
async function runOver(predicted: PredictedDelta, scopeIds: string[], before: Page, after: Page) {
  const registry = new UIBridgeRegistry();
  registry.registerWorkflow({
    id: 'wf',
    name: 'wf',
    steps: [{ id: 's1', type: 'element-action', target: 'btn', action: 'click' }],
  });
  const executor = new DefaultActionExecutor(registry);
  let clicked = false;
  vi.spyOn(executor, 'getSnapshot').mockImplementation(async () =>
    pageOf(clicked ? after : before)
  );
  vi.spyOn(executor, 'executeAction').mockImplementation(async () => {
    clicked = true;
    return { success: true, durationMs: 0, timestamp: 0 };
  });
  const signature: EffectSignature = {
    predicts: () => predicted,
    scope: { elementIds: scopeIds },
    reversibility: 'reversible',
    provenance: 'declared',
  };
  const engine = new DefaultWorkflowEngine(registry, executor, {
    enableEffectComposition: true,
    signatureRegistry: { resolve: () => signature, resolveComponentSignature: () => undefined },
  });
  const res = await engine.run('wf');
  expect(res.compositionVerification?.outcome).toBe('Partial');
  expect(res.compositionVerification?.unobservable.map((u) => u.elementId)).toEqual(['Y']);
  return res.unknownCodes;
}

const HIDES_X = { criteria: { id: 'X' }, expect: { visible: false } };
const HIDES_Y = { criteria: { id: 'Y' }, expect: { visible: false } };
const HIDDEN: Partial<ElementState> = { visible: false, visibilityReason: 'hidden', rect: BOX };

describe('the cause a Partial composition names', () => {
  it('a scope miss beside a permitted unmeasured change is input_missing alone', async () => {
    const codes = await runOver(
      { elementsModify: [HIDES_X], mayChange: [{ criteria: { id: 'Y' } }] },
      ['elsewhere'],
      { X: VISIBLE, Y: VISIBLE },
      { X: HIDDEN, Y: UNMEASURED }
    );
    expect(codes).toEqual(['input_missing']);
  });

  it('a predicted change left unmeasured in scope is hit_test_unmeasurable alone', async () => {
    const codes = await runOver(
      { elementsModify: [HIDES_Y] },
      ['Y'],
      { Y: VISIBLE },
      { Y: UNMEASURED }
    );
    expect(codes).toEqual(['hit_test_unmeasurable']);
  });

  it('an unpredicted unmeasured change beside a scope miss names both', async () => {
    const codes = await runOver(
      { elementsModify: [HIDES_X] },
      ['elsewhere'],
      { X: VISIBLE, Y: VISIBLE },
      { X: HIDDEN, Y: UNMEASURED }
    );
    expect(codes).toEqual(['hit_test_unmeasurable', 'input_missing']);
  });
});
