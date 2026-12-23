/**
 * `NLActionExecutor` answers the action executor's own failure code, and waits
 * for the condition the instruction names (plan
 * `2026-12-05-ui-bridge-dom-hit-test-that-sampled-nothing-reads-visible`,
 * Phase 1, D8). The control for an executor that names no code is
 * `integration.test.ts` "should return ACTION_FAILED when executor fails".
 */

import { describe, expect, it, vi } from 'vitest';
import type {
  ActionExecutor,
  ControlActionResponse,
  DiscoveredElement,
  WaitResult,
} from '../control/types';
import type { UiBridgeErrorCode } from '../diagnostics';
import { ActuationRecorder } from '../control/actuation';
import { makeControlSnapshot } from '../control/__fixtures__/control-snapshot';
import { makeElementState } from '../core/__fixtures__/element-builders';
import { scrubContentRequired, verdictOf } from '../core/redaction';
import { createNLActionExecutor, type NLActionExecutor } from './nl-action-executor';
import { parseNLInstruction } from './nl-action-parser';
import type { NLActionResponse } from './types';

const GO = scrubContentRequired('Go', verdictOf(document.createElement('div')));

const goButton: DiscoveredElement = {
  id: 'go',
  type: 'button',
  label: GO,
  tagName: 'button',
  role: 'button',
  accessibleName: GO,
  actions: ['click'],
  state: makeElementState({ textContent: GO }),
  registered: true,
};

function failing(error: string, errorCode: UiBridgeErrorCode): ControlActionResponse {
  return {
    success: false,
    error,
    failureDetails: { errorCode, message: error, suggestedActions: [], retryRecommended: false },
    durationMs: 1,
    timestamp: 0,
  };
}

function setup(stubs: { action?: ControlActionResponse; wait?: WaitResult }) {
  const notUsed = (name: string) => vi.fn().mockRejectedValue(new Error(`${name} is not mocked`));
  const waitFor = stubs.wait
    ? vi.fn<ActionExecutor['waitFor']>().mockResolvedValue(stubs.wait)
    : notUsed('waitFor');
  const actionExecutor: ActionExecutor = {
    executeAction: stubs.action
      ? vi.fn<ActionExecutor['executeAction']>().mockResolvedValue(stubs.action)
      : notUsed('executeAction'),
    waitFor,
    executeComponentAction: notUsed('executeComponentAction'),
    predictComponentAction: notUsed('predictComponentAction'),
    fillForm: notUsed('fillForm'),
    find: notUsed('find'),
    discover: notUsed('discover'),
    getSnapshot: vi.fn().mockResolvedValue(makeControlSnapshot({ timestamp: 0 })),
  };
  const executor = createNLActionExecutor();
  executor.setActionExecutor(actionExecutor);
  executor.updateElements([goButton]);
  return { executor, waitFor };
}

const unmet = (visibilityReason: 'hidden' | 'unmeasured'): WaitResult => ({
  met: false,
  waitedMs: 100,
  state: makeElementState({ visible: false, visibilityReason }),
});

