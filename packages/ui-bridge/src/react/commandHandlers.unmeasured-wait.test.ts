/**
 * The React relay's twins of `server/handlers.unmeasured-wait.test.ts` and of
 * the executor's unmeasured wait (plan
 * `2026-12-05-ui-bridge-dom-hit-test-that-sampled-nothing-reads-visible`,
 * Phase 1).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { executeCommand, type BridgeAccess } from './commandHandlers';
import { getGlobalRegistry, resetGlobalRegistry } from '../core/registry';
import type { GeometryReading } from '../core/types';
import { makeSceneHost, readerOf, reading } from '../core/__fixtures__/geometry-scene';

const bridge: BridgeAccess = {
  elements: [],
  getElement: () => undefined,
  components: [],
  workflows: [],
};

const HIDDEN = reading({ visible: false, visibilityReason: 'hidden' });

function register(value: GeometryReading | null, id = 'go') {
  getGlobalRegistry().registerElement(id, makeSceneHost(), {
    geometry: readerOf(value),
    label: 'Go',
    customActions: { click: { id: 'click', handler: () => 'clicked' } },
  });
}

describe('relay waits on an unmeasured visibility', () => {
  beforeEach(() => resetGlobalRegistry());
  afterEach(() => {
    resetGlobalRegistry();
    document.body.innerHTML = '';
  });

  const waitVisible = (
    predicate: { id: string } | { label: string } = { id: 'go' },
    timeoutMs = 100
  ) =>
    executeCommand(
      'waitForElementRegistered',
      { predicate, requirement: 'visible', timeoutMs, pollMs: 50 },
      bridge
    );

  it('28: waitForElementRegistered answers unmeasured', async () => {
    register(null);
    expect(await waitVisible()).toMatchObject({
      reason: 'unmeasured',
      code: 'hit_test_unmeasurable',
      closestMatch: { id: 'go' },
    });
  });

  it('over a hidden element it times out', async () => {
    register(HIDDEN);
    const answer = await waitVisible();
    expect(answer).toMatchObject({ reason: 'timeout' });
    expect(answer).not.toHaveProperty('code');
  });

  const conditionWait = () =>
    executeCommand(
      'waitForElementByCondition',
      { selector: { aria_label: 'Go' }, condition: 'visible', timeout_ms: 100 },
      bridge
    );

  it('34: waitForElementByCondition answers unmeasured', async () => {
    register(null);
    expect(await conditionWait()).toMatchObject({
      matched: false,
      reason: 'unmeasured',
      code: 'hit_test_unmeasurable',
    });
  });

  it('35: a click that waited for it to be visible answers unmeasurable', async () => {
    register(null);
    expect(
      await executeCommand(
        'executeElementAction',
        {
          id: 'go',
          request: { action: 'click', waitOptions: { state: { visible: true }, timeout: 150 } },
        },
        bridge
      )
    ).toMatchObject({
      success: false,
      failureDetails: { errorCode: 'UB-OBS-HIT-TEST-UNMEASURABLE' },
    });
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
    // Fake timers: on real ones a loaded machine can end the wait before the removal.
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

  it.each(['visible', 'absent'])(
    'an expectation of %s that could not be measured says so',
    async (state) => {
      register(null);
      const live: BridgeAccess = {
        ...bridge,
        getElement: (id) => getGlobalRegistry().getElement(id),
      };
      expect(
        await executeCommand('expectElement', { id: 'go', request: { state, timeout: 0 } }, live)
      ).toMatchObject({ passed: false, reason: 'unmeasured', code: 'hit_test_unmeasurable' });
    }
  );
});
