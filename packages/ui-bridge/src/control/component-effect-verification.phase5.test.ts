/**
 * Phase 5 — end-to-end effect verification through `executeComponentAction`.
 *
 * Plan: `2026-09-04-effect-calculus-joins-the-component-action-registry`,
 * Phase 5.
 *
 * `ComponentActionResponse` had no verification field at all before this, so
 * the component surface was outside the calculus no matter what an author
 * declared. These tests drive the real executor and assert on what comes back
 * and what lands in the effect store.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { UIBridgeRegistry } from '../core/registry';
import { DefaultActionExecutor } from './action-executor';
import {
  createDefaultSignatureRegistry,
  createInferredSignatureRegistry,
  type SignatureLookup,
} from './effect-signatures';
import {
  getGlobalActionWindowRegistry,
  resetGlobalActionWindowRegistry,
  type ConcurrentChange,
} from './action-window-registry';
import { resetGlobalEffectStore, getGlobalEffectStore } from './effect-store';
import type { EffectSignature, PredictedDelta } from './effect-types';
import type { InferredSignatureEntry, InferredSignatureTable } from './effect-inference';

describe('Phase 5 — component-action effect verification', () => {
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

  /** A handler that makes `revealId` appear and registers it. */
  function reveal(revealId: string): () => string {
    return () => {
      const el = document.createElement('div');
      el.setAttribute('data-testid', revealId);
      container.appendChild(el);
      registry.registerElement(revealId, el, { type: 'menu', label: revealId });
      return 'done';
    };
  }

  function appearSignature(id: string, overrides: Partial<EffectSignature> = {}): EffectSignature {
    return {
      predicts: (): PredictedDelta => ({ elementsAppear: [{ id }] }),
      scope: { elementIds: [id] },
      reversibility: 'reversible',
      settleMs: 0,
      ...overrides,
    };
  }

  it('no signature, flag off — no verification, behaviour unchanged', async () => {
    const executor = new DefaultActionExecutor(registry);
    registry.registerComponent('drawer', {
      name: 'Drawer',
      actions: [{ id: 'open', handler: reveal('panel-none') }],
    });

    const res = await executor.executeComponentAction('drawer', { action: 'open' });

    expect(res.success).toBe(true);
    expect(res.result).toBe('done');
    expect(res.effectVerification).toBeUndefined();
    expect(getGlobalEffectStore().size).toBe(0);
  });

  it('a DECLARED signature verifies with no server-wide switch flipped', async () => {
    // [policy: capability-ships-enabled] — a prediction nobody verifies is not
    // a prediction. Declaring one is itself the opt-in.
    const executor = new DefaultActionExecutor(registry);
    registry.registerComponent('drawer', {
      name: 'Drawer',
      actions: [
        {
          id: 'open',
          effect: 'write',
          signature: appearSignature('panel-declared'),
          handler: reveal('panel-declared'),
        },
      ],
    });

    const res = await executor.executeComponentAction('drawer', { action: 'open' });

    expect(res.success).toBe(true);
    expect(res.effectVerification).toBeDefined();
    expect(res.effectVerification?.outcome).toBe('Confirmed');
  });

  it('verifyEffect: false declines the cost even for a declared signature', async () => {
    const executor = new DefaultActionExecutor(registry);
    registry.registerComponent('drawer', {
      name: 'Drawer',
      actions: [
        {
          id: 'open',
          signature: appearSignature('panel-declined'),
          handler: reveal('panel-declined'),
        },
      ],
    });

    const res = await executor.executeComponentAction('drawer', {
      action: 'open',
      verifyEffect: false,
    });

    expect(res.success).toBe(true);
    expect(res.effectVerification).toBeUndefined();
  });

  // The relay and server hops hand `verifyEffect` on unchecked, so the gate is
  // where a non-boolean must be refused as an instruction. A signature resolves
  // here without being declared on the action and the executor-wide flag is
  // off, which leaves `verifyEffect` as the only switch.
  it('only a boolean true turns verification on: "true" and 1 do not', async () => {
    const lookup: SignatureLookup = {
      resolve: () => undefined,
      resolveComponentSignature: (componentId, actionId) =>
        componentId === 'drawer' && actionId === 'open' ? appearSignature('panel-gate') : undefined,
    };
    const executor = new DefaultActionExecutor(registry, undefined, {
      signatureRegistry: lookup,
    });
    registry.registerComponent('drawer', {
      name: 'Drawer',
      actions: [{ id: 'open', handler: reveal('panel-gate') }],
    });

    // Control: the boolean does verify, so each absence below is the gate's.
    const control = await executor.executeComponentAction('drawer', {
      action: 'open',
      verifyEffect: true,
    });
    expect(control.effectVerification).toBeDefined();

    for (const verifyEffect of ['true', 1]) {
      const res = await executor.executeComponentAction('drawer', {
        action: 'open',
        // type-boundary: the subject is a truthy non-boolean flag from an untyped caller, which `verifyEffect: boolean` forbids
        verifyEffect: verifyEffect as unknown as boolean,
      });

      expect(res.success).toBe(true);
      expect(res.effectVerification).toBeUndefined();
    }
  });

  it('a wrong prediction is DATA, not a failure — the action still succeeds', async () => {
    const executor = new DefaultActionExecutor(registry);
    registry.registerComponent('drawer', {
      name: 'Drawer',
      actions: [
        {
          id: 'open',
          // Predicts an element that never appears.
          signature: appearSignature('never-appears'),
          handler: reveal('panel-other'),
        },
      ],
    });

    const res = await executor.executeComponentAction('drawer', { action: 'open' });

    expect(res.success).toBe(true);
    expect(res.result).toBe('done');
    expect(res.effectVerification?.outcome).not.toBe('Confirmed');
  });

  it('the record carries componentId and the coarse effect, and no elementId', async () => {
    const executor = new DefaultActionExecutor(registry);
    registry.registerComponent('invoice-row', {
      name: 'Invoice Row',
      actions: [
        {
          id: 'delete',
          effect: 'destructive',
          signature: appearSignature('deleted-toast'),
          handler: reveal('deleted-toast'),
        },
      ],
    });

    await executor.executeComponentAction('invoice-row', {
      action: 'delete',
      requestId: 'req-7',
    });

    const [record] = getGlobalEffectStore().getRecent();
    expect(record.componentId).toBe('invoice-row');
    expect(record.elementId).toBeUndefined();
    expect(record.action).toBe('delete');
    expect(record.effect).toBe('destructive');
    expect(record.requestId).toBe('req-7');
    expect(record.disagreement).toBeUndefined();
  });

  it('an UNANNOTATED action records effect as undefined — never verb-mapped', async () => {
    const executor = new DefaultActionExecutor(registry);
    registry.registerComponent('drawer', {
      name: 'Drawer',
      // `click` IS one of the standard verbs the verb map knows. The record
      // must still say `undefined`: "nobody classified this" is load-bearing.
      actions: [
        {
          id: 'click',
          signature: appearSignature('panel-unannotated'),
          handler: reveal('panel-unannotated'),
        },
      ],
    });

    await executor.executeComponentAction('drawer', { action: 'click' });

    const [record] = getGlobalEffectStore().getRecent();
    expect(record.effect).toBeUndefined();
  });

  it('the executor-wide switch drives the component path too, via the inferred arm', async () => {
    const table = inferredTableFor('open', 'drawer', 'Panel');
    const executor = new DefaultActionExecutor(registry, undefined, {
      enableEffectVerification: true,
      signatureRegistry: createInferredSignatureRegistry(table, createDefaultSignatureRegistry()),
    });
    registry.registerComponent('drawer', {
      name: 'Drawer',
      // No declared signature at all — the inferred arm is the only one.
      actions: [{ id: 'open', handler: reveal('panel-inferred') }],
    });

    const res = await executor.executeComponentAction('drawer', { action: 'open' });

    expect(res.effectVerification).toBeDefined();
    const [record] = getGlobalEffectStore().getRecent();
    expect(record.verification.predicted).toEqual({
      elementsAppear: [{ textContains: 'Panel' }],
    });
  });

  it('records a DISAGREEMENT when both arms resolve and predict differently', async () => {
    const table = inferredTableFor('open', 'drawer', 'Something Else');
    const executor = new DefaultActionExecutor(registry, undefined, {
      signatureRegistry: createInferredSignatureRegistry(
        table,
        createDefaultSignatureRegistry({
          declaredComponentSignature: (c, a) =>
            c === 'drawer' && a === 'open' ? appearSignature('panel-disagree') : undefined,
        })
      ),
    });
    registry.registerComponent('drawer', {
      name: 'Drawer',
      actions: [
        {
          id: 'open',
          signature: appearSignature('panel-disagree'),
          handler: reveal('panel-disagree'),
        },
      ],
    });

    const res = await executor.executeComponentAction('drawer', { action: 'open' });

    // A disagreement is SIGNAL — it never sinks the action that produced it.
    expect(res.success).toBe(true);

    const [record] = getGlobalEffectStore().getRecent();
    expect(record.disagreement).toBeDefined();
    expect(record.disagreement?.declared.provenance).toBe('declared');
    expect(record.disagreement?.declared.id).toBe('drawer.open');
    expect(record.disagreement?.inferred.provenance).toBe('inferred');
    expect(record.disagreement?.inferred.id).toBe('open drawer');
    expect(record.disagreement?.messages.some((m) => m.includes('elementsAppear differs'))).toBe(
      true
    );
    // The DECLARED arm is the one that was verified against.
    expect(record.verification.predicted).toEqual({
      elementsAppear: [{ id: 'panel-disagree' }],
    });
  });

  it('no disagreement when the two arms agree', async () => {
    // Both arms predict the same appearance, so there is nothing to report.
    const sameSig = (): EffectSignature => ({
      predicts: (): PredictedDelta => ({ elementsAppear: [{ textContains: 'Panel' }] }),
      scope: {},
      reversibility: 'reversible',
      settleMs: 0,
    });
    const table = inferredTableFor('open', 'drawer', 'Panel');
    const executor = new DefaultActionExecutor(registry, undefined, {
      signatureRegistry: createInferredSignatureRegistry(
        table,
        createDefaultSignatureRegistry({ declaredComponentSignature: () => sameSig() })
      ),
    });
    registry.registerComponent('drawer', {
      name: 'Drawer',
      actions: [{ id: 'open', signature: sameSig(), handler: reveal('panel-agree') }],
    });

    await executor.executeComponentAction('drawer', { action: 'open' });

    const [record] = getGlobalEffectStore().getRecent();
    expect(record.disagreement).toBeUndefined();
  });

  it('an unknown component still fails cleanly with no verification', async () => {
    const executor = new DefaultActionExecutor(registry, undefined, {
      enableEffectVerification: true,
    });
    const res = await executor.executeComponentAction('nope', { action: 'open' });
    expect(res.success).toBe(false);
    expect(res.effectVerification).toBeUndefined();
  });

  it('closes the settle window even when the handler throws', async () => {
    const executor = new DefaultActionExecutor(registry);
    registry.registerComponent('drawer', {
      name: 'Drawer',
      actions: [
        {
          id: 'open',
          signature: appearSignature('panel-throws'),
          handler: () => {
            throw new Error('boom');
          },
        },
      ],
    });

    const res = await executor.executeComponentAction('drawer', {
      action: 'open',
      requestId: 'req-throw',
    });

    expect(res.success).toBe(false);
    expect(res.error).toContain('boom');
    expect(getGlobalActionWindowRegistry().openCount).toBe(0);
  });

  /**
   * A long component action on a pinned clock: the handler takes `actionMs`
   * and, when `observeLate`, one concurrent observation lands 1 ms before it
   * returns; `observeAtMs` instead lands one that many ms after the action
   * starts. The default un-anchored bound is 30 s, so a 60 s action outlives
   * it unless its own timeout sizes the window.
   *
   * Each observation records `observed` (default: an unrelated toast, which
   * the action does not own). `elementIds` and `incidental` declare what the
   * component action owns.
   *
   * The signature observes the WHOLE page (`scope: {}`) unless `idScoped`:
   * since plan 2026-12-04-ui-bridge-effect-prediction-may-change-and-scoped-semantic-snapshot
   * D5 an id scope makes an out-of-scope change like `toast-1` not foreign,
   * and these tests are about the window's timing and ownership, not scope.
   */
  async function runLongComponentAction(opts: {
    actionMs: number;
    timeoutMs?: number;
    observeLate: boolean;
    observeAtMs?: number;
    observed?: ConcurrentChange[];
    elementIds?: string[];
    incidental?: EffectSignature['incidental'];
    idScoped?: boolean;
  }) {
    const observed = opts.observed ?? [{ kind: 'appeared', elementId: 'toast-1', type: 'div' }];
    let clock = 100_000;
    const executor = new DefaultActionExecutor(registry, undefined, {
      effectTiming: {
        now: () => clock,
        settle: async (ms) => {
          clock += ms;
        },
      },
    });
    registry.registerComponent('drawer', {
      name: 'Drawer',
      ...(opts.elementIds !== undefined ? { elementIds: opts.elementIds } : {}),
      actions: [
        {
          id: 'open',
          signature: appearSignature('panel-long', {
            incidental: opts.incidental,
            ...(opts.idScoped === true ? {} : { scope: {} }),
          }),
          handler: () => {
            if (opts.observeAtMs !== undefined) {
              getGlobalActionWindowRegistry().recordConcurrentObservation(
                clock + opts.observeAtMs,
                observed
              );
            }
            clock += opts.actionMs;
            if (opts.observeLate) {
              getGlobalActionWindowRegistry().recordConcurrentObservation(clock - 1, observed);
            }
            return reveal('panel-long')();
          },
        },
      ],
    });
    return executor.executeComponentAction('drawer', {
      action: 'open',
      requestId: 'req-long',
      ...(opts.timeoutMs !== undefined ? { timeoutMs: opts.timeoutMs } : {}),
    });
  }

  it("a 60 s action with timeoutMs 120 s keeps its window past 30 s: a late observation reads 'mixed'", async () => {
    const res = await runLongComponentAction({
      actionMs: 60_000,
      timeoutMs: 120_000,
      observeLate: true,
    });

    expect(res.success).toBe(true);
    expect(res.effectVerification?.cause).toBe('mixed');
    expect(res.effectVerification?.outcome).toBe('Surprise');
  });

  // Arming gate (plan 2026-11-13-ui-bridge-effect-verifier-counts-an-actions-own-dom-changes-as-concurrent):
  // the action's OWN progress UI appearing inside its window is not
  // concurrent background activity.
  it("arming gate: a slow component action whose own progress element appears mid-window reads 'causal' / Confirmed", async () => {
    const res = await runLongComponentAction({
      actionMs: 20_000,
      observeLate: false,
      observeAtMs: 10_000,
      // The component registered its progress bar as one of its elements.
      elementIds: ['drawer-progress'],
      observed: [{ kind: 'appeared', elementId: 'drawer-progress', type: 'progressbar' }],
    });

    expect(res.success).toBe(true);
    expect(res.effectVerification?.cause).toBe('causal');
    expect(res.effectVerification?.outcome).toBe('Confirmed');
  });

  it("a slow component action whose declared incidental spinner appears mid-window reads 'causal' / Confirmed", async () => {
    const res = await runLongComponentAction({
      actionMs: 20_000,
      observeLate: false,
      observeAtMs: 10_000,
      // Not a registered element of the component — owned by declaration.
      incidental: [{ id: 'busy-*' }],
      observed: [
        { kind: 'appeared', elementId: 'busy-spinner', type: 'div' },
        { kind: 'disappeared', elementId: 'busy-placeholder', type: 'div' },
      ],
    });

    expect(res.success).toBe(true);
    expect(res.effectVerification?.cause).toBe('causal');
    expect(res.effectVerification?.outcome).toBe('Confirmed');
  });

  it("the same slow action reads 'mixed' when an element it does not own changes mid-window", async () => {
    const res = await runLongComponentAction({
      actionMs: 20_000,
      observeLate: false,
      observeAtMs: 10_000,
      elementIds: ['drawer-progress'],
      observed: [
        { kind: 'appeared', elementId: 'drawer-progress', type: 'progressbar' },
        { kind: 'appeared', elementId: 'toast-1', type: 'div' },
      ],
    });

    expect(res.success).toBe(true);
    expect(res.effectVerification?.cause).toBe('mixed');
    expect(res.effectVerification?.outcome).toBe('Surprise');
  });

  it("V8: an id-scoped signature does not count an out-of-scope toast mid-window as foreign ('causal' / Confirmed)", async () => {
    const res = await runLongComponentAction({
      actionMs: 20_000,
      observeLate: false,
      observeAtMs: 10_000,
      idScoped: true,
    });

    expect(res.success).toBe(true);
    expect(res.effectVerification?.cause).toBe('causal');
    expect(res.effectVerification?.outcome).toBe('Confirmed');
  });

  it("a window that expired un-anchored does not yield a clean 'causal'", async () => {
    // No timeout of its own → the default 30 s bound; the action runs 60 s.
    const res = await runLongComponentAction({ actionMs: 60_000, observeLate: false });

    expect(res.success).toBe(true);
    expect(res.effectVerification?.cause).toBe('unknown');
    // The panel did appear as predicted, but attribution is not established,
    // so the outcome must not read as a clean Confirmed.
    expect(res.effectVerification?.outcome).toBe('Surprise');
  });

  it("a window that saw an observation before expiring un-anchored reads 'mixed'", async () => {
    // No timeout → 30 s bound. The observation lands at +10 s (inside it); the
    // action runs 60 s, so the window has expired by the settle.
    const res = await runLongComponentAction({
      actionMs: 60_000,
      observeLate: false,
      observeAtMs: 10_000,
    });

    expect(res.success).toBe(true);
    expect(res.effectVerification?.cause).toBe('mixed');
    expect(res.effectVerification?.outcome).toBe('Surprise');
  });
});

/**
 * A hand-built inference table with one entry keyed `(action, componentId)` —
 * the shape the component arm probes first.
 */
function inferredTableFor(
  action: string,
  componentId: string,
  appearText: string
): InferredSignatureTable {
  const keyFor = (a: string, t: string | null): string => `${a} ${t ?? 'null'}`;
  const e: InferredSignatureEntry = {
    action,
    targetFingerprint: componentId,
    support: 4,
    facts: [{ criteria: { textContains: appearText }, confidence: 0.9, kind: 'appear' }],
  };
  return { bySignatureKey: new Map([[keyFor(action, componentId), e]]), keyFor };
}
