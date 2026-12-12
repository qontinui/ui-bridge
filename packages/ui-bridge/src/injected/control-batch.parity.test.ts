/**
 * TRANSPORT PARITY — `controlBatch` answers the same verdict whichever
 * transport serves it (plan 2026-11-08-relayed-ui-bridge-actions-have-no-browser-case,
 * Phase 1, D2).
 *
 * One table of request → expected answer runs against BOTH servers of the
 * batch, over the same jsdom page and the same registry:
 *
 *   - the page: `window.__uiBridgeInjected.execute('controlBatch', …)` (exec
 *     mode; the relay reaches the same dispatcher);
 *   - in-process: `createHandlers(…).controlBatch`, whose envelope must carry
 *     the batch's verdict and code, the batch body under `data`.
 *
 * Each row asserts the same literals on both. What is compared is the
 * contract — verdict, counts, codes, per-step index / type / label / success —
 * not each step's raw answer, which is each transport's own action response.
 *
 * The `componentAction` step has a second table below the first, over a
 * component registered on the page's own registry. Its rows also compare what
 * REACHED the action's handler, in order and with its params, on each
 * transport: one reader (`componentActionInvocation`) makes the request, and
 * each transport runs it through the executor.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getGlobalRegistry, setGlobalRegistry, UIBridgeRegistry } from '../core/registry';
import { DefaultActionExecutor } from '../control/action-executor';
import { createHandlers } from '../server/handlers';
import type {
  ControlBatchActionStep,
  ControlBatchComponentActionStep,
  ControlBatchRequest,
  ControlBatchResponse,
} from '../control/control-batch';
import type { EffectSignature, PredictedDelta } from '../control/effect-types';
import { bootInjected, settleInjectedCase } from './injected-case-fence';

const GO = 'dom-go';
const BOX = { x: 10, y: 20, width: 96, height: 32 };

function withBox<T extends HTMLElement>(el: T): T {
  Object.defineProperty(el, 'offsetParent', { configurable: true, get: () => document.body });
  el.getBoundingClientRect = () => new DOMRect(BOX.x, BOX.y, BOX.width, BOX.height);
  return el;
}

/** The contract a batch answer is compared on. */
function contract(batch: ControlBatchResponse) {
  return {
    success: batch.success,
    total: batch.total,
    completed: batch.completed,
    succeededCount: batch.succeededCount,
    failedCount: batch.failedCount,
    skippedCount: batch.skippedCount,
    code: batch.code,
    steps: batch.results.map((r) => ({
      index: r.index,
      type: r.type,
      label: r.label,
      success: r.success,
      code: r.code,
    })),
  };
}

const ok = (index: number, type: string, label?: string) => ({
  index,
  type,
  label,
  success: true,
  code: undefined,
});
const failed = (index: number, type: string, code: string) => ({
  index,
  type,
  label: undefined,
  success: false,
  code,
});

/**
 * The request as the in-process handler's HTTP route hands it over: the raw
 * JSON body, unvalidated. Only for a body whose steps are malformed on
 * purpose (a missing `componentId` / `actionId`, a string `params`), which the
 * declared request type cannot describe; every other case passes its request
 * as written.
 */
function wireBody(body: unknown): ControlBatchRequest {
  // type-boundary: the subject is a raw wire body with malformed steps the declared request type forbids.
  return body as never;
}

const CLICK: ControlBatchActionStep = {
  type: 'action',
  id: GO,
  request: { action: 'click' },
  label: 'press',
};

