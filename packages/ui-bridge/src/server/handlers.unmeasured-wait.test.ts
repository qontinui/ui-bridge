/**
 * The server's waits over an element whose visibility was not measured (plan
 * `2026-12-05-ui-bridge-dom-hit-test-that-sampled-nothing-reads-visible`,
 * Phase 1, D4): a `visible` wait that runs out on it answers unmeasured, not
 * "never visible".
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createActionExecutor } from '../control/action-executor';
import { getGlobalRegistry, resetGlobalRegistry } from '../core/registry';
import type { GeometryReading } from '../core/types';
import { makeSceneHost, reading } from '../core/__fixtures__/geometry-scene';
import { aiExecuteRequest } from './__fixtures__/handlers-ai-execute';
import { makeRegistryLike } from './__fixtures__/registry-like';
import { createHandlers } from './handlers';

const HIDDEN = reading({ visible: false, visibilityReason: 'hidden' });

const makeHandlers = () =>
  createHandlers(makeRegistryLike(), createActionExecutor(getGlobalRegistry()));

function register(value: GeometryReading | null, id = 'go') {
  getGlobalRegistry().registerElement(id, makeSceneHost(), {
    geometry: () => {
      // As a scene that has not rendered the entity: it then reads `unmeasured`.
      if (value === null) throw new Error('no reading for this entity');
      return value;
    },
    label: 'Go',
    type: 'button',
    role: 'button',
  });
}

describe('server waits on an unmeasured visibility', () => {
  beforeEach(() => resetGlobalRegistry());
  afterEach(() => {
    resetGlobalRegistry();
    document.body.innerHTML = '';
  });

  it('22: an NL wait answers unmeasurable end to end', async () => {
    register(null);
    const aiExecute = makeHandlers().aiExecute!;
    const res = await aiExecute(aiExecuteRequest({ instruction: 'wait for Go', timeout: 150 }));
    expect(res.success).toBe(false);
    expect(res.code).toBe('UB-OBS-HIT-TEST-UNMEASURABLE');
    expect(res.data).toMatchObject({ errorCode: 'UB-OBS-HIT-TEST-UNMEASURABLE' });
  });

  const waitVisible = async (
    predicate: { id: string } | { label: string } = { id: 'go' },
    timeoutMs = 100
  ) =>
    (
      await makeHandlers().waitForElementRegistered({
        predicate,
        requirement: 'visible',
        timeoutMs,
        pollMs: 50,
      })
    ).data;

  it('26: waitForElementRegistered answers unmeasured', async () => {
    register(null);
    expect(await waitVisible()).toMatchObject({
      reason: 'unmeasured',
      code: 'hit_test_unmeasurable',
      closestMatch: { id: 'go' },
    });
  });

  it('27: over a hidden element it times out', async () => {
    register(HIDDEN);
    const data = await waitVisible();
    expect(data).toMatchObject({ reason: 'timeout', closestMatch: { id: 'go' } });
    expect(data).not.toHaveProperty('code');
  });

  const conditionWait = async () =>
    (
      await makeHandlers().waitForElementByCondition({
        selector: { aria_label: 'Go' },
        condition: 'visible',
        timeout_ms: 100,
      })
    ).data;

  it('33: the condition wait answers unmeasured', async () => {
    register(null);
    expect(await conditionWait()).toMatchObject({
      matched: false,
      reason: 'unmeasured',
      code: 'hit_test_unmeasurable',
    });
  });

  it('over a hidden element the condition wait names no reason', async () => {
    register(HIDDEN);
    const data = await conditionWait();
    expect(data?.matched).toBe(false);
    expect(data).not.toHaveProperty('reason');
  });

  it.each([
    ['the unmeasured row first', null, HIDDEN],
    ['the hidden row first', HIDDEN, null],
  ])('both waits answer unmeasured when any match is: %s', async (_order, first, second) => {
    register(first, 'go-1');
    register(second, 'go-2');
    expect(await waitVisible({ label: 'Go' })).toMatchObject({ reason: 'unmeasured' });
    expect(await conditionWait()).toMatchObject({ reason: 'unmeasured' });
  });

  it('an element removed during the wait is a timeout, not unmeasured', async () => {
    // Fake timers: on real ones a loaded machine can remove the element before the first poll.
    vi.useFakeTimers();
    try {
      register(null);
      setTimeout(() => getGlobalRegistry().unregisterElement('go'), 200);
      const wait = waitVisible({ id: 'go' }, 500);
      await vi.advanceTimersByTimeAsync(600);
      expect(await wait).toMatchObject({ reason: 'timeout', closestMatch: { id: 'go' } });
    } finally {
      vi.useRealTimers();
    }
  });

  const expectState = async (state: 'visible' | 'absent' | 'disabled') =>
    makeHandlers().expectElement!('go', { state, timeout: 0 });

  it.each(['visible', 'absent'] as const)(
    'an expectation of %s that could not be measured says so',
    async (state) => {
      register(null);
      const res = await expectState(state);
      expect(res.data).toMatchObject({
        passed: false,
        reason: 'unmeasured',
        code: 'hit_test_unmeasurable',
      });
    }
  );

  it('a failed expectation that was measured, or reads no visibility, names no reason', async () => {
    register(null);
    expect((await expectState('disabled')).data).not.toHaveProperty('reason');
    resetGlobalRegistry();
    register(HIDDEN);
    expect((await expectState('visible')).data).not.toHaveProperty('reason');
  });
});
