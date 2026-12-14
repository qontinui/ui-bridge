/**
 * `controlBatch` — the pure grammar and runner (`./control-batch.ts`).
 *
 * Every request spelling, every step spelling and every error arm, with
 * literal expectations. The deps are fakes: `runAction` answers from a table,
 * `snapshot` returns a fixed object and `now` is a counter, so each
 * `durationMs` is a known literal.
 *
 * Plan: 2026-11-08-relayed-ui-bridge-actions-have-no-browser-case (Phase 1, D2).
 */

import { describe, expect, it } from 'vitest';
import {
  CONTROL_BATCH_REQUEST_SHAPE,
  CONTROL_BATCH_STEP_SHAPE,
  MAX_BATCH_TOTAL_WAIT_MS,
  MAX_BATCH_WAIT_MS,
  readControlBatchRequest,
  runControlBatch,
  type ControlBatchComponentActionPayload,
  type ControlBatchDeps,
} from './control-batch';
import type { ElementActionCommandPayload } from '../react/element-command-payload';
import {
  COMPONENT_ACTION_REQUEST_FIELDS,
  componentActionInvocation,
} from '../server/component-action-invocation';

const SNAPSHOT = { elements: [{ id: 'dom-go' }], timestamp: 1 };

/** A failed action answer, as the dispatcher's `createActionFailure` shapes it. */
function notFound(id: string) {
  return {
    success: false,
    error: `Element ${id} not found`,
    failureDetails: { errorCode: 'ELEMENT_NOT_FOUND', elementId: id },
  };
}

/**
 * Deps whose clock advances by 1 per read; `runAction` and `runComponentAction`
 * record what they ran.
 */
function fakeDeps(
  answer: (p: ElementActionCommandPayload) => unknown = () => ({ success: true }),
  answerComponent: (p: ControlBatchComponentActionPayload) => unknown = () => ({ success: true })
) {
  const ran: ElementActionCommandPayload[] = [];
  const ranComponent: ControlBatchComponentActionPayload[] = [];
  let t = 0;
  const deps: ControlBatchDeps = {
    runAction: async (p) => {
      ran.push(p);
      return answer(p);
    },
    runComponentAction: async (p) => {
      ranComponent.push(p);
      return answerComponent(p);
    },
    snapshot: () => SNAPSHOT,
    now: () => t++,
  };
  return { deps, ran, ranComponent };
}

async function run(
  payload: unknown,
  answer?: (p: ElementActionCommandPayload) => unknown,
  answerComponent?: (p: ControlBatchComponentActionPayload) => unknown
) {
  const { deps, ran, ranComponent } = fakeDeps(answer, answerComponent);
  const response = await runControlBatch(readControlBatchRequest(payload), deps);
  return { response, ran, ranComponent };
}

const CLICK = { type: 'action', id: 'dom-go', request: { action: 'click' } };

/** The refusal a componentAction step fails with for a tab key of its own. */
const TAB_KEY_REFUSAL = (key: string) =>
  `"${key}" is not accepted on a componentAction step: a step runs in the tab its batch was sent to`;