const CASES: Array<[string, ControlBatchRequest, ReturnType<typeof contract>]> = [
  [
    'click, wait, snapshot',
    { actions: [CLICK, { type: 'wait', ms: 1 }, { type: 'snapshot' }] },
    {
      success: true,
      total: 3,
      completed: 3,
      succeededCount: 3,
      failedCount: 0,
      skippedCount: 0,
      code: undefined,
      steps: [ok(0, 'action', 'press'), ok(1, 'wait'), ok(2, 'snapshot')],
    },
  ],
  [
    'the historical element_id spelling',
    { actions: [{ type: 'action', element_id: GO, action: 'click' }] },
    {
      success: true,
      total: 1,
      completed: 1,
      succeededCount: 1,
      failedCount: 0,
      skippedCount: 0,
      code: undefined,
      steps: [ok(0, 'action')],
    },
  ],
  [
    'an unknown id stops the batch',
    {
      actions: [
        { type: 'action', id: 'dom-nope', request: { action: 'click' } },
        { type: 'snapshot' },
      ],
    },
    {
      success: false,
      total: 2,
      completed: 1,
      succeededCount: 0,
      failedCount: 1,
      skippedCount: 1,
      code: 'UB-ELEM-NOT-FOUND',
      steps: [failed(0, 'action', 'UB-ELEM-NOT-FOUND')],
    },
  ],
  [
    'the "steps" alias with stopOnFailure false runs on',
    {
      steps: [
        { type: 'action', id: 'dom-nope', action: 'click' },
        { type: 'wait', ms: 0 },
      ],
      stopOnFailure: false,
    },
    {
      success: false,
      total: 2,
      completed: 2,
      succeededCount: 1,
      failedCount: 1,
      skippedCount: 0,
      code: 'UB-ELEM-NOT-FOUND',
      steps: [failed(0, 'action', 'UB-ELEM-NOT-FOUND'), ok(1, 'wait')],
    },
  ],
  [
    'a malformed step fails as itself',
    { actions: [{ type: 'action', id: GO }] },
    {
      success: false,
      total: 1,
      completed: 1,
      succeededCount: 0,
      failedCount: 1,
      skippedCount: 0,
      code: 'UB-VALIDATION-ERROR',
      steps: [failed(0, 'action', 'UB-VALIDATION-ERROR')],
    },
  ],
  [
    'a body with no step array is refused',
    { stop_on_error: true },
    {
      success: false,
      total: 0,
      completed: 0,
      succeededCount: 0,
      failedCount: 0,
      skippedCount: 0,
      code: 'UB-VALIDATION-ERROR',
      steps: [],
    },
  ],
  [
    'an empty batch succeeds',
    { actions: [] },
    {
      success: true,
      total: 0,
      completed: 0,
      succeededCount: 0,
      failedCount: 0,
      skippedCount: 0,
      code: undefined,
      steps: [],
    },
  ],
];

beforeEach(async (ctx) => {
  delete window.__uiBridgeInjected;
  delete window.__uiBridgeInjectedConfig;
  document.body.innerHTML = '';
  const go = document.createElement('button');
  go.setAttribute('data-testid', 'go');
  go.textContent = 'Go';
  document.body.append(withBox(go));
  // jsdom has no hit-testing: the executor's occlusion check sees the target.
  Object.defineProperty(document, 'elementFromPoint', {
    configurable: true,
    value: () => go,
  });

  vi.resetModules();
  const booted = await bootInjected(() => import('./bootstrap'));
  ctx.api = booted.api;
  expect(ctx.api.ready).toBe(true);
  // The in-process server over the SAME registry the page just populated.
  const registry = getGlobalRegistry();
  ctx.handlers = booted.fenceHandlers(
    createHandlers(registry, new DefaultActionExecutor(registry))
  );
}, 30_000);

afterEach(async () => {
  await settleInjectedCase();
  delete window.__uiBridgeInjected;
  setGlobalRegistry(new UIBridgeRegistry());
  document.body.innerHTML = '';
});

describe('controlBatch · one contract on the page and in-process', () => {
  it.for(CASES)('%s', { timeout: 30_000 }, async ([, request, expected], { api, handlers }) => {
    const page = (await api.execute('controlBatch', request)) as ControlBatchResponse;
    expect(contract(page)).toEqual(expected);

    const envelope = await handlers.controlBatch(request);
    expect(envelope.success).toBe(expected.success);
    expect(envelope.code).toBe(expected.code);
    const inProcess = envelope.data as ControlBatchResponse;
    expect(contract(inProcess)).toEqual(expected);
    if (!expected.success) expect(envelope.error).toBe(inProcess.error);
  });
});

// ----------------------------------------------------------------------------
// componentAction steps — the same table, over a registered component
// ----------------------------------------------------------------------------

const WORLD = 'scene:world';

/** What a registered action's handler was called with. */
interface HandlerCall {
  action: string;
  params: unknown;
}

