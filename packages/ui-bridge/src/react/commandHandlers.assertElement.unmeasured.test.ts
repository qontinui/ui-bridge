/**
 * The relay's `assert_element` on an element whose visibility was not measured
 * (plan `2026-12-05-ui-bridge-dom-hit-test-that-sampled-nothing-reads-visible`,
 * Phase 1, D7): the `visible` predicate is unknown, never passed or failed.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { executeCommand, type BridgeAccess } from './commandHandlers';
import { getGlobalRegistry, resetGlobalRegistry } from '../core/registry';
import type { ElementAssertionSpec } from '../core/types';
import { makeSceneHost, readerOf } from '../core/__fixtures__/geometry-scene';

const bridge: BridgeAccess = {
  elements: [],
  getElement: () => undefined,
  components: [],
  workflows: [],
};

/** Assert on `c`: an enabled geometry element whose reader returns no measurement. */
const assertUnmeasured = (spec: ElementAssertionSpec) =>
  executeCommand('assert_element', { elementId: 'c', spec }, bridge);

describe('assert_element on an unmeasured visibility', () => {
  beforeEach(() => {
    resetGlobalRegistry();
    getGlobalRegistry().registerElement('c', makeSceneHost(), { geometry: readerOf(null) });
  });

  afterEach(() => {
    resetGlobalRegistry();
    document.body.innerHTML = '';
  });

  it('11: visible: true is unknown', async () => {
    expect(await assertUnmeasured({ visible: true })).toMatchObject({
      passed: false,
      outcome: 'unknown',
      checked: 0,
      passedCount: 0,
      failures: [],
      unknown: [{ field: 'visible', code: 'hit_test_unmeasurable' }],
      elementSnapshot: { visible: false, visibilityReason: 'unmeasured' },
    });
  });

  it('12: visible: false is unknown, not a pass', async () => {
    expect(await assertUnmeasured({ visible: false })).toMatchObject({
      passed: false,
      outcome: 'unknown',
    });
  });

  it('13: the predicates that were measured are still counted', async () => {
    expect(await assertUnmeasured({ visible: false, enabled: true })).toMatchObject({
      passed: false,
      checked: 1,
      passedCount: 1,
      outcome: 'unknown',
    });
  });

  it('a measured failure beside an unknown is a failure', async () => {
    expect(await assertUnmeasured({ visible: true, enabled: false })).toMatchObject({
      passed: false,
      checked: 1,
      passedCount: 0,
      outcome: 'failed',
      unknown: [{ field: 'visible', code: 'hit_test_unmeasurable' }],
    });
  });
});