describe('controlBatch request grammar', () => {
  it('"actions" carries the steps', async () => {
    const { response, ran } = await run({ actions: [CLICK] });
    expect(response.success).toBe(true);
    expect(response.total).toBe(1);
    expect(ran).toEqual([{ id: 'dom-go', request: { action: 'click' } }]);
  });

  it('"steps" is an alias of "actions"', async () => {
    const { response, ran } = await run({ steps: [CLICK] });
    expect(response.success).toBe(true);
    expect(response.total).toBe(1);
    expect(response.completed).toBe(1);
    expect(ran).toEqual([{ id: 'dom-go', request: { action: 'click' } }]);
  });

  it('"actions" wins when both are present', async () => {
    const { response } = await run({ actions: [], steps: [CLICK] });
    expect(response.total).toBe(0);
  });

  it.each([
    [{}, 'carries no "actions" array (alias "steps")'],
    [{ stop_on_error: true }, 'carries no "actions" array (alias "steps")'],
    [{ actions: 'click' }, '"actions" must be an array of steps, got a string'],
    [{ steps: { type: 'wait' } }, '"steps" must be an array of steps, got an object'],
    [[CLICK], 'must be a JSON object, got an array'],
    [null, 'must be a JSON object, got null'],
    [undefined, 'must be a JSON object, got nothing'],
  ])('%j is refused with INVALID_REQUEST (UB-VALIDATION-ERROR)', async (payload, problem) => {
    const reading = readControlBatchRequest(payload);
    expect(reading.ok).toBe(false);
    const { response, ran } = await run(payload);
    expect(response).toEqual({
      success: false,
      results: [],
      completed: 0,
      total: 0,
      succeededCount: 0,
      failedCount: 0,
      skippedCount: 0,
      durationMs: 1,
      error: expect.stringContaining(problem),
      code: 'UB-VALIDATION-ERROR',
    });
    expect(response.error).toContain('controlBatch request refused');
    expect(response.error).toContain('{"actions":[<step>, …]} (alias "steps")');
    expect(ran).toEqual([]);
  });

  it('"actions": [] is a requested empty batch: success, total 0', async () => {
    const { response } = await run({ actions: [] });
    expect(response).toEqual({
      success: true,
      results: [],
      completed: 0,
      total: 0,
      succeededCount: 0,
      failedCount: 0,
      skippedCount: 0,
      durationMs: 1,
    });
  });

  const FAIL_THEN_CLICK = [{ type: 'action', id: 'missing', request: { action: 'click' } }, CLICK];
  const answerMissing = (p: ElementActionCommandPayload) =>
    p.id === 'missing' ? notFound('missing') : { success: true };

  it.each([['stop_on_error'], ['stopOnError'], ['stopOnFailure']])(
    '"%s": false runs every step',
    async (key) => {
      const { response, ran } = await run(
        { actions: FAIL_THEN_CLICK, [key]: false },
        answerMissing
      );
      expect(ran.map((p) => p.id)).toEqual(['missing', 'dom-go']);
      expect(response.completed).toBe(2);
      expect(response.skippedCount).toBe(0);
    }
  );

  it.each([['stop_on_error'], ['stopOnError'], ['stopOnFailure']])(
    '"%s": true stops at the failure',
    async (key) => {
      const { response, ran } = await run({ actions: FAIL_THEN_CLICK, [key]: true }, answerMissing);
      expect(ran.map((p) => p.id)).toEqual(['missing']);
      expect(response.skippedCount).toBe(1);
    }
  );

  it('the default is stop-on-error', async () => {
    const { response, ran } = await run({ actions: FAIL_THEN_CLICK }, answerMissing);
    expect(ran.map((p) => p.id)).toEqual(['missing']);
    expect(response.completed).toBe(1);
    expect(response.skippedCount).toBe(1);
  });

  it('a non-boolean stop flag is ignored, as the runner ignores it', async () => {
    const { ran } = await run({ actions: FAIL_THEN_CLICK, stop_on_error: 'no' }, answerMissing);
    expect(ran.map((p) => p.id)).toEqual(['missing']);
  });

  it('the first boolean spelling wins', async () => {
    const { ran } = await run(
      { actions: FAIL_THEN_CLICK, stop_on_error: false, stopOnError: true },
      answerMissing
    );
    expect(ran.map((p) => p.id)).toEqual(['missing', 'dom-go']);
  });
});