/**
 * A component that behaves like the scene time control: `time.step` refuses
 * with a typed `time_not_frozen` until `time.freeze` has run. Registered on the
 * page's own registry, so the page and the in-process server both reach it.
 * `reset()` returns it to its first state, so one case runs from the same
 * world on each transport.
 */
function registerWorld() {
  const calls: HandlerCall[] = [];
  let frozen = false;
  let frame = 0;
  getGlobalRegistry().registerComponent(WORLD, {
    name: 'World',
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
            throw Object.assign(new Error('freeze the world before stepping it'), {
              code: 'time_not_frozen',
            });
          }
          frame += (params as { n?: number }).n ?? 1;
          return { frame };
        },
      },
    ],
  });
  return {
    calls,
    reset: () => {
      calls.length = 0;
      frozen = false;
      frame = 0;
    },
  };
}

const worldStep = (
  actionId: string,
  fields: Record<string, unknown> = {}
): ControlBatchComponentActionStep => ({
  type: 'componentAction',
  componentId: WORLD,
  actionId,
  ...fields,
});

/**
 * A drawer whose actions each reveal a panel and DECLARE that they do. The
 * executor verifies a declared effect with no switch flipped, so
 * `effectVerification` answers unless the call declines it with
 * `verifyEffect: false`: the one way to observe that field from a batch's answer
 * (`time.freeze` declares no effect, so it never reads it). `reset()` takes the
 * revealed panels away again, so one request runs from the same page on each
 * transport.
 */
function registerDrawer() {
  const panels = ['panel-a', 'panel-b', 'panel-c'];
  const appears = (id: string): EffectSignature => ({
    predicts: (): PredictedDelta => ({ elementsAppear: [{ id }] }),
    scope: { elementIds: [id] },
    reversibility: 'reversible',
    settleMs: 0,
  });
  getGlobalRegistry().registerComponent('drawer', {
    name: 'Drawer',
    actions: panels.map((panel) => ({
      id: `open.${panel.slice(-1)}`,
      signature: appears(panel),
      handler: () => {
        const el = document.createElement('div');
        el.setAttribute('data-testid', panel);
        document.body.append(el);
        getGlobalRegistry().registerElement(panel, el, { type: 'menu', label: panel });
        return 'done';
      },
    })),
  });
  return {
    reset: () => {
      for (const panel of panels) {
        getGlobalRegistry().unregisterElement(panel);
        document.querySelector(`[data-testid="${panel}"]`)?.remove();
      }
    },
  };
}

const drawerStep = (
  actionId: string,
  fields: Record<string, unknown> = {}
): ControlBatchComponentActionStep => ({
  type: 'componentAction',
  componentId: 'drawer',
  actionId,
  ...fields,
});

const COMPONENT_CASES: Array<
  [string, ControlBatchRequest, ReturnType<typeof contract>, HandlerCall[]]
