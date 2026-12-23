/**
 * The containment check sees every change — the display caps do not reach it.
 *
 * Plan `2026-12-01-ui-bridge-verifies-an-overlay-without-the-product-hiding-the-page`,
 * Phase 3 (design decision D2). `computeDiff` keeps `maxModifications` (20)
 * and the snapshot keeps `maxElements` (500) as DISPLAY limits only. Before
 * this, the verifier fed the capped diff of capped snapshots into O ⊆ P, so a
 * change past the 20th modification, or on an element past the 500th, was
 * invisible and an action with unpredicted changes could read `Confirmed`.
 *
 * Driven through the real executor's component-action path (the arming path:
 * `executeComponentAction` → `EffectVerifier.verifyAction`), the real
 * workflow engine's composition verification, and the real background
 * observer, against a jsdom DOM.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { UIBridgeRegistry } from '../core/registry';
import { scrubContentRequired, verdictFromState } from '../core/redaction';
import { DefaultActionExecutor } from './action-executor';
import { DefaultWorkflowEngine } from './workflow-engine';
import {
  getGlobalActionWindowRegistry,
  resetGlobalActionWindowRegistry,
} from './action-window-registry';
import { resetGlobalEffectStore } from './effect-store';
import { BackgroundObserver } from '../ai/background-observer';
import { computeDiff } from '../ai/semantic-diff';
import { createSnapshotManager } from '../ai/semantic-snapshot';
import { makeSemanticSnapshotManager } from '../ai/__fixtures__/semantic-snapshot-manager';
import type { ControlSnapshot } from './types';
import { makeControlSnapshot } from './__fixtures__/control-snapshot';
import type { AIDiscoveredElement, SemanticSnapshot } from '../ai/types';
import type { EffectSignature, PredictedDelta } from './effect-types';
import type { SignatureLookup } from './effect-signatures';
import type { Workflow } from '../core/types';

// SemanticSnapshot fixture fields are minted the way convertElement
// (ai/semantic-snapshot.ts) mints them: through the content scrubber against
// the verdict of the element's state, which here carries no redaction stamp.
const NOT_REDACTED = verdictFromState({});

describe('effect containment is uncapped', () => {
  let registry: UIBridgeRegistry;
  let container: HTMLDivElement;

  beforeEach(() => {
    registry = new UIBridgeRegistry();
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

  /** Register `n` buttons `item-0 … item-(n-1)`, in snapshot order. */
  function registerButtons(n: number): HTMLButtonElement[] {
    const out: HTMLButtonElement[] = [];
    for (let i = 0; i < n; i++) {
      const el = document.createElement('button');
      el.setAttribute('data-testid', `item-${i}`);
      container.appendChild(el);
      registry.registerElement(`item-${i}`, el, { type: 'button', label: `item-${i}` });
      out.push(el);
    }
    return out;
  }

  /** Predict `enabled: false` on each listed id. */
  function disables(ids: string[]): PredictedDelta {
    return {
      elementsModify: ids.map((id) => ({ criteria: { id }, expect: { enabled: false } })),
    };
  }

  function signature(predicted: PredictedDelta): EffectSignature {
    return { predicts: () => predicted, scope: {}, reversibility: 'reversible', settleMs: 0 };
  }

  const firstIds = (n: number) => Array.from({ length: n }, (_, i) => `item-${i}`);

  /**
   * A 600-element jsdom capture takes ~13 s on a quiet box (each element's
   * state is computed from the DOM); the suite's 30 s default is not enough
   * headroom on a loaded CI runner.
   */
  const LARGE_PAGE_TIMEOUT_MS = 120_000;

  describe('the action verifier (executeComponentAction)', () => {
    it('25 modifications with 5 unpredicted reads Surprise', async () => {
      const buttons = registerButtons(25);
      registry.registerComponent('bulk', {
        name: 'Bulk',
        actions: [
          {
            id: 'disable-all',
            // Predicts the first 20 — exactly what a 20-change cap would show.
            signature: signature(disables(firstIds(20))),
            handler: () => {
              for (const b of buttons) b.disabled = true;
              return 'done';
            },
          },
        ],
      });
      const executor = new DefaultActionExecutor(registry, undefined, {
        enableEffectVerification: true,
      });

      const res = await executor.executeComponentAction('bulk', { action: 'disable-all' });

      const v = res.effectVerification;
      expect(v).toBeDefined();
      expect(v?.observed.modified).toHaveLength(25);
      expect(v?.containment.predictedSubsetObserved).toBe(true);
      expect(v?.containment.observedSubsetPredicted).toBe(false);
      expect(v?.outcome).toBe('Surprise');
    });

    it(
      'unpredicted change at index 550 of 600 reads Surprise',
      async () => {
        const buttons = registerButtons(600);
        registry.registerComponent('far', {
          name: 'Far',
          actions: [
            {
              id: 'touch-550',
              signature: signature({}),
              handler: () => {
                buttons[550].disabled = true;
                return 'done';
              },
            },
          ],
        });
        const executor = new DefaultActionExecutor(registry, undefined, {
          enableEffectVerification: true,
        });

        const res = await executor.executeComponentAction('far', { action: 'touch-550' });

        const v = res.effectVerification;
        expect(v?.observed.modified.map((m) => m.elementId)).toEqual(['item-550']);
        expect(v?.outcome).toBe('Surprise');
      },
      LARGE_PAGE_TIMEOUT_MS
    );
  });

  describe('workflow composition (DefaultWorkflowEngine)', () => {
    /**
     * A one-step workflow: clicking `trigger` runs `effect`, and the engine's
     * composition signature (`predicted`) is the only prediction checked.
     */
    async function runComposed(effect: () => void, predicted: PredictedDelta) {
      const trigger = document.createElement('button');
      trigger.setAttribute('data-testid', 'trigger');
      container.appendChild(trigger);
      registry.registerElement('trigger', trigger, { type: 'button', label: 'trigger' });
      trigger.addEventListener('click', effect);
      const workflow: Workflow = {
        id: 'wf-bulk',
        name: 'Bulk',
        steps: [{ id: 's1', type: 'element-action', target: 'trigger', action: 'click' }],
      };
      registry.registerWorkflow(workflow);
      const lookup: SignatureLookup = {
        resolve: (action: string) => (action === 'click' ? signature(predicted) : undefined),
        // No component actions here, so the Phase 5 arm honestly answers `undefined`.
        resolveComponentSignature: () => undefined,
      };
      const executor = new DefaultActionExecutor(registry);
      const engine = new DefaultWorkflowEngine(registry, executor, {
        enableEffectComposition: true,
        signatureRegistry: lookup,
      });
      const res = await engine.run('wf-bulk');
      // Every step passed; the run's own outcome is capped by the composition.
      expect(res.steps.every((s) => s.outcome === 'passed')).toBe(true);
      return res.compositionVerification;
    }

    it('25 modifications with 5 unpredicted reads Surprise (composition)', async () => {
      const buttons = registerButtons(25);
      const v = await runComposed(
        () => {
          for (const b of buttons) b.disabled = true;
        },
        disables(firstIds(20))
      );

      // The click also focuses the trigger (a change no signature here names).
      expect(v?.observed.modified.filter((m) => m.elementId !== 'trigger')).toHaveLength(25);
      expect(v?.outcome).toBe('Surprise');
    });

    it(
      '600 registered elements with one unpredicted change at index 550 reads Surprise (composition)',
      async () => {
        const buttons = registerButtons(600);
        const v = await runComposed(() => {
          buttons[550].disabled = true;
        }, {});

        const ids = v?.observed.modified.map((m) => m.elementId).filter((id) => id !== 'trigger');
        expect(ids).toEqual(['item-550']);
        expect(v?.outcome).toBe('Surprise');
      },
      LARGE_PAGE_TIMEOUT_MS
    );
  });

  describe('the display caps still apply where they belong, and say so', () => {
    it('computeDiff caps changes.modified at 20 and reports the total', () => {
      registerButtons(25);
      const manager = createSnapshotManager();
      const before = manager.createSnapshot(registry.createSnapshot() as ControlSnapshot);
      for (const el of container.querySelectorAll('button')) el.disabled = true;
      const after = manager.createSnapshot(registry.createSnapshot() as ControlSnapshot);

      const capped = computeDiff(before, after);
      expect(capped.changes.modified).toHaveLength(20);
      expect(capped.modifiedTotal).toBe(25);
      expect(capped.modifiedTruncated).toBe(true);

      const full = computeDiff(before, after, { maxModifications: Infinity });
      expect(full.changes.modified).toHaveLength(25);
      expect(full.modifiedTotal).toBe(25);
      expect(full.modifiedTruncated).toBe(false);
    });

    it(
      'a default snapshot keeps 500 elements and reports the truncation',
      () => {
        registerButtons(600);
        const control = registry.createSnapshot() as ControlSnapshot;

        const capped = createSnapshotManager().createSnapshot(control);
        expect(capped.elements).toHaveLength(500);
        expect(capped.elementsTotal).toBe(600);
        expect(capped.elementsTruncated).toBe(true);

        const full = createSnapshotManager({ maxElements: Infinity }).createSnapshot(control);
        expect(full.elements).toHaveLength(600);
        expect(full.elementsTotal).toBe(600);
        expect(full.elementsTruncated).toBe(false);
      },
      LARGE_PAGE_TIMEOUT_MS
    );
  });
});

