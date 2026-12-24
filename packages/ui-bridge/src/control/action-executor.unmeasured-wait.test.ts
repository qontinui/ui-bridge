/**
 * `DefaultActionExecutor` waits over an element whose visibility was not
 * measured (plan
 * `2026-12-05-ui-bridge-dom-hit-test-that-sampled-nothing-reads-visible`,
 * Phase 1, D8): a `visible` wait that runs out on it is unmeasurable, not a
 * timeout, and it never meets a wait for hidden.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { UIBridgeRegistry } from '../core/registry';
import type { GeometryReading } from '../core/types';
import { makeSceneHost, reading } from '../core/__fixtures__/geometry-scene';
import { DefaultActionExecutor } from './action-executor';

const HIDDEN = reading({ visible: false, visibilityReason: 'hidden' });

describe('waits on an unmeasured visibility', () => {
  let registry: UIBridgeRegistry;
  let executor: DefaultActionExecutor;

  beforeEach(() => {
    registry = new UIBridgeRegistry();
    executor = new DefaultActionExecutor(registry);
  });

  afterEach(() => {
    vi.useRealTimers();
    document.body.innerHTML = '';
  });

  // Fake timers: on real ones a loaded machine can end the wait before the removal.
  async function unregisterDuring<T>(wait: () => Promise<T>): Promise<T> {
    vi.useFakeTimers();
    setTimeout(() => registry.unregisterElement('ship'), 30);
    const pending = wait();
    await vi.advanceTimersByTimeAsync(300);
    return pending;
  }

  function register(value: GeometryReading | null) {
    registry.registerElement('ship', makeSceneHost(), {
      geometry: () => {
        // As a scene that has not rendered the entity: it then reads `unmeasured`.
        if (value === null) throw new Error('no reading for this entity');
        return value;
      },
      customActions: { click: { id: 'click', handler: () => 'clicked' } },
    });
  }

  const clickWhenVisible = () =>
    executor.executeAction('ship', {
      action: 'click',
      waitOptions: { state: { visible: true }, timeout: 150 },
    });

  it('20: a click that waited for it to be visible answers unmeasurable', async () => {
    register(null);
    const response = await clickWhenVisible();
    expect(response.success).toBe(false);
    expect(response.failureDetails?.errorCode).toBe('UB-OBS-HIT-TEST-UNMEASURABLE');
    expect(response.elementState?.visibilityReason).toBe('unmeasured');
  });

  it('21: over a hidden element the same click times out', async () => {
    register(HIDDEN);
    const response = await clickWhenVisible();
    expect(response.success).toBe(false);
    expect(response.failureDetails?.errorCode).toBe('UB-ACTION-TIMEOUT');
    expect(response.elementState?.visibilityReason).toBe('hidden');
  });

  it('another unmet condition keeps it a timeout', async () => {
    register(null);
    const response = await executor.executeAction('ship', {
      action: 'click',
      waitOptions: { state: { visible: true, enabled: false }, timeout: 150 },
    });
    expect(response.failureDetails?.errorCode).toBe('UB-ACTION-TIMEOUT');
  });

  const waitForHidden = () =>
    executor.waitFor('ship', { visible: false, state: { visible: false }, timeout: 100 });

  it('31: an unmeasured element never meets a wait for hidden', async () => {
    register(null);
    const result = await waitForHidden();
    expect(result.met).toBe(false);
    expect(result.state?.visibilityReason).toBe('unmeasured');
  });

  it('32: a hidden one does', async () => {
    register(HIDDEN);
    expect((await waitForHidden()).met).toBe(true);
  });

  it('an entity unregistered during a wait for hidden meets it', async () => {
    register(null);
    const result = await unregisterDuring(waitForHidden);
    expect(result.met).toBe(true);
  });

  it('a click that waited for an entity unregistered meanwhile times out', async () => {
    register(null);
    const response = await unregisterDuring(clickWhenVisible);
    expect(response.failureDetails?.errorCode).toBe('UB-ACTION-TIMEOUT');
  });

  it('so does one that waited, by default, on a hidden entity', async () => {
    register(HIDDEN);
    const response = await unregisterDuring(() =>
      executor.executeAction('ship', { action: 'click', waitOptions: { timeout: 150 } })
    );
    expect(response.failureDetails?.errorCode).toBe('UB-ACTION-TIMEOUT');
  });
});