> = [
  [
    'freeze, step with params, step with flat params, snapshot',
    {
      actions: [
        worldStep('time.freeze', { label: 'hold' }),
        worldStep('time.step', { params: { n: 3 } }),
        worldStep('time.step', { n: 2 }),
        { type: 'snapshot' },
      ],
    },
    {
      success: true,
      total: 4,
      completed: 4,
      succeededCount: 4,
      failedCount: 0,
      skippedCount: 0,
      code: undefined,
      steps: [
        ok(0, 'componentAction', 'hold'),
        ok(1, 'componentAction'),
        ok(2, 'componentAction'),
        ok(3, 'snapshot'),
      ],
    },
    [
      { action: 'time.freeze', params: {} },
      { action: 'time.step', params: { n: 3 } },
      { action: 'time.step', params: { n: 2 } },
    ],
  ],
  [
    'a refused action fails its step with its own code and stops the batch',
    { actions: [worldStep('time.step', { params: { n: 2 } }), { type: 'snapshot' }] },
    {
      success: false,
      total: 2,
      completed: 1,
      succeededCount: 0,
      failedCount: 1,
      skippedCount: 1,
      code: 'time_not_frozen',
      steps: [failed(0, 'componentAction', 'time_not_frozen')],
    },
    [{ action: 'time.step', params: { n: 2 } }],
  ],
  [
    'stopOnError false runs on past a refused action',
    {
      actions: [worldStep('time.step'), worldStep('time.freeze'), worldStep('time.step')],
      stopOnError: false,
    },
    {
      success: false,
      total: 3,
      completed: 3,
      succeededCount: 2,
      failedCount: 1,
      skippedCount: 0,
      code: 'time_not_frozen',
      steps: [
        failed(0, 'componentAction', 'time_not_frozen'),
        ok(1, 'componentAction'),
        ok(2, 'componentAction'),
      ],
    },
    [
      { action: 'time.step', params: {} },
      { action: 'time.freeze', params: {} },
      { action: 'time.step', params: {} },
    ],
  ],
  [
    'a malformed step fails as itself, and a well-formed one beside it still runs',
    wireBody({
      actions: [
        { type: 'componentAction', actionId: 'time.freeze' },
        { type: 'componentAction', componentId: WORLD },
        { type: 'componentAction', componentId: WORLD, actionId: 'time.freeze', params: 'n=3' },
        worldStep('time.freeze'),
      ],
      stop_on_error: false,
    }),
    {
      success: false,
      total: 4,
      completed: 4,
      succeededCount: 1,
      failedCount: 3,
      skippedCount: 0,
      code: 'UB-VALIDATION-ERROR',
      steps: [
        failed(0, 'componentAction', 'UB-VALIDATION-ERROR'),
        failed(1, 'componentAction', 'UB-VALIDATION-ERROR'),
        failed(2, 'componentAction', 'UB-VALIDATION-ERROR'),
        ok(3, 'componentAction'),
      ],
    },
    [{ action: 'time.freeze', params: {} }],
  ],
  [
    'an unknown component stops the batch',
    { actions: [worldStep('time.freeze', { componentId: 'scene:nope' }), { type: 'snapshot' }] },
    {
      success: false,
      total: 2,
      completed: 1,
      succeededCount: 0,
      failedCount: 1,
      skippedCount: 1,
      code: 'UB-ELEM-NOT-FOUND',
      steps: [failed(0, 'componentAction', 'UB-ELEM-NOT-FOUND')],
    },
    [],
  ],
  [
    'a timeoutMs on the step reaches the executor, which refuses it and runs nothing',
    {
      actions: [
        worldStep('time.freeze', { timeoutMs: -5 }),
        worldStep('time.freeze', { timeoutMs: 5000 }),
      ],
      stopOnFailure: false,
    },
    {
      success: false,
      total: 2,
      completed: 2,
      succeededCount: 1,
      failedCount: 1,
      skippedCount: 0,
      code: 'UB-VALIDATION-ERROR',
      steps: [failed(0, 'componentAction', 'UB-VALIDATION-ERROR'), ok(1, 'componentAction')],
    },
    [{ action: 'time.freeze', params: {} }],
  ],
  [
    'a tabId on a step is refused as that step, runs nothing and stops the batch',
    { actions: [worldStep('time.freeze', { tabId: 'tab-2' }), worldStep('time.freeze')] },
    {
      success: false,
      total: 2,
      completed: 1,
      succeededCount: 0,
      failedCount: 1,
      skippedCount: 1,
      code: 'UB-VALIDATION-ERROR',
      steps: [failed(0, 'componentAction', 'UB-VALIDATION-ERROR')],
    },
    [],
  ],
  [
    'a targetTabId on a step is refused as that step, runs nothing, and stopOnError false runs on',
    {
      actions: [worldStep('time.freeze', { targetTabId: 'tab-2' }), worldStep('time.freeze')],
      stopOnError: false,
    },
    {
      success: false,
      total: 2,
      completed: 2,
      succeededCount: 1,
      failedCount: 1,
      skippedCount: 0,
      code: 'UB-VALIDATION-ERROR',
      steps: [failed(0, 'componentAction', 'UB-VALIDATION-ERROR'), ok(1, 'componentAction')],
    },
    [{ action: 'time.freeze', params: {} }],
  ],
];