describe('the background observer records every change past the display cap', () => {
  let next: SemanticSnapshot;
  let observer: BackgroundObserver;
  let captured: number;

  function element(id: string, enabled: boolean): AIDiscoveredElement {
    return {
      id,
      type: 'button',
      label: scrubContentRequired(id, NOT_REDACTED),
      tagName: 'button',
      actions: ['click'],
      state: {
        visible: true,
        enabled,
        disabled: false,
        ariaDisabled: false,
        ariaBusy: false,
        focused: false,
        rect: { x: 0, y: 0, width: 10, height: 10, top: 0, right: 10, bottom: 10, left: 0 },
        textContent: scrubContentRequired(id, NOT_REDACTED),
      },
      registered: true,
      description: scrubContentRequired(id, NOT_REDACTED),
      aliases: [],
      suggestedActions: [],
      category: 'interactive',
    };
  }

  function page(enabled: boolean): SemanticSnapshot {
    const elements = Array.from({ length: 25 }, (_, i) => element(`item-${i}`, enabled));
    return {
      timestamp: 0,
      snapshotId: `obs-${enabled}`,
      page: { url: 'http://localhost/a', title: 't', activeModals: [] },
      elements,
      elementsTotal: elements.length,
      elementsTruncated: false,
      forms: [],
      visibilityUnmeasured: [],
      activeModals: [],
      summary: 's',
      elementCounts: {},
    };
  }

  beforeEach(async () => {
    resetGlobalActionWindowRegistry();
    captured = 0;
    observer = new BackgroundObserver(
      {
        snapshotManager: makeSemanticSnapshotManager(() => next),
        createControlSnapshot: () => makeControlSnapshot(),
        onCapture: async () => {
          captured += 1;
        },
      },
      { minCaptureIntervalMs: 1_000_000_000, maxCaptureIntervalMs: 1_000_000_000 }
    );
    next = page(true);
    observer.start();
    await vi.waitFor(() => expect(captured).toBe(1));
  });

  afterEach(() => {
    observer.stop();
    resetGlobalActionWindowRegistry();
  });

  it('a 25th modified element is recorded into the open window', async () => {
    const windows = getGlobalActionWindowRegistry();
    const h = windows.beginAction('req-cap', 'click', Date.now());
    next = page(false);
    // Element access reaches the private tick without widening the observer's type.
    await observer['tick']();

    const ids = windows.concurrentObservations(h).changes.map((c) => c.elementId);
    expect(ids).toHaveLength(25);
    expect(ids).toContain('item-24');
    windows.end(h);
  });
});