describe('NLActionExecutor failure codes', () => {
  it("17: an action's failure answers the executor's code and that code's advice", async () => {
    const { executor } = setup({ action: failing('no sample', 'UB-OBS-HIT-TEST-UNMEASURABLE') });
    const response = await executor.execute({ instruction: 'click Go' });

    expect(response.success).toBe(false);
    expect(response.errorCode).toBe('UB-OBS-HIT-TEST-UNMEASURABLE');
    expect(response.error).toBe('no sample');
    expect(response.suggestions).toEqual([
      "Read `unknown.detail` for the hit-test arm that could not measure, and treat the target's reachability as not known rather than as reachable",
      'Measure in a real browser layout, with the target scrolled into view and in a same-origin frame, then act again',
      'For a geometry-backed element, re-read once the scene has rendered the entity, or check the geometry reader',
    ]);
  });

  it("the advice is the executor's, with this failure's values filled in", async () => {
    const response = failing('timed out', 'UB-ACTION-TIMEOUT');
    response.failureDetails!.suggestedActions = [
      { suggestion: 'Increase the timeout (it was 150ms)', confidence: 1, retryable: true },
    ];
    const { executor } = setup({ action: response });
    const { suggestions } = await executor.execute({ instruction: 'click Go' });
    expect(suggestions).toEqual(['Increase the timeout (it was 150ms)']);
  });

  it('18: so does a parsed action', async () => {
    const { executor } = setup({ action: failing('no sample', 'UB-OBS-HIT-TEST-UNMEASURABLE') });
    const response = await executor.executeParsed(parseNLInstruction('click Go')!);
    expect(response.errorCode).toBe('UB-OBS-HIT-TEST-UNMEASURABLE');
  });

  it('19: so does a page scroll, for any catalog code', async () => {
    const { executor } = setup({ action: failing('stalled', 'UB-ACTION-TIMEOUT') });
    const response = await executor.execute({ instruction: 'scroll down' });
    expect(response.success).toBe(false);
    expect(response.errorCode).toBe('UB-ACTION-TIMEOUT');
  });

  it.each<[string, (executor: NLActionExecutor) => Promise<NLActionResponse>]>([
    ['an instruction', (executor) => executor.execute({ instruction: 'click Go' })],
    ['a parsed action', (executor) => executor.executeParsed(parseNLInstruction('click Go')!)],
    ['a page scroll', (executor) => executor.execute({ instruction: 'scroll down' })],
  ])('%s that failed after it ran answers its code, advice and actuation', async (_door, run) => {
    const action = failing('timed out', 'UB-ACTION-TIMEOUT');
    action.failureDetails!.suggestedActions = [
      { suggestion: 'Increase the timeout (it was 150ms)', confidence: 1, retryable: true },
    ];
    action.actuation = ActuationRecorder.forElement(
      document.createElement('button'),
      'click',
      undefined,
      false
    ).report();
    const response = await run(setup({ action }).executor);

    expect(response.success).toBe(false);
    expect(response.errorCode).toBe('UB-ACTION-TIMEOUT');
    expect(response.suggestions).toEqual(['Increase the timeout (it was 150ms)']);
    expect(response.actuation).toBe(action.actuation);
  });

  it('23: a visible wait that ran out on an unmeasured element is unmeasurable', async () => {
    const { executor } = setup({ wait: unmet('unmeasured') });
    const response = await executor.execute({ instruction: 'wait for Go' });
    expect(response.success).toBe(false);
    expect(response.errorCode).toBe('UB-OBS-HIT-TEST-UNMEASURABLE');
  });

  it('24: one that ran out on a hidden element is an action failure', async () => {
    const { executor } = setup({ wait: unmet('hidden') });
    const response = await executor.execute({ instruction: 'wait for Go' });
    expect(response.success).toBe(false);
    expect(response.errorCode).toBe('UB-ACTION-FAILED');
  });
});

describe('NLActionExecutor wait conditions', () => {
  const met: WaitResult = {
    met: true,
    waitedMs: 0,
    state: makeElementState({ visible: false, visibilityReason: 'hidden' }),
  };

  it('25: "to be hidden" waits for hidden', async () => {
    const { executor, waitFor } = setup({ wait: met });
    const response = await executor.execute({ instruction: 'wait for Go to be hidden' });

    expect(response.success).toBe(true);
    expect(waitFor.mock.calls[0][1]).toMatchObject({
      visible: false,
      enabled: false,
      state: { visible: false },
    });
  });

  it.each([
    ['wait for Go', { visible: true }],
    ['wait for Go to be Visible', { visible: true }],
    ['wait for Go to appear', { visible: true }],
    ['wait for Go to disappear', { visible: false, enabled: false, state: { visible: false } }],
    ['wait for Go to become visible', { visible: true }],
    ['wait for Go to load', { visible: true }],
    ['wait until Go appears', { visible: true }],
    ['wait until Go disappears', { visible: false, enabled: false, state: { visible: false } }],
    ['wait  until Go is gone', { visible: false, enabled: false, state: { visible: false } }],
    ['wait for Go to be hidden.', { visible: false, enabled: false, state: { visible: false } }],
    ['wait for Go to go away', { visible: false, enabled: false, state: { visible: false } }],
    ['wait for Go to be hidden?', { visible: false, enabled: false, state: { visible: false } }],
    [
      'wait until Go is not  visible',
      { visible: false, enabled: false, state: { visible: false } },
    ],
    ['wait until Go has loaded', { visible: true }],
    ['wait until Go is gone', { visible: false, enabled: false, state: { visible: false } }],
    ['wait for Go to be enabled', { visible: false, enabled: true }],
    ['wait for Go to be disabled', { visible: false, enabled: false, state: { enabled: false } }],
    ['wait for Go to be focused', { visible: false, enabled: false, focused: true }],
  ])('"%s" waits for its condition', async (instruction, options) => {
    const { executor, waitFor } = setup({ wait: met });
    await executor.execute({ instruction });
    const { timeout: _timeout, ...sent } = waitFor.mock.calls[0][1];
    expect(sent).toEqual(options);
  });

  it('an enabled wait that ran out on an unmeasured element is not relabelled', async () => {
    const { executor } = setup({ wait: unmet('unmeasured') });
    const response = await executor.execute({ instruction: 'wait for Go to be enabled' });
    expect(response.errorCode).toBe('UB-ACTION-FAILED');
  });

  it.each([['wait for Go to be purple', '"purple"']])(
    '"%s" is a parse error naming its condition, and waits for nothing',
    async (instruction, named) => {
      const { executor, waitFor } = setup({ wait: met });
      const response = await executor.execute({ instruction });
      expect(response.success).toBe(false);
      expect(response.errorCode).toBe('UB-PARSE-ERROR');
      expect(response.error).toContain(named);
      expect(waitFor).not.toHaveBeenCalled();
    }
  );
});
