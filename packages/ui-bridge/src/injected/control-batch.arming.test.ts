/**
 * ARMING — plan 2026-11-08-relayed-ui-bridge-actions-have-no-browser-case,
 * Phase 1 (`controlBatch`: the batch the relay already sends).
 *
 * Enters where exec mode's population enters: the injected bootstrap and the
 * `window.__uiBridgeInjected.execute` it installs. Nothing here calls the
 * dispatcher directly.
 *
 * The relay has sent `controlBatch` to browser tabs (`POST
 * /control/batch-execute`) while the in-page dispatcher had no case for it:
 * every call threw `Unknown command action: controlBatch`. Now the page runs
 * the batch through `../control/control-batch.ts` and answers its verdict.
 *
 * Plan 2026-12-06-scene-actions-have-no-batch-step-mcp-tool-or-runner-door,
 * Phase 1 adds the `componentAction` step to that batch; the second suite below
 * arms it the same way, through `execute` over a component registered on the
 * page.
 *
 * Each case boots a fresh runtime: `import('./bootstrap')` is cached per test
 * file, so `vi.resetModules()` runs before every re-import.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getGlobalRegistry, setGlobalRegistry, UIBridgeRegistry } from '../core/registry';
import type { ControlBatchResponse } from '../control/control-batch';
import type { EffectSignature, PredictedDelta } from '../control/effect-types';
import { bootInjected, settleInjectedCase } from './injected-case-fence';

const GO = 'dom-go';
const BOX = { x: 10, y: 20, width: 96, height: 32 };

/** jsdom has no layout: give a node a box so it reads as visible and measured. */
function withBox<T extends HTMLElement>(el: T): T {
  Object.defineProperty(el, 'offsetParent', { configurable: true, get: () => document.body });
  el.getBoundingClientRect = () =>
    ({
      ...BOX,
      top: BOX.y,
      left: BOX.x,
      right: BOX.x + BOX.width,
      bottom: BOX.y + BOX.height,
    }) as DOMRect;
  return el;
}

/** A fresh injected runtime over the current DOM. */
async function bootRuntime() {
  vi.resetModules();
  await bootInjected(() => import('./bootstrap'));
  const api = window.__uiBridgeInjected!;
  expect(api.ready).toBe(true);
  return api;
}

let clicks = 0;

beforeEach(() => {
  delete window.__uiBridgeInjected;
  delete window.__uiBridgeInjectedConfig;
  document.body.innerHTML = '';
  clicks = 0;
  const go = document.createElement('button');
  go.setAttribute('data-testid', 'go');
  go.textContent = 'Go';
  go.addEventListener('click', () => {
    clicks++;
  });
  document.body.append(withBox(go));
});

afterEach(async () => {
  await settleInjectedCase();
  delete window.__uiBridgeInjected;
  setGlobalRegistry(new UIBridgeRegistry());
  document.body.innerHTML = '';
});