describe('controlBatch step grammar', () => {
  it('a wait step sleeps and answers {waited_ms}', async () => {
    const { response } = await run({ actions: [{ type: 'wait', ms: 5 }] });
    expect(response.results).toEqual([
      { index: 0, type: 'wait', success: true, durationMs: 1, data: { waited_ms: 5 } },
    ]);
  });

  it('a snapshot step answers the snapshot', async () => {
    const { response } = await run({ actions: [{ type: 'snapshot' }] });
    expect(response.results).toEqual([
      { index: 0, type: 'snapshot', success: true, durationMs: 1, data: SNAPSHOT },
    ]);
  });

  it.each([
    ['{id, request}', { type: 'action', id: 'dom-go', request: { action: 'type', text: 'hi' } }],
    [
      '{elementId, request}',
      { type: 'action', elementId: 'dom-go', request: { action: 'type', text: 'hi' } },
    ],
    ['flat', { type: 'action', id: 'dom-go', action: 'type', text: 'hi' }],
    ['element_id (flat)', { type: 'action', element_id: 'dom-go', action: 'type', text: 'hi' }],
    [
      'element_id with request',
      { type: 'action', element_id: 'dom-go', request: { action: 'type', text: 'hi' } },
    ],
  ])('an action step in the %s spelling runs {id, request}', async (_name, step) => {
    const { response, ran } = await run({ actions: [{ ...step, label: 'typed' }] });
    expect(ran).toEqual([{ id: 'dom-go', request: { action: 'type', text: 'hi' } }]);
    expect(response.results).toEqual([
      {
        index: 0,
        type: 'action',
        label: 'typed',
        success: true,
        durationMs: 1,
        data: { success: true },
      },
    ]);
  });

  it("the SDK's historical {element_id, action, params} step keeps its params", async () => {
    const { ran } = await run({
      actions: [{ type: 'action', element_id: 'dom-go', action: 'scroll', params: { y: 10 } }],
    });
    expect(ran).toEqual([{ id: 'dom-go', request: { action: 'scroll', params: { y: 10 } } }]);
  });

  /**
   * Run one malformed step beside a valid one; assert it failed as itself. A step
   * that carries a string `label` fails carrying it, as a step that runs does.
   */
  async function refusedStep(step: unknown, problem: string, type: string) {
    const { response, ran, ranComponent } = await run({
      actions: [step, { type: 'snapshot' }],
      stop_on_error: false,
    });
    const [bad, good] = response.results;
    const label = (step as { label?: unknown } | null)?.label;
    expect(bad).toEqual({
      index: 0,
      type,
      ...(typeof label === 'string' ? { label } : {}),
      success: false,
      durationMs: 1,
      error: expect.stringContaining(problem),
      code: 'UB-VALIDATION-ERROR',
      data: {
        success: false,
        error: bad.error,
        failureDetails: {
          errorCode: 'INVALID_REQUEST',
          message: bad.error,
          elementId: expect.any(String),
          expectedPayload: CONTROL_BATCH_STEP_SHAPE,
        },
      },
    });
    expect(bad.error).toContain('controlBatch step 0 refused');
    expect(bad.error).toContain(CONTROL_BATCH_STEP_SHAPE);
    // The batch ran on: a malformed step is a failed step, never a thrown batch.
    expect(good).toMatchObject({ index: 1, type: 'snapshot', success: true });
    expect(ran).toEqual([]);
    expect(ranComponent).toEqual([]);
    expect(response.success).toBe(false);
    expect(response.failedCount).toBe(1);
  }

  it('an unknown type fails as that step', () =>
    refusedStep({ type: 'teleport' }, 'unknown step type "teleport"', 'teleport'));

  it('a step with no type fails as that step', () =>
    refusedStep({ ms: 5 }, 'names no "type"', 'invalid'));

  it('a non-string type fails as that step', () =>
    refusedStep({ type: 7 }, '"type" must be a string, got a number', 'invalid'));

  it('a non-object step fails as that step', () =>
    refusedStep('click', 'must be a JSON object, got a string', 'invalid'));

  it('an action step with no action fails as that step (the dispatcher grammar names it)', () =>
    refusedStep(
      { type: 'action', id: 'dom-go' },
      'names no action: "request.action" (or a flat top-level "action") is missing',
      'action'
    ));

  it('an action step with no element fails as that step', () =>
    refusedStep(
      { type: 'action', request: { action: 'click' } },
      'names no element: "id" (or "elementId") is missing',
      'action'
    ));

  it('an action step naming its element twice fails as that step', () =>
    refusedStep(
      { type: 'action', id: 'a', element_id: 'a', action: 'click' },
      'names its element twice',
      'action'
    ));

  it('a key beside "request" that nothing reads fails as that step', () =>
    refusedStep(
      { type: 'action', id: 'dom-go', request: { action: 'type' }, text: 'x' },
      '"text" is at the top level beside "request"',
      'action'
    ));

  it.each([[-1], [Number.NaN], ['5'], [undefined]])('a wait with ms %j fails as that step', (ms) =>
    refusedStep({ type: 'wait', ms }, '"ms" must be a finite, non-negative number', 'wait')
  );

  it.each([[MAX_BATCH_WAIT_MS + 1], [2 ** 31], [Number.MAX_SAFE_INTEGER]])(
    'a wait with ms %j, above the cap, fails as that step',
    (ms) =>
      refusedStep(
        { type: 'wait', ms },
        `"ms" must be at most 60000 (the longest one wait step may wait), got ${ms}`,
        'wait'
      )
  );

  it.each([[Number.POSITIVE_INFINITY], [Number.NEGATIVE_INFINITY], [-0.5]])(
    'a wait with ms %j fails as that step',
    (ms) => refusedStep({ type: 'wait', ms }, '"ms" must be a finite, non-negative number', 'wait')
  );

  it('a batch whose waits total more than the batch-wide cap is refused before any step runs', async () => {
    const { response, ran } = await run({
      actions: [
        CLICK,
        { type: 'wait', ms: 30_000 },
        { type: 'wait', ms: 30_000 },
        { type: 'wait', ms: 1 },
      ],
    });
    expect(ran).toEqual([]);
    expect(response).toMatchObject({
      success: false,
      results: [],
      total: 0,
      code: 'UB-VALIDATION-ERROR',
      error:
        `controlBatch request refused: its waits (wait steps, action steps' waitOptions ` +
        `timeouts, and action and componentAction steps' waitAfter timeouts) total 60001 ms, ` +
        `more than the 60000 ms one batch may wait. Expected ${CONTROL_BATCH_REQUEST_SHAPE}.`,
    });
  });

  /** An action step that waits up to `timeout` ms before clicking. */
  const waitingClick = (timeout?: number) => ({
    type: 'action',
    id: 'save',
    request: { action: 'click', waitOptions: timeout === undefined ? {} : { timeout } },
  });

  it("counts each action step's waitOptions timeout toward the batch-wide total", async () => {
    // Two action waits of 20 s each plus a 20.001 s wait step: over the cap.
    const { response, ran } = await run({
      actions: [waitingClick(20_000), waitingClick(20_000), { type: 'wait', ms: 20_001 }],
    });
    expect(ran).toEqual([]);
    expect(response).toMatchObject({ success: false, code: 'UB-VALIDATION-ERROR' });
    expect(String((response as { error?: unknown }).error)).toContain('total 60001 ms');
  });

  it('accepts action waits that keep the batch inside the cap', () => {
    expect(readControlBatchRequest({ actions: [waitingClick(20_000)] }).ok).toBe(true);
    expect(
      readControlBatchRequest({
        actions: [waitingClick(20_000), waitingClick(20_000), { type: 'wait', ms: 20_000 }],
      }).ok
    ).toBe(true);
  });

  it('counts the default timeout for an action step whose waitOptions names none', () => {
    // 6 × the 10 s default = 60 s, at the cap; a 7th is over it.
    const six = Array.from({ length: 6 }, () => waitingClick());
    expect(readControlBatchRequest({ actions: six }).ok).toBe(true);
    expect(readControlBatchRequest({ actions: [...six, waitingClick()] }).ok).toBe(false);
  });

  it('counts nothing for an action step whose waitOptions is null', () => {
    expect(
      readControlBatchRequest({
        actions: [
          { type: 'wait', ms: MAX_BATCH_TOTAL_WAIT_MS },
          { type: 'action', id: 'save', request: { action: 'click', waitOptions: null } },
        ],
      }).ok
    ).toBe(true);
  });

  it('counts nothing for an action wait past the wire cap: that step is refused when it runs', () => {
    expect(readControlBatchRequest({ actions: [waitingClick(50_000)] }).ok).toBe(true);
    expect(
      readControlBatchRequest({
        actions: [{ type: 'wait', ms: MAX_BATCH_TOTAL_WAIT_MS }, waitingClick(50_000)],
      }).ok
    ).toBe(true);
  });

  it('counts nothing for an action step without waitOptions or with a malformed one', () => {
    expect(
      readControlBatchRequest({
        actions: [
          { type: 'wait', ms: MAX_BATCH_TOTAL_WAIT_MS },
          CLICK,
          { type: 'action', id: 'save', request: { action: 'click', waitOptions: 'soon' } },
        ],
      }).ok
    ).toBe(true);
  });

  it('waits totalling exactly the batch-wide cap are accepted', () => {
    const reading = readControlBatchRequest({
      actions: [
        { type: 'wait', ms: 30_000 },
        { type: 'wait', ms: MAX_BATCH_TOTAL_WAIT_MS - 30_000 },
      ],
    });
    expect(reading.ok).toBe(true);
  });

  it('a wait step refused on its own does not count toward the batch-wide total', () => {
    const reading = readControlBatchRequest({
      actions: [
        { type: 'wait', ms: MAX_BATCH_WAIT_MS },
        { type: 'wait', ms: MAX_BATCH_WAIT_MS + 1 },
      ],
    });
    expect(reading.ok).toBe(true);
  });

  it('a wait of exactly the cap is a wait step', () => {
    expect(readControlBatchRequest({ actions: [{ type: 'wait', ms: MAX_BATCH_WAIT_MS }] })).toEqual(
      {
        ok: true,
        steps: [{ kind: 'wait', type: 'wait', ms: MAX_BATCH_WAIT_MS }],
        stopOnError: true,
      }
    );
  });

  it('a wait with a key it does not read fails as that step', () =>
    refusedStep({ type: 'wait', ms: 1, seconds: 2 }, '"seconds" not read by a wait step', 'wait'));

  it('a snapshot with a key it does not read fails as that step', () =>
    refusedStep(
      { type: 'snapshot', scope: 'x' },
      '"scope" not read by a snapshot step',
      'snapshot'
    ));

  it('a non-string label fails as that step', () =>
    refusedStep(
      { type: 'snapshot', label: 3 },
      '"label" must be a string, got a number',
      'snapshot'
    ));

  it.each([
    [{ actionId: 'time.freeze' }, '"componentId" is missing'],
    [{ componentId: 'scene:city' }, '"actionId" is missing'],
    [{}, '"componentId" is missing; "actionId" is missing'],
    [
      { componentId: 7, actionId: 'time.freeze' },
      '"componentId" must be a non-empty string, got a number',
    ],
    [
      { componentId: 'scene:city', actionId: ['x'] },
      '"actionId" must be a non-empty string, got an array',
    ],
    [
      { componentId: '', actionId: 'time.freeze' },
      '"componentId" must be a non-empty string, got an empty string',
    ],
    [
      { componentId: 'scene:city', actionId: null },
      '"actionId" must be a non-empty string, got null',
    ],
    [
      { componentId: 'c', actionId: 'a', params: 'n=3' },
      '"params" must be an object, got a string',
    ],
    [{ componentId: 'c', actionId: 'a', params: [3] }, '"params" must be an object, got an array'],
    [{ componentId: 'c', actionId: 'a', tabId: 'tab-1' }, TAB_KEY_REFUSAL('tabId')],
    [{ componentId: 'c', actionId: 'a', targetTabId: 'tab-2' }, TAB_KEY_REFUSAL('targetTabId')],
    [
      // Listed the other way round, refused in the order tabId, targetTabId.
      { componentId: 'c', actionId: 'a', targetTabId: 'tab-2', tabId: 'tab-1' },
      `${TAB_KEY_REFUSAL('tabId')}; ${TAB_KEY_REFUSAL('targetTabId')}`,
    ],
    [
      { actionId: 'a', params: 'n=3', tabId: 'tab-1', targetTabId: 'tab-2' },
      `"componentId" is missing; "params" must be an object, got a string; ` +
        `${TAB_KEY_REFUSAL('tabId')}; ${TAB_KEY_REFUSAL('targetTabId')}`,
    ],
    [
      // A refused step still names itself: its label rides on the failed result.
      { componentId: 'c', actionId: 'a', tabId: 'tab-1', label: 'advance' },
      TAB_KEY_REFUSAL('tabId'),
    ],
  ])('a componentAction step %j fails as that step: %s', (ids, problem) =>
    refusedStep({ type: 'componentAction', ...ids }, problem, 'componentAction')
  );

  it('a malformed componentAction step names the component it did name', async () => {
    const { response } = await run({
      actions: [{ type: 'componentAction', componentId: 'scene:city' }],
    });
    expect(response.results[0].data).toMatchObject({
      success: false,
      failureDetails: { errorCode: 'INVALID_REQUEST', elementId: 'scene:city' },
    });
  });

  it('a tab key on a componentAction step is refused in exactly these words, after every other problem', () => {
    const reading = readControlBatchRequest({
      actions: [
        { type: 'componentAction', actionId: 'a', params: 7, targetTabId: null, tabId: 'tab-1' },
      ],
    });
    expect(reading).toEqual({
      ok: true,
      stopOnError: true,
      steps: [
        {
          kind: 'invalid',
          type: 'componentAction',
          message:
            'controlBatch step 0 refused: "componentId" is missing; ' +
            '"params" must be an object, got a number; ' +
            '"tabId" is not accepted on a componentAction step: a step runs in the tab its batch was sent to; ' +
            '"targetTabId" is not accepted on a componentAction step: a step runs in the tab its batch was sent to. ' +
            `Expected ${CONTROL_BATCH_STEP_SHAPE}.`,
          elementId: '',
        },
      ],
    });
  });

  describe.each([['tabId'], ['targetTabId']])(
    'a %s of its own on a componentAction step',
    (key) => {
      const REFUSAL = TAB_KEY_REFUSAL(key);

      it.each([
        ['a string', 'tab-1'],
        ['an empty string', ''],
        ['null', null],
        ['a number', 7],
        ['false', false],
        ['an object', {}],
        ['an array', ['tab-1']],
        // JSON cannot carry it, an in-process caller can: the key is the step's own.
        ['undefined', undefined],
      ])(
        'is refused whatever its value (%s), runs nothing and stops the batch',
        async (_kind, value) => {
          const { response, ran, ranComponent } = await run({
            actions: [
              {
                type: 'componentAction',
                componentId: 'scene:city',
                actionId: 'time.step',
                [key]: value,
              },
              { type: 'snapshot' },
            ],
          });
          expect(ran).toEqual([]);
          expect(ranComponent).toEqual([]);
          expect(response.results).toHaveLength(1);
          expect(response.results[0]).toMatchObject({
            index: 0,
            type: 'componentAction',
            success: false,
            code: 'UB-VALIDATION-ERROR',
            error: expect.stringContaining(REFUSAL),
            data: { failureDetails: { errorCode: 'INVALID_REQUEST', elementId: 'scene:city' } },
          });
          expect(response).toMatchObject({
            success: false,
            completed: 1,
            total: 2,
            failedCount: 1,
            skippedCount: 1,
            code: 'UB-VALIDATION-ERROR',
          });
        }
      );

      it('under stop_on_error: false the steps after it still run', async () => {
        const { response, ranComponent } = await run({
          actions: [
            {
              type: 'componentAction',
              componentId: 'scene:city',
              actionId: 'time.step',
              [key]: 'tab-1',
            },
            { type: 'snapshot' },
            { type: 'componentAction', componentId: 'scene:city', actionId: 'time.freeze' },
          ],
          stop_on_error: false,
        });
        expect(response.results.map((r) => [r.type, r.success, r.code])).toEqual([
          ['componentAction', false, 'UB-VALIDATION-ERROR'],
          ['snapshot', true, undefined],
          ['componentAction', true, undefined],
        ]);
        // The refused step ran nothing; the one after the snapshot did.
        expect(ranComponent.map((p) => p.actionId)).toEqual(['time.freeze']);
        expect(response.skippedCount).toBe(0);
      });
    }
  );

  it('a tab key the step only inherits is not its own, and is not refused', async () => {
    const inherited = Object.assign(Object.create({ tabId: 'tab-1', targetTabId: 'tab-2' }), {
      type: 'componentAction',
      componentId: 'scene:city',
      actionId: 'time.step',
    });
    const { response, ranComponent } = await run({ actions: [inherited] });
    expect(response.success).toBe(true);
    expect(ranComponent).toHaveLength(1);
    expect(ranComponent[0].request).toEqual({ action: 'time.step', params: {} });
  });
});

