/**
 * The React relay's twins of `server/handlers.unmeasured-wait.test.ts` and of
 * the executor's unmeasured wait (plan
 * `2026-12-05-ui-bridge-dom-hit-test-that-sampled-nothing-reads-visible`,
 * Phase 1).
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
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

function register(value: GeometryReading | null) {
  getGlobalRegistry().registerElement('go', makeSceneHost(), {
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

  const waitVisible = () =>
    executeCommand(
      'waitForElementRegistered',
      { predicate: { id: 'go' }, requirement: 'visible', timeoutMs: 100, pollMs: 50 },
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
    register(reading({ visible: false, visibilityReason: 'hidden' }));
    const answer = await waitVisible();
    expect(answer).toMatchObject({ reason: 'timeout' });
    expect(answer).not.toHaveProperty('code');
  });

  it('34: waitForElementByCondition answers unmeasured', async () => {
    register(null);
    expect(
      await executeCommand(
        'waitForElementByCondition',
        { selector: { aria_label: 'Go' }, condition: 'visible', timeout_ms: 100 },
        bridge
      )
    ).toMatchObject({ matched: false, reason: 'unmeasured', code: 'hit_test_unmeasurable' });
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
});