describe('injected execute("controlBatch") · runs the batch in the page', () => {
  it('a click, a 10 ms wait and a snapshot all succeed', async () => {
    const api = await bootRuntime();
    const batch = (await api.execute('controlBatch', {
      actions: [
        { type: 'action', id: GO, request: { action: 'click' }, label: 'press' },
        { type: 'wait', ms: 10 },
        { type: 'snapshot' },
      ],
    })) as ControlBatchResponse;

    expect(batch.success).toBe(true);
    expect(batch.total).toBe(3);
    expect(batch.completed).toBe(3);
    expect(batch.succeededCount).toBe(3);
    expect(batch.failedCount).toBe(0);
    expect(batch.skippedCount).toBe(0);
    expect(batch.results.map((r) => [r.index, r.type, r.success])).toEqual([
      [0, 'action', true],
      [1, 'wait', true],
      [2, 'snapshot', true],
    ]);
    expect(batch.results[0].label).toBe('press');
    expect(clicks).toBe(1);
    expect(batch.results[1].data).toEqual({ waited_ms: 10 });
    expect(batch.results[1].durationMs).toBeGreaterThanOrEqual(9);
    // The snapshot step is the dispatcher's own `getControlSnapshot`.
    const snapshot = batch.results[2].data as { elements: Array<{ id: string }> };
    expect(snapshot.elements.map((e) => e.id)).toContain(GO);
  }, 30_000);

  it('a step on an unknown id answers ELEMENT_NOT_FOUND inside the step, and the batch fails', async () => {
    const api = await bootRuntime();
    const batch = (await api.execute('controlBatch', {
      actions: [
        { type: 'action', id: 'dom-nope', request: { action: 'click' } },
        { type: 'snapshot' },
      ],
    })) as ControlBatchResponse;

    expect(batch.success).toBe(false);
    expect(batch.completed).toBe(1);
    expect(batch.skippedCount).toBe(1);
    expect(batch.failedCount).toBe(1);
    expect(batch.code).toBe('UB-ELEM-NOT-FOUND');
    const [step] = batch.results;
    expect(step.success).toBe(false);
    expect(step.code).toBe('UB-ELEM-NOT-FOUND');
    expect(step.error).toBe('Element dom-nope not found');
    const answer = step.data as { success: boolean; failureDetails: { errorCode: string } };
    expect(answer.success).toBe(false);
    expect(answer.failureDetails.errorCode).toBe('ELEMENT_NOT_FOUND');
    expect(clicks).toBe(0);
  }, 30_000);
});

/**
 * The `componentAction` step, entered where a relayed batch enters. The
 * component stands in for the scene time control (`scene:city`): `time.step`
 * refuses with a typed `time_not_frozen` until `time.freeze` has run, so the
 * three components of the plan's check — a write, a refusal, and the order
 * between them — are all observable from the batch's answer alone.
 */