describe('controlBatch componentAction step · one contract on the page and in-process', () => {
  let world: ReturnType<typeof registerWorld>;

  beforeEach(() => {
    world = registerWorld();
  });

  it.for(COMPONENT_CASES)(
    '%s',
    { timeout: 30_000 },
    async ([, request, expected, expectedCalls], { api, handlers }) => {
      const page = (await api.execute('controlBatch', request)) as ControlBatchResponse;
      expect(contract(page)).toEqual(expected);
      expect(world.calls).toEqual(expectedCalls);

      world.reset();
      const envelope = await handlers.controlBatch(request);
      expect(envelope.success).toBe(expected.success);
      expect(envelope.code).toBe(expected.code);
      const inProcess = envelope.data as ControlBatchResponse;
      expect(contract(inProcess)).toEqual(expected);
      if (!expected.success) expect(envelope.error).toBe(inProcess.error);
      expect(world.calls).toEqual(expectedCalls);
    }
  );

  it('an unknown action on a known component fails its step and stops the batch', async ({
    api,
    handlers,
  }) => {
    // Each transport names the cause in its own code today (the in-page
    // `executeComponentAction` answers a bare failure, the executor a
    // `failureDetails`), so the contract pinned here is the verdict, not a code;
    // the next test pins each transport's code as it is today.
    const request: ControlBatchRequest = {
      actions: [worldStep('time.warp'), { type: 'snapshot' }],
    };
    const page = (await api.execute('controlBatch', request)) as ControlBatchResponse;
    const envelope = await handlers.controlBatch(request);
    const inProcess = envelope.data as ControlBatchResponse;
    for (const batch of [page, inProcess]) {
      expect(batch).toMatchObject({
        success: false,
        total: 2,
        completed: 1,
        failedCount: 1,
        skippedCount: 1,
      });
      expect(batch.results[0]).toMatchObject({
        index: 0,
        type: 'componentAction',
        success: false,
        error: expect.stringContaining('time.warp'),
      });
    }
    expect(world.calls).toEqual([]);
  });

  // Each transport's own code for the same unknown action, pinned as it is today:
  // the page's `executeComponentAction` checks the action itself and answers a
  // bare failure whose code derives as UB-ELEM-NOT-FOUND; the in-process handler
  // runs the executor, whose answer carries UB-UNSUPPORTED-ACTION. The difference
  // is deliberate until the follow-up edge that unifies it lands (coord edge
  // fce1c741); that change then edits THIS test, so unifying the codes is a visible
  // edit and no drive-by. An unknown COMPONENT already agrees, in the table above.
  it('an unknown action keeps each transport its own code: the page UB-ELEM-NOT-FOUND, in-process UB-UNSUPPORTED-ACTION', async ({
    api,
    handlers,
  }) => {
    const request: ControlBatchRequest = {
      actions: [worldStep('time.warp'), { type: 'snapshot' }],
    };
    const page = (await api.execute('controlBatch', request)) as ControlBatchResponse;
    const envelope = await handlers.controlBatch(request);
    const inProcess = envelope.data as ControlBatchResponse;

    expect(page.results[0].code).toBe('UB-ELEM-NOT-FOUND');
    expect(page.code).toBe('UB-ELEM-NOT-FOUND');

    expect(inProcess.results[0].code).toBe('UB-UNSUPPORTED-ACTION');
    expect(inProcess.code).toBe('UB-UNSUPPORTED-ACTION');
    expect(envelope.code).toBe('UB-UNSUPPORTED-ACTION');
    expect(world.calls).toEqual([]);
  });

  it('a malformed step names what is wrong with it, on both transports', async ({
    api,
    handlers,
  }) => {
    const request = {
      actions: [
        { type: 'componentAction', actionId: 'time.freeze' },
        { type: 'componentAction', componentId: WORLD },
        { type: 'componentAction', componentId: WORLD, actionId: 'time.freeze', params: 'n=3' },
      ],
      stop_on_error: false,
    };
    const page = (await api.execute('controlBatch', request)) as ControlBatchResponse;
    const envelope = await handlers.controlBatch(wireBody(request));
    for (const batch of [page, envelope.data as ControlBatchResponse]) {
      expect(batch.results.map((r) => r.error)).toEqual([
        expect.stringContaining('"componentId" is missing'),
        expect.stringContaining('"actionId" is missing'),
        expect.stringContaining('"params" must be an object, got a string'),
      ]);
    }
    expect(world.calls).toEqual([]);
  });

  it('verifyEffect true, false and unset answer effectVerification the same way on both transports', async ({
    api,
    handlers,
  }) => {
    const drawer = registerDrawer();
    const request: ControlBatchRequest = {
      actions: [
        drawerStep('open.a', { verifyEffect: true }),
        drawerStep('open.b', { verifyEffect: false }),
        drawerStep('open.c'),
      ],
    };
    const page = (await api.execute('controlBatch', request)) as ControlBatchResponse;
    drawer.reset();
    const envelope = await handlers.controlBatch(request);
    for (const batch of [page, envelope.data as ControlBatchResponse]) {
      expect(batch.success).toBe(true);
      // Asked for, declined, and left to the declared signature: one verdict per step.
      expect(
        batch.results.map(
          (r) =>
            (r.data as { effectVerification?: { outcome: string } }).effectVerification?.outcome
        )
      ).toEqual(['Confirmed', undefined, 'Confirmed']);
    }
  });

  it('a requestId on the step is echoed by the answer on both transports', async ({
    api,
    handlers,
  }) => {
    const request: ControlBatchRequest = {
      actions: [worldStep('time.freeze', { requestId: 'req-7' })],
    };
    const page = (await api.execute('controlBatch', request)) as ControlBatchResponse;
    world.reset();
    const envelope = await handlers.controlBatch(request);
    for (const batch of [page, envelope.data as ControlBatchResponse]) {
      expect(batch.success).toBe(true);
      expect(batch.results[0].data).toMatchObject({ success: true, requestId: 'req-7' });
    }
  });

  it('a tab key on a step is refused in the same words on both transports, and runs nothing', async ({
    api,
    handlers,
  }) => {
    const request: ControlBatchRequest = {
      actions: [
        worldStep('time.freeze', { tabId: 'tab-1' }),
        worldStep('time.freeze', { targetTabId: null }),
        worldStep('time.freeze', { targetTabId: 'tab-2', tabId: 'tab-1' }),
      ],
      stop_on_error: false,
    };
    const tabRefusal = (key: string) =>
      `"${key}" is not accepted on a componentAction step: a step runs in the tab its batch was sent to`;
    const page = (await api.execute('controlBatch', request)) as ControlBatchResponse;
    const envelope = await handlers.controlBatch(request);
    const inProcess = envelope.data as ControlBatchResponse;
    for (const batch of [page, inProcess]) {
      expect(batch.results.map((r) => [r.type, r.success, r.code])).toEqual([
        ['componentAction', false, 'UB-VALIDATION-ERROR'],
        ['componentAction', false, 'UB-VALIDATION-ERROR'],
        ['componentAction', false, 'UB-VALIDATION-ERROR'],
      ]);
      expect(batch.results.map((r) => r.error)).toEqual([
        expect.stringContaining(`refused: ${tabRefusal('tabId')}. Expected `),
        expect.stringContaining(`refused: ${tabRefusal('targetTabId')}. Expected `),
        expect.stringContaining(
          `refused: ${tabRefusal('tabId')}; ${tabRefusal('targetTabId')}. Expected `
        ),
      ]);
      expect(batch.results[0].data).toMatchObject({
        success: false,
        failureDetails: { errorCode: 'INVALID_REQUEST', elementId: WORLD },
      });
    }
    // One reader makes both answers, so the page and the server word them alike.
    expect(page.results.map((r) => r.error)).toEqual(inProcess.results.map((r) => r.error));
    expect(world.calls).toEqual([]);
  });

  it('__callerUserId, and tabId and targetTabId inside params, never reach the action as params', async ({
    api,
    handlers,
  }) => {
    const request: ControlBatchRequest = {
      actions: [
        worldStep('time.step', {
          __callerUserId: 'user-1',
          params: {
            n: 4,
            tabId: 'tab-3',
            targetTabId: 'tab-4',
            nested: { __callerUserId: 'user-2', keep: 1 },
          },
        }),
      ],
    };
    const expectedCalls = [{ action: 'time.step', params: { n: 4, nested: { keep: 1 } } }];
    await api.execute('controlBatch', { actions: [worldStep('time.freeze')] });
    world.calls.length = 0;
    await api.execute('controlBatch', request);
    expect(world.calls).toEqual(expectedCalls);

    world.calls.length = 0;
    await handlers.controlBatch(request);
    expect(world.calls).toEqual(expectedCalls);
  });
});