describe('controlBatch step shape text', () => {
  /** The names the shape's componentAction sentence lists beside "params". */
  function namedRequestFields(): string[] {
    const listed = /\(also ((?:"[^"]+"(?:, | and )?)+) beside "params"/.exec(
      CONTROL_BATCH_STEP_SHAPE
    );
    if (!listed) throw new Error(`no request-field sentence in: ${CONTROL_BATCH_STEP_SHAPE}`);
    return [...listed[1].matchAll(/"([^"]+)"/g)].map((name) => name[1]);
  }

  it("names the route's request fields beside params, as written", () => {
    expect(CONTROL_BATCH_STEP_SHAPE).toContain(
      '(also "requestId", "timeoutMs", "verifyEffect", "waitAfter", "waitAfterTimeout" and ' +
        '"waitAfterMinStable" beside "params", as on POST /control/component/:id/action/:actionId)'
    );
  });

  it('lists every field COMPONENT_ACTION_REQUEST_FIELDS holds but action and params, and no other', () => {
    // A key added to that list reaches the text with it; a key the list does not
    // hold cannot be in the text. A step names `action` by `actionId`, and shows
    // `params` in the grammar itself.
    expect(namedRequestFields()).toEqual(
      Object.keys(COMPONENT_ACTION_REQUEST_FIELDS).filter(
        (key) => key !== 'action' && key !== 'params'
      )
    );
    expect(namedRequestFields()).toEqual([
      'requestId',
      'timeoutMs',
      'verifyEffect',
      'waitAfter',
      'waitAfterTimeout',
      'waitAfterMinStable',
    ]);
  });
});

describe('controlBatch request shape text', () => {
  // The grammar a refused request quotes. The refusal tests above interpolate
  // the constant, so they cannot notice a step kind dropped from its text.
  it('names all four step kinds, as written', () => {
    expect(CONTROL_BATCH_REQUEST_SHAPE).toBe(
      '{"actions":[<step>, …]} (alias "steps"), each step an "action", "componentAction", ' +
        '"wait" or "snapshot" step, with an optional boolean ' +
        '"stop_on_error" (also "stopOnError" / "stopOnFailure"; default true)'
    );
  });
});

describe('controlBatch componentAction step', () => {
  const STEP = {
    type: 'componentAction',
    componentId: 'scene:city',
    actionId: 'time.step',
  };

  it('runs {componentId, actionId, request} and echoes its label', async () => {
    const { response, ran, ranComponent } = await run({
      actions: [{ ...STEP, params: { n: 3 }, label: 'advance' }],
    });
    expect(ran).toEqual([]);
    expect(ranComponent).toEqual([
      {
        componentId: 'scene:city',
        actionId: 'time.step',
        request: { action: 'time.step', params: { n: 3 } },
      },
    ]);
    expect(response.results).toEqual([
      {
        index: 0,
        type: 'componentAction',
        label: 'advance',
        success: true,
        durationMs: 1,
        data: { success: true },
      },
    ]);
  });

  it('forwards the request whole: params, requestId, timeoutMs and verifyEffect', async () => {
    const body = { params: { n: 3 }, requestId: 'r-1', timeoutMs: 500, verifyEffect: false };
    const { ranComponent } = await run({ actions: [{ ...STEP, ...body }] });
    expect(ranComponent).toHaveLength(1);
    expect(ranComponent[0].request).toEqual({
      action: 'time.step',
      params: { n: 3 },
      requestId: 'r-1',
      timeoutMs: 500,
      verifyEffect: false,
    });
    // The request IS what the route's own reader makes of the body, not a copy
    // of its field list: a field it lists reaches the executor from a step too.
    expect(ranComponent[0].request).toEqual(componentActionInvocation('time.step', body).request);
  });

  it('reads the flat spelling as the route does: params, with the request fields hoisted', async () => {
    const { ranComponent } = await run({
      actions: [{ ...STEP, actionId: 'layout.set', layoutId: 'single', timeoutMs: 40 }],
    });
    expect(ranComponent).toHaveLength(1);
    expect(ranComponent[0].request).toEqual({
      action: 'layout.set',
      params: { layoutId: 'single' },
      timeoutMs: 40,
    });
  });

  it('an explicit params wins over a flat key of the same name, as on the route', async () => {
    const { ranComponent } = await run({
      actions: [{ ...STEP, n: 1, m: 2, params: { n: 9 } }],
    });
    expect(ranComponent).toHaveLength(1);
    expect(ranComponent[0].request.params).toEqual({ n: 9, m: 2 });
  });

  it('strips __callerUserId from the step and params, and tabId and targetTabId from params, as the route does', async () => {
    const { ranComponent } = await run({
      actions: [
        {
          ...STEP,
          __callerUserId: 'user-1',
          params: {
            n: 3,
            tabId: 'tab-3',
            targetTabId: 'tab-4',
            nested: { __callerUserId: 'user-2', keep: 1 },
          },
        },
      ],
    });
    expect(ranComponent).toHaveLength(1);
    expect(ranComponent[0].request).toEqual({
      action: 'time.step',
      params: { n: 3, nested: { keep: 1 } },
    });
  });

  it("a param named like one of the step's own keys is written under params", async () => {
    const { ranComponent } = await run({
      actions: [{ ...STEP, params: { type: 'a', label: 'b', componentId: 'c', actionId: 'd' } }],
    });
    expect(ranComponent).toHaveLength(1);
    expect(ranComponent[0].request.params).toEqual({
      type: 'a',
      label: 'b',
      componentId: 'c',
      actionId: 'd',
    });
  });

  it.each([
    ['on the step', '"n":3,"__proto__":{"polluted":"yes"}'],
    ['inside params', '"params":{"n":3,"__proto__":{"polluted":"yes"}}'],
  ])(
    'a "__proto__" key %s is a param like any other, never a prototype',
    async (_where, fields) => {
      // JSON.parse defines "__proto__" as an OWN key, as a step off the wire has
      // it; an object literal would set the prototype instead.
      const step = JSON.parse(
        `{"type":"componentAction","componentId":"scene:city","actionId":"time.step",${fields}}`
      );
      const { response, ranComponent } = await run({ actions: [step] });
      expect(response.success).toBe(true);
      expect(ranComponent).toHaveLength(1);
      const { request } = ranComponent[0];
      const params = request.params as Record<string, unknown>;
      expect(Object.getPrototypeOf(request)).toBe(Object.prototype);
      expect(Object.getPrototypeOf(params)).toBe(Object.prototype);
      // The key is carried as the own key it came as, beside the other param.
      expect(Object.keys(params)).toEqual(['n', '__proto__']);
      expect(Object.getOwnPropertyDescriptor(params, '__proto__')?.value).toEqual({
        polluted: 'yes',
      });
      // Nothing the "__proto__" object holds reads as a param, or reached Object.prototype.
      expect(params.polluted).toBeUndefined();
      const fresh: Record<string, unknown> = {};
      expect(fresh.polluted).toBeUndefined();
    }
  );

  it('a JSON null params is no params, as on the route', async () => {
    const { response, ranComponent } = await run({ actions: [{ ...STEP, params: null }] });
    expect(response.success).toBe(true);
    expect(ranComponent).toHaveLength(1);
    expect(ranComponent[0].request).toEqual({ action: 'time.step', params: {} });
  });

  it('runs freeze, camera.set, step and a snapshot in order, as one batch of four results', async () => {
    const { response, ranComponent } = await run({
      actions: [
        { type: 'componentAction', componentId: 'scene:city', actionId: 'time.freeze' },
        {
          type: 'componentAction',
          componentId: 'scene:city',
          actionId: 'camera.set',
          params: { position: [6, 3, 12], target: [6, 0.5, 0] },
        },
        {
          type: 'componentAction',
          componentId: 'scene:city',
          actionId: 'time.step',
          params: { n: 5 },
        },
        { type: 'snapshot' },
      ],
    });
    expect(ranComponent.map((p) => p.actionId)).toEqual(['time.freeze', 'camera.set', 'time.step']);
    expect(response.success).toBe(true);
    expect(response.results.map((r) => [r.index, r.type, r.success])).toEqual([
      [0, 'componentAction', true],
      [1, 'componentAction', true],
      [2, 'componentAction', true],
      [3, 'snapshot', true],
    ]);
    expect(response.results[3].data).toEqual(SNAPSHOT);
  });

  const REFUSED = {
    success: false,
    error: 'freeze the scene before stepping it',
    code: 'time_not_frozen',
    failureDetails: { errorCode: 'UB-ACTION-FAILED', context: { code: 'time_not_frozen' } },
  };
  const refuseStep = (p: ControlBatchComponentActionPayload) =>
    p.actionId === 'time.step' ? REFUSED : { success: true };
  const REFUSED_BATCH = [
    { type: 'componentAction', componentId: 'scene:city', actionId: 'time.step', params: { n: 2 } },
    { type: 'snapshot' },
  ];

  it('a refused action fails the step with its own answer in data, and stops the batch', async () => {
    const { response, ranComponent } = await run({ actions: REFUSED_BATCH }, undefined, refuseStep);
    expect(ranComponent).toHaveLength(1);
    expect(response.results).toEqual([
      {
        index: 0,
        type: 'componentAction',
        success: false,
        durationMs: 1,
        data: REFUSED,
        error: 'freeze the scene before stepping it',
        code: 'time_not_frozen',
      },
    ]);
    expect(response).toMatchObject({
      success: false,
      completed: 1,
      total: 2,
      succeededCount: 0,
      failedCount: 1,
      skippedCount: 1,
      code: 'time_not_frozen',
      error:
        'controlBatch: 1 of 2 steps failed (first: step 0 (componentAction): freeze the scene before stepping it); 1 skipped after it (stop_on_error)',
    });
  });

  it('stop_on_error: false runs the steps after a refused action', async () => {
    const { response, ranComponent } = await run(
      { actions: REFUSED_BATCH, stop_on_error: false },
      undefined,
      refuseStep
    );
    // The action ran and refused (its own code, not a grammar refusal), and the
    // snapshot after it still ran.
    expect(ranComponent).toHaveLength(1);
    expect(response.results.map((r) => [r.type, r.success, r.code])).toEqual([
      ['componentAction', false, 'time_not_frozen'],
      ['snapshot', true, undefined],
    ]);
    expect(response.skippedCount).toBe(0);
    expect(response.success).toBe(false);
    expect(response.code).toBe('time_not_frozen');
  });

  it('a throwing component action fails as that step, keeping a typed code', async () => {
    const { response } = await run({ actions: [STEP] }, undefined, () => {
      throw Object.assign(new Error('boom'), { code: 'KABOOM' });
    });
    expect(response.results[0]).toEqual({
      index: 0,
      type: 'componentAction',
      success: false,
      durationMs: 1,
      data: { success: false, error: 'boom', code: 'KABOOM' },
      error: 'boom',
      code: 'KABOOM',
    });
  });

  it('a component action answering no verdict is a success, as an action step is', async () => {
    const { response } = await run({ actions: [STEP] }, undefined, () => ({ result: 'ok' }));
    expect(response.results[0]).toMatchObject({ success: true, data: { result: 'ok' } });
  });
});

describe('controlBatch outcomes', () => {
  const STEPS = [
    { type: 'action', id: 'dom-go', request: { action: 'click' }, label: 'go' },
    { type: 'action', id: 'missing', request: { action: 'click' }, label: 'gone' },
    { type: 'wait', ms: 0, label: 'pause' },
    { type: 'snapshot', label: 'after' },
  ];
  const answer = (p: ElementActionCommandPayload) =>
    p.id === 'missing' ? notFound('missing') : { success: true, elementId: p.id };

  it('stop-on-error true: the steps after a failure are skipped, with literal counts', async () => {
    const { response } = await run({ actions: STEPS }, answer);
    expect(response).toEqual({
      success: false,
      results: [
        {
          index: 0,
          type: 'action',
          label: 'go',
          success: true,
          durationMs: 1,
          data: { success: true, elementId: 'dom-go' },
        },
        {
          index: 1,
          type: 'action',
          label: 'gone',
          success: false,
          durationMs: 1,
          data: notFound('missing'),
          error: 'Element missing not found',
          code: 'UB-ELEM-NOT-FOUND',
        },
      ],
      completed: 2,
      total: 4,
      succeededCount: 1,
      failedCount: 1,
      skippedCount: 2,
      durationMs: 5,
      error:
        'controlBatch: 1 of 4 steps failed (first: step 1 (action): Element missing not found); 2 skipped after it (stop_on_error)',
      code: 'UB-ELEM-NOT-FOUND',
    });
  });

  it('stop-on-error false: every step runs, and the batch still fails', async () => {
    const { response } = await run({ actions: STEPS, stop_on_error: false }, answer);
    expect(response.results.map((r) => [r.index, r.type, r.label, r.success])).toEqual([
      [0, 'action', 'go', true],
      [1, 'action', 'gone', false],
      [2, 'wait', 'pause', true],
      [3, 'snapshot', 'after', true],
    ]);
    expect(response.completed).toBe(4);
    expect(response.succeededCount).toBe(3);
    expect(response.failedCount).toBe(1);
    expect(response.skippedCount).toBe(0);
    expect(response.success).toBe(false);
    expect(response.error).toBe(
      'controlBatch: 1 of 4 steps failed (first: step 1 (action): Element missing not found)'
    );
  });

  it('every step succeeding is the only success', async () => {
    const { response } = await run({ actions: [STEPS[0], STEPS[2], STEPS[3]] }, answer);
    expect(response.success).toBe(true);
    expect(response.succeededCount).toBe(3);
    expect(response.error).toBeUndefined();
    expect(response.code).toBeUndefined();
    expect(response.results.map((r) => r.label)).toEqual(['go', 'pause', 'after']);
  });

  it("a failing step's hoisted code is kept verbatim; its full answer is in data", async () => {
    const custom = {
      success: false,
      error: 'terminal has exited',
      code: 'TERMINAL_EXITED',
      exitCode: 1,
    };
    const { response } = await run({ actions: [CLICK] }, () => custom);
    expect(response.results[0]).toEqual({
      index: 0,
      type: 'action',
      success: false,
      durationMs: 1,
      data: custom,
      error: 'terminal has exited',
      code: 'TERMINAL_EXITED',
    });
    expect(response.code).toBe('TERMINAL_EXITED');
  });

  it('a throwing action fails as that step, keeping a typed code', async () => {
    const { response } = await run({ actions: [CLICK] }, () => {
      throw Object.assign(new Error('boom'), { code: 'KABOOM' });
    });
    expect(response.results[0]).toEqual({
      index: 0,
      type: 'action',
      success: false,
      durationMs: 1,
      data: { success: false, error: 'boom', code: 'KABOOM' },
      error: 'boom',
      code: 'KABOOM',
    });
  });

  it('a throwing snapshot fails as that step', async () => {
    const { deps } = fakeDeps();
    deps.snapshot = () => {
      throw new Error('registry gone');
    };
    const response = await runControlBatch(
      readControlBatchRequest({ actions: [{ type: 'snapshot' }] }),
      deps
    );
    expect(response.results[0]).toMatchObject({
      success: false,
      error: 'registry gone',
      code: 'UB-UNKNOWN-ERROR',
      data: { success: false, error: 'registry gone' },
    });
    expect(response.success).toBe(false);
  });

  it('a failing answer with no message gets one naming the step', async () => {
    const { response } = await run({ actions: [CLICK] }, () => ({ success: false }));
    expect(response.results[0].error).toBe(
      'controlBatch step 0 (action) failed but supplied no error message.'
    );
  });
});

describe('ControlBatchDeps.runComponentAction is a required dependency', () => {
  // Compile-time pin: a transport that omits `runComponentAction` must fail to
  // type-check. vitest strips types without checking them, so the assertion is
  // enforced by `tsc -p tsconfig.test.json` (the package's `typecheck` script):
  // if the dependency becomes optional, the directive below is unused and that
  // typecheck fails. Plan 2026-12-08-ui-bridge-componentaction-batch-pins-and-docs.
  it('a transport that omits it does not compile', () => {
    const omitted = () =>
      runControlBatch(
        readControlBatchRequest({ actions: [{ type: 'snapshot' }] }),
        // type-boundary: the directive IS the type assertion — deps without runComponentAction must not compile
        // @ts-expect-error runComponentAction is required on ControlBatchDeps
        {
          runAction: async () => ({ success: true }),
          snapshot: () => SNAPSHOT,
          now: () => 0,
        }
      );
    // Never invoked: the claim is the type error above, not a runtime outcome.
    expect(typeof omitted).toBe('function');
  });
});