describe('injected execute("controlBatch") · runs component actions in the page', () => {
  const SCENE = 'scene:city';
  let calls: Array<{ action: string; params: unknown }> = [];

  const sceneStep = (actionId: string, fields: Record<string, unknown> = {}) => ({
    type: 'componentAction',
    componentId: SCENE,
    actionId,
    ...fields,
  });

  /**
   * Boots the runtime, then registers the scene on the registry it made: the
   * bootstrap installs its own global registry, so a component registered
   * before it is not on the page. Each test then reads the runtime off
   * `window.__uiBridgeInjected` itself, so the `execute` it calls is the one
   * the bootstrap published and no helper stands between the test and it.
   */
  async function bootScene() {
    await bootRuntime();
    calls = [];
    let frozen = false;
    let frame = 0;
    // A mounted scene reports itself through the `scenes` snapshot enricher; so
    // does this one, so a snapshot step shows the frame the steps before it set.
    getGlobalRegistry().registerSnapshotEnricher('scenes', () => ({
      scenes: [{ sceneId: 'city', provenance: { frame } }],
    }));
    getGlobalRegistry().registerComponent(SCENE, {
      name: 'City scene',
      actions: [
        {
          id: 'time.freeze',
          effect: 'write',
          handler: (params) => {
            calls.push({ action: 'time.freeze', params });
            frozen = true;
            return { frozen };
          },
        },
        {
          id: 'time.step',
          effect: 'write',
          handler: (params) => {
            calls.push({ action: 'time.step', params });
            if (!frozen) {
              throw Object.assign(new Error('freeze the scene before stepping it'), {
                code: 'time_not_frozen',
              });
            }
            frame += (params as { n?: number }).n ?? 1;
            return { frame };
          },
        },
      ],
    });
  }

  it('freeze, step and a snapshot run in order, as one batch of three results', async () => {
    await bootScene();
    const injected = window.__uiBridgeInjected!;
    const batch = (await injected.execute('controlBatch', {
      actions: [
        sceneStep('time.freeze', { label: 'hold' }),
        sceneStep('time.step', { params: { n: 4 } }),
        { type: 'snapshot' },
      ],
    })) as ControlBatchResponse;

    expect(batch.success).toBe(true);
    expect(batch.total).toBe(3);
    expect(batch.completed).toBe(3);
    expect(batch.succeededCount).toBe(3);
    expect(batch.results.map((r) => [r.index, r.type, r.success])).toEqual([
      [0, 'componentAction', true],
      [1, 'componentAction', true],
      [2, 'snapshot', true],
    ]);
    expect(batch.results[0].label).toBe('hold');
    // The step's data is the component action's own response, result included.
    expect(batch.results[0].data).toMatchObject({ success: true, result: { frozen: true } });
    expect(batch.results[1].data).toMatchObject({ success: true, result: { frame: 4 } });
    expect(calls).toEqual([
      { action: 'time.freeze', params: {} },
      { action: 'time.step', params: { n: 4 } },
    ]);
    // The snapshot step read the world AFTER the step before it: the scene's frame
    // advanced by exactly the stepped count, from 0 to 4.
    expect(batch.results[2].data).toMatchObject({
      scenes: [{ sceneId: 'city', provenance: { frame: 4 } }],
    });
  }, 30_000);

  it('a refused action fails its step with its own code, and the batch stops there', async () => {
    await bootScene();
    const injected = window.__uiBridgeInjected!;
    const batch = (await injected.execute('controlBatch', {
      actions: [sceneStep('time.step', { params: { n: 1 } }), sceneStep('time.freeze')],
    })) as ControlBatchResponse;

    expect(batch.success).toBe(false);
    expect(batch.completed).toBe(1);
    expect(batch.skippedCount).toBe(1);
    expect(batch.failedCount).toBe(1);
    expect(batch.code).toBe('time_not_frozen');
    const [step] = batch.results;
    expect(step).toMatchObject({
      index: 0,
      type: 'componentAction',
      success: false,
      error: 'freeze the scene before stepping it',
      code: 'time_not_frozen',
    });
    // The step's data is the refusal itself: the SDK taxonomy beside the code.
    expect(step.data).toMatchObject({
      success: false,
      code: 'time_not_frozen',
      failureDetails: { errorCode: 'UB-ACTION-FAILED' },
    });
    // The step after the refusal never ran.
    expect(calls).toEqual([{ action: 'time.step', params: { n: 1 } }]);
  }, 30_000);

  it('a step on an unknown component answers inside the step, and the batch fails', async () => {
    await bootScene();
    const injected = window.__uiBridgeInjected!;
    const batch = (await injected.execute('controlBatch', {
      actions: [sceneStep('time.freeze', { componentId: 'scene:nope' }), { type: 'snapshot' }],
    })) as ControlBatchResponse;

    expect(batch.success).toBe(false);
    expect(batch.failedCount).toBe(1);
    expect(batch.skippedCount).toBe(1);
    expect(batch.code).toBe('UB-ELEM-NOT-FOUND');
    expect(batch.results[0]).toMatchObject({
      type: 'componentAction',
      success: false,
      code: 'UB-ELEM-NOT-FOUND',
    });
    expect(calls).toEqual([]);
  }, 30_000);

  it.each([
    [
      'no componentId',
      { type: 'componentAction', actionId: 'time.freeze' },
      '"componentId" is missing',
    ],
    ['no actionId', { type: 'componentAction', componentId: SCENE }, '"actionId" is missing'],
  ])(
    'a step with %s fails as that step, and the steps after it still run',
    async (_name, malformed, problem) => {
      await bootScene();
      const injected = window.__uiBridgeInjected!;
      const batch = (await injected.execute('controlBatch', {
        actions: [malformed, sceneStep('time.freeze')],
        stop_on_error: false,
      })) as ControlBatchResponse;

      expect(batch.success).toBe(false);
      expect(batch.code).toBe('UB-VALIDATION-ERROR');
      expect(batch.results.map((r) => [r.type, r.success, r.code])).toEqual([
        ['componentAction', false, 'UB-VALIDATION-ERROR'],
        ['componentAction', true, undefined],
      ]);
      expect(batch.results[0].error).toContain(problem);
      expect(calls).toEqual([{ action: 'time.freeze', params: {} }]);
    },
    30_000
  );

  it('a step with no componentId fails as that step, and the batch stops there by default', async () => {
    await bootScene();
    const injected = window.__uiBridgeInjected!;
    const batch = (await injected.execute('controlBatch', {
      actions: [{ type: 'componentAction', actionId: 'time.freeze' }, sceneStep('time.freeze')],
    })) as ControlBatchResponse;

    expect(batch.success).toBe(false);
    expect(batch.code).toBe('UB-VALIDATION-ERROR');
    expect(batch.completed).toBe(1);
    expect(batch.failedCount).toBe(1);
    expect(batch.skippedCount).toBe(1);
    expect(batch.results).toHaveLength(1);
    expect(batch.results[0]).toMatchObject({
      index: 0,
      type: 'componentAction',
      success: false,
      code: 'UB-VALIDATION-ERROR',
    });
    expect(batch.results[0].error).toContain('"componentId" is missing');
    // The step after the malformed one never ran, and the malformed one ran nothing.
    expect(calls).toEqual([]);
  }, 30_000);

  it('requestId and timeoutMs reach the executor, which is their one validator', async () => {
    await bootScene();
    const injected = window.__uiBridgeInjected!;
    const batch = (await injected.execute('controlBatch', {
      actions: [
        sceneStep('time.freeze', { requestId: 'req-1' }),
        sceneStep('time.freeze', { timeoutMs: -1 }),
      ],
      stop_on_error: false,
    })) as ControlBatchResponse;

    expect(batch.results[0]).toMatchObject({ success: true, data: { requestId: 'req-1' } });
    // A negative timeout is the executor's refusal: it ran nothing.
    expect(batch.results[1]).toMatchObject({ success: false, code: 'UB-VALIDATION-ERROR' });
    expect(calls).toEqual([{ action: 'time.freeze', params: {} }]);
  }, 30_000);

  /**
   * A drawer whose actions each reveal a panel and DECLARE that they do. The
   * executor verifies a declared effect with no switch flipped, so
   * `effectVerification` answers unless the call declines it with
   * `verifyEffect: false`. That is the one way to observe `verifyEffect` from a
   * batch's answer: `time.freeze` declares no effect, so it never reads the field.
   */
  async function bootDrawer() {
    await bootRuntime();
    const appears = (id: string): EffectSignature => ({
      predicts: (): PredictedDelta => ({ elementsAppear: [{ id }] }),
      scope: { elementIds: [id] },
      reversibility: 'reversible',
      settleMs: 0,
    });
    const open = (panel: string) => ({
      id: `open.${panel}`,
      signature: appears(`panel-${panel}`),
      handler: () => {
        const el = document.createElement('div');
        el.setAttribute('data-testid', `panel-${panel}`);
        document.body.append(el);
        getGlobalRegistry().registerElement(`panel-${panel}`, el, {
          type: 'menu',
          label: `panel-${panel}`,
        });
        return 'done';
      },
    });
    getGlobalRegistry().registerComponent('drawer', {
      name: 'Drawer',
      actions: [open('a'), open('b'), open('c')],
    });
  }

  it('verifyEffect reaches the executor: a declared effect is verified, and false declines it', async () => {
    await bootDrawer();
    const injected = window.__uiBridgeInjected!;
    const drawerStep = (actionId: string, fields: Record<string, unknown> = {}) => ({
      type: 'componentAction',
      componentId: 'drawer',
      actionId,
      ...fields,
    });
    const batch = (await injected.execute('controlBatch', {
      actions: [
        drawerStep('open.a', { verifyEffect: true }),
        drawerStep('open.b', { verifyEffect: false }),
        drawerStep('open.c'),
      ],
    })) as ControlBatchResponse;

    expect(batch.success).toBe(true);
    const verified = (index: number) =>
      (batch.results[index].data as { effectVerification?: { outcome: string } }).effectVerification
        ?.outcome;
    expect(verified(0)).toBe('Confirmed');
    // Declined for this one call: the action still ran and revealed its panel.
    expect(verified(1)).toBeUndefined();
    expect(document.querySelector('[data-testid="panel-b"]')).not.toBeNull();
    // Unset, a declared effect verifies by itself.
    expect(verified(2)).toBe('Confirmed');
  }, 30_000);
});
