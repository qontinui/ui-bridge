/**
 * The relay's `executeElementAction` honours an element action's `waitOptions`
 * — plan `2026-12-08-the-ui-bridge-relay-drops-the-wait-an-element-action-asks-for`.
 *
 * THE DEFECT: the relay case is a wholly separate DOM implementation that never
 * calls the executor, and `waitOptions` was never wired into it. A disabled or
 * hidden target was refused at once where the HTTP executor would have waited
 * for it, so a caller reaching the SDK through the runner's WebSocket route
 * (which forwards `waitOptions` whole) lost the wait it asked for.
 *
 * The relay now runs the executor's own wait (`control/action-wait.ts`) after
 * the element resolves and before every refusal on its state, and answers the
 * executor's `UB-ACTION-TIMEOUT` failure when it runs out. `visible` is the
 * action gate's question (`isRenderedForAction`), so an off-screen or
 * `opacity: 0` target is acted on at once.
 *
 * Fake time throughout: the wait polls on `setTimeout` and measures itself with
 * `performance.now()`, exactly what is faked (plus `clearTimeout`). jsdom has
 * no layout, so `stubRect` gives each element a size.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { executeCommand, type BridgeAccess } from './commandHandlers';
import {
  getGlobalRegistry,
  resetGlobalRegistry,
  setGlobalRegistry,
  UIBridgeRegistry,
} from '../core/registry';
import { ElementEventLog } from '../debug/element-event-log';
import { getElementState } from '../core/element-state';
import type { CustomAction, GeometryReading } from '../core/types';
import { makeSceneHost, reading } from '../core/__fixtures__/geometry-scene';
import { track } from '../core/__tests__/tracked-run';
import { MAX_ACTION_WAIT_TIMEOUT_MS } from '../control/action-wait';
import { buildActionFailureDetails } from '../diagnostics';

const emptyBridge: BridgeAccess = {
  elements: [],
  getElement: () => undefined,
  components: [],
  workflows: [],
};

type ActionResult = {
  success?: boolean;
  error?: string;
  result?: unknown;
  waitDurationMs?: number;
  failureDetails?: {
    errorCode?: string;
    waitCondition?: string;
    waitTimedOutAfterMs?: number;
    timeoutMs?: number;
  };
};

/**
 * Run one relay element action. `skipSettle`: the relay's pre-read DOM settle
 * runs on the page's idle detector, outside the faked clock, and is not what
 * these tests measure.
 */
function relay(id: string, request: Record<string, unknown>): Promise<ActionResult> {
  return executeCommand(
    'executeElementAction',
    { id, request, skipSettle: true },
    emptyBridge
  ) as Promise<ActionResult>;
}

/** jsdom computes no layout: give `el` a box so its state reads as laid out. */
function stubRect(el: HTMLElement, rect: { x: number; y: number; width: number; height: number }) {
  el.getBoundingClientRect = () => new DOMRect(rect.x, rect.y, rect.width, rect.height);
}

describe('relay executeElementAction — waitOptions', () => {
  let container: HTMLDivElement;

  beforeEach(() => {
    resetGlobalRegistry();
    container = document.createElement('div');
    document.body.appendChild(container);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
  });

  afterEach(() => {
    vi.useRealTimers();
    container.remove();
    resetGlobalRegistry();
  });

  /** A registered, laid-out button and the clicks it received. */
  function button(id: string): { el: HTMLButtonElement; clicks: () => number } {
    const el = document.createElement('button');
    el.textContent = id;
    container.appendChild(el);
    stubRect(el, { x: 50, y: 50, width: 120, height: 32 });
    getGlobalRegistry().registerElement(id, el, { type: 'button', label: id });
    let clicks = 0;
    el.addEventListener('click', () => clicks++);
    return { el, clicks: () => clicks };
  }

  it('waits for a disabled element to enable before clicking', async () => {
    const { el, clicks } = button('save');
    el.disabled = true;
    setTimeout(() => {
      el.disabled = false;
    }, 100);

    const run = track(
      relay('save', { action: 'click', waitOptions: { enabled: true, timeout: 1000 } })
    );
    // Still waiting while the button is disabled: not refused at once.
    await vi.advanceTimersByTimeAsync(99);
    expect(run.state, run.why).toBe('pending');
    expect(clicks()).toBe(0);

    await vi.advanceTimersByTimeAsync(1);
    expect(run.state, run.why).toBe('fulfilled');
    const result = await run.result;
    expect(result.error, `unexpected error: ${result.error}`).toBeUndefined();
    expect(result.success).toBe(true);
    expect(result.waitDurationMs).toBe(100);
    expect(clicks()).toBe(1);
  });

  it('follows an element that remounts during the wait and clicks the new node', async () => {
    const before = button('save');
    before.el.disabled = true;
    const run = track(relay('save', { action: 'click', waitOptions: { timeout: 1000 } }));
    before.el.remove();
    getGlobalRegistry().unregisterElement('save');
    await vi.advanceTimersByTimeAsync(150);
    expect(run.state, run.why).toBe('pending');
    const after = button('save');
    await vi.advanceTimersByTimeAsync(50);
    expect(run.state, run.why).toBe('fulfilled');
    const result = await run.result;
    expect(result.error, `unexpected error: ${result.error}`).toBeUndefined();
    expect(result.success).toBe(true);
    expect(result.waitDurationMs).toBe(200);
    expect(after.clicks()).toBe(1);
    expect(before.clicks()).toBe(0);
  });

  it('runs the handler of the registration that remounted, not the unmounted one', async () => {
    const picked: string[] = [];
    const mount = (name: string, disabled: boolean) => {
      const el = document.createElement('button');
      el.disabled = disabled;
      container.appendChild(el);
      stubRect(el, { x: 50, y: 50, width: 120, height: 32 });
      const pick: CustomAction = { id: 'pick', label: 'Pick', handler: () => picked.push(name) };
      getGlobalRegistry().registerElement('row', el, { type: 'button', customActions: { pick } });
      return el;
    };
    const before = mount('old', true);
    const run = track(relay('row', { action: 'pick', waitOptions: { timeout: 1000 } }));
    before.remove();
    getGlobalRegistry().unregisterElement('row');
    mount('new', false);
    await vi.advanceTimersByTimeAsync(100);
    expect(run.state, run.why).toBe('fulfilled');
    const result = await run.result;
    expect(result.error, `unexpected error: ${result.error}`).toBeUndefined();
    expect(picked).toEqual(['new']);
  });

  it('times out on an element that unmounts during the wait and never comes back', async () => {
    const { el, clicks } = button('save');
    el.disabled = true;
    const run = track(relay('save', { action: 'click', waitOptions: { timeout: 300 } }));
    el.remove();
    getGlobalRegistry().unregisterElement('save');
    await vi.advanceTimersByTimeAsync(300);
    expect(run.state, run.why).toBe('fulfilled');
    const result = await run.result;
    expect(result.failureDetails?.errorCode).toBe('UB-ACTION-TIMEOUT');
    expect(result.error).toContain('left the page');
    expect(clicks()).toBe(0);
  });

  it('keeps to its DOM node when a geometry entity takes the id over', async () => {
    const before = button('entity');
    before.el.disabled = true;
    const canvas = document.createElement('canvas');
    container.appendChild(canvas);
    stubRect(canvas, { x: 0, y: 0, width: 400, height: 300 });
    let canvasClicks = 0;
    canvas.addEventListener('click', () => canvasClicks++);
    const run = track(relay('entity', { action: 'click', waitOptions: { timeout: 1000 } }));
    getGlobalRegistry().unregisterElement('entity');
    getGlobalRegistry().registerElement('entity', canvas, {
      geometry: () => ({ rect: new DOMRect(0, 0, 10, 10), inViewport: true, visible: true }),
    });
    await vi.advanceTimersByTimeAsync(100);
    expect(run.state, run.why).toBe('pending');
    before.el.disabled = false;
    await vi.advanceTimersByTimeAsync(100);
    expect(run.state, run.why).toBe('fulfilled');
    expect((await run.result).success).toBe(true);
    expect(before.clicks()).toBe(1);
    expect(canvasClicks).toBe(0);
  });

  it('fails with UB-ACTION-TIMEOUT naming `enabled` when the wait runs out, and does not click', async () => {
    const { el, clicks } = button('save');
    el.disabled = true;
    setTimeout(() => {
      el.disabled = false;
    }, 100);

    const run = track(
      relay('save', { action: 'click', waitOptions: { enabled: true, timeout: 50 } })
    );
    await vi.advanceTimersByTimeAsync(49);
    expect(run.state, run.why).toBe('pending');
    // The poll sleep stops at the 50 ms deadline; the poll there is the last.
    await vi.advanceTimersByTimeAsync(1);
    expect(run.state, run.why).toBe('fulfilled');
    const result = await run.result;

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/Timeout waiting for conditions after 50ms/);
    expect(result.failureDetails?.errorCode).toBe('UB-ACTION-TIMEOUT');
    // The condition the wait ran: the defaulted `visible`, then `enabled`.
    expect(result.failureDetails?.waitCondition).toBe('visible, enabled');
    expect(result.failureDetails?.timeoutMs).toBe(50);
    expect(result.waitDurationMs).toBe(50);
    await vi.advanceTimersByTimeAsync(1000);
    expect(clicks()).toBe(0);
  });

  it('waits for a hidden element to show before clicking', async () => {
    const { el, clicks } = button('reveal');
    el.style.display = 'none';
    setTimeout(() => {
      el.style.display = '';
    }, 100);

    const run = track(
      relay('reveal', { action: 'click', waitOptions: { visible: true, timeout: 1000 } })
    );
    await vi.advanceTimersByTimeAsync(99);
    expect(run.state, run.why).toBe('pending');
    expect(clicks()).toBe(0);

    await vi.advanceTimersByTimeAsync(1);
    expect(run.state, run.why).toBe('fulfilled');
    const result = await run.result;
    expect(result.error, `unexpected error: ${result.error}`).toBeUndefined();
    expect(result.success).toBe(true);
    expect(clicks()).toBe(1);
  });

  it('without waitOptions, still refuses a disabled element at once', async () => {
    const { el, clicks } = button('save');
    el.disabled = true;

    const run = track(relay('save', { action: 'click' }));
    await vi.advanceTimersByTimeAsync(0);
    expect(run.state, run.why).toBe('fulfilled');
    const result = await run.result;
    expect(result.success).toBe(false);
    expect(result.failureDetails?.errorCode).toBe('ELEMENT_NOT_ENABLED');
    expect(clicks()).toBe(0);
  });

  it('acts at once on waitOptions: null, exactly as with no waitOptions', async () => {
    // The runner's control route sends `"waitOptions": null` for every action
    // without a wait.
    const { el, clicks } = button('null-wait');
    el.disabled = true;

    const run = track(relay('null-wait', { action: 'click', waitOptions: null }));
    await vi.advanceTimersByTimeAsync(0);
    expect(run.state, run.why).toBe('fulfilled');
    const withNull = await run.result;
    const without = await relay('null-wait', { action: 'click' });
    expect(withNull.success).toBe(false);
    expect(withNull.failureDetails?.errorCode).toBe(without.failureDetails?.errorCode);
    expect(withNull.error).toBe(without.error);
    expect(withNull.waitDurationMs).toBe(without.waitDurationMs);
    expect(clicks()).toBe(0);
  });

  it('without waitOptions, refuses a click on an unmounted registration as stale', async () => {
    const { el, clicks } = button('gone-now');
    el.remove();

    const result = (await relay('gone-now', { action: 'click' })) as ActionResult & {
      failureDetails?: {
        staleReason?: string;
        suggestedActions?: Array<{ suggestion: string; retryable?: boolean }>;
        retryRecommended?: boolean;
      };
    };
    expect(result.success).toBe(false);
    expect(result.failureDetails?.errorCode).toBe('UB-STALE-ELEMENT');
    expect(result.failureDetails?.staleReason).toBe('unmounted');
    // The executor's advice for the same failure: re-find it, and retry.
    const executorDetails = buildActionFailureDetails('UB-STALE-ELEMENT', '', {
      elementId: 'gone-now',
      staleReason: 'unmounted',
    });
    expect(result.failureDetails?.suggestedActions).toEqual(executorDetails.suggestedActions);
    expect(result.failureDetails?.suggestedActions?.[0]).toMatchObject({
      suggestion: "Re-find 'gone-now'",
      retryable: true,
    });
    expect(result.failureDetails?.retryRecommended).toBe(executorDetails.retryRecommended);
    expect(clicks()).toBe(0);
  });

  it('carries the snapshot freshness it checked on an unmounted refusal, as the executor does', async () => {
    const { el } = button('gone-fresh');
    el.remove();

    const result = (await relay('gone-fresh', {
      action: 'click',
      fromSnapshotId: 'snap-never-taken',
    })) as ActionResult & { snapshotFreshness?: { verdict?: string } };
    expect(result.failureDetails?.errorCode).toBe('UB-STALE-ELEMENT');
    expect(result.snapshotFreshness).toBeDefined();
    expect(result.snapshotFreshness?.verdict).not.toBe('superseded');
  });

  it(`caps waitOptions.timeout at ${MAX_ACTION_WAIT_TIMEOUT_MS} ms: past it is refused, at it is accepted`, async () => {
    const { clicks } = button('capped');

    const refused = await relay('capped', {
      action: 'click',
      waitOptions: { timeout: MAX_ACTION_WAIT_TIMEOUT_MS + 1 },
    });
    expect(refused.success).toBe(false);
    expect(refused.failureDetails?.errorCode).toBe('INVALID_REQUEST');
    expect(refused.error).toBe('waitOptions.timeout must be at most 29000 ms');
    expect(clicks()).toBe(0);

    const run = track(
      relay('capped', { action: 'click', waitOptions: { timeout: MAX_ACTION_WAIT_TIMEOUT_MS } })
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(run.state, run.why).toBe('fulfilled');
    const accepted = await run.result;
    expect(accepted.success, accepted.error).toBe(true);
    expect(clicks()).toBe(1);
  });

  it('acts at once on an unhover of a hidden element under a wait: its gate refuses nothing', async () => {
    const { el } = button('hidden-unhover');
    el.style.display = 'none';

    const run = track(
      relay('hidden-unhover', {
        action: 'unhover',
        waitOptions: { visible: true, enabled: true, timeout: 1000 },
      })
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(run.state, run.why).toBe('fulfilled');
    const result = await run.result;
    expect(result.success, result.error).toBe(true);
    expect(result.waitDurationMs).toBe(0);
  });

  it('never runs a custom unhover whose node leaves the page during the wait', async () => {
    const { el } = button('leaving');
    const handler = vi.fn();
    getGlobalRegistry().registerElement('leaving', el, {
      type: 'button',
      customActions: { unhover: { id: 'unhover', label: 'Unhover', handler } },
    });

    const run = track(
      relay('leaving', {
        action: 'unhover',
        waitOptions: { state: { textContent: 'gone' }, timeout: 1000 },
      })
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(run.state, run.why).toBe('pending');
    // The awaited text arrives only once the node has left the page.
    el.remove();
    el.textContent = 'gone';
    await vi.advanceTimersByTimeAsync(1000);
    expect(run.state, run.why).toBe('fulfilled');
    const result = await run.result;
    expect(result.failureDetails?.errorCode).toBe('UB-ACTION-TIMEOUT');
    expect(handler).not.toHaveBeenCalled();
  });

  it('types at once into an aria-disabled field under the default wait: the type gate refuses native disabled only', async () => {
    const input = document.createElement('input');
    input.setAttribute('aria-disabled', 'true');
    container.appendChild(input);
    stubRect(input, { x: 50, y: 50, width: 120, height: 32 });
    getGlobalRegistry().registerElement('aria-field', input, { type: 'input', label: 'field' });

    const run = track(
      relay('aria-field', { action: 'type', text: 'hi', waitOptions: { timeout: 1000 } })
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(run.state, run.why).toBe('fulfilled');
    const result = await run.result;
    expect(result.success, result.error).toBe(true);
    expect(result.waitDurationMs).toBe(0);
    expect(input.value).toBe('hi');
  });

  it('records a wait that runs out as action:failed in the element history', async () => {
    setGlobalRegistry(
      new UIBridgeRegistry({ elementEventLog: new ElementEventLog({ defaultLogLevel: 'info' }) })
    );
    const { el } = button('history');
    el.disabled = true;

    const run = track(
      relay('history', { action: 'click', waitOptions: { enabled: true, timeout: 100 } })
    );
    await vi.advanceTimersByTimeAsync(100);
    expect(run.state, run.why).toBe('fulfilled');
    expect((await run.result).failureDetails?.errorCode).toBe('UB-ACTION-TIMEOUT');
    const events = getGlobalRegistry()
      .getElementHistory('history')
      .map((entry) => entry.eventType)
      .filter((type) => type.startsWith('action:'));
    expect(events).toEqual(['action:started', 'action:failed']);
  });

  it('waits on a hidden-reading geometry entity by its pointer reader, not its reading', async () => {
    const host = makeSceneHost(container);
    let answersPoint = false;
    const hostClicks: Array<{ x: number; y: number }> = [];
    host.addEventListener('click', (e) => hostClicks.push({ x: e.clientX, y: e.clientY }));
    getGlobalRegistry().registerElement('plot-ptr', host, {
      // The reading says hidden; the click arm asks the reader, never the reading.
      geometry: () => reading({ visible: false, visibilityReason: 'hidden' }),
      pointerTarget: () =>
        answersPoint
          ? { ok: true, x: 10, y: 10 }
          : { ok: false, code: 'entity_occluded', message: 'covered' },
    });
    setTimeout(() => {
      answersPoint = true;
    }, 100);

    const run = track(
      relay('plot-ptr', { action: 'click', waitOptions: { visible: true, timeout: 1000 } })
    );
    await vi.advanceTimersByTimeAsync(99);
    expect(run.state, run.why).toBe('pending');
    expect(hostClicks).toEqual([]);

    await vi.advanceTimersByTimeAsync(1);
    expect(run.state, run.why).toBe('fulfilled');
    const result = await run.result;
    expect(result.success, result.error).toBe(true);
    expect(result.waitDurationMs).toBe(100);
    expect(hostClicks).toHaveLength(1);
  });

  it('names the defaulted `enabled` when a state-only wait times out on it', async () => {
    const { el, clicks } = button('save');
    el.disabled = true;

    const run = track(
      relay('save', {
        action: 'click',
        waitOptions: { state: { focused: false }, timeout: 100 },
      })
    );
    await vi.advanceTimersByTimeAsync(100);
    expect(run.state, run.why).toBe('fulfilled');
    const result = await run.result;
    expect(result.failureDetails?.errorCode).toBe('UB-ACTION-TIMEOUT');
    expect(result.failureDetails?.waitCondition).toBe('visible, enabled, focused=false');
    expect(clicks()).toBe(0);
  });

  it('waits on an aria-disabled element under the default conditions, then clicks once it enables', async () => {
    const { el, clicks } = button('aria');
    el.setAttribute('aria-disabled', 'true');
    setTimeout(() => el.removeAttribute('aria-disabled'), 100);

    const run = track(relay('aria', { action: 'click', waitOptions: { timeout: 1000 } }));
    await vi.advanceTimersByTimeAsync(99);
    expect(run.state, run.why).toBe('pending');
    expect(clicks()).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(run.state, run.why).toBe('fulfilled');
    const result = await run.result;
    expect(result.success, result.error).toBe(true);
    expect(clicks()).toBe(1);
  });

  it('with waitOptions, refuses a registered element whose node unmounted at once, as stale', async () => {
    const { el, clicks } = button('gone');
    el.remove();

    const run = track(
      relay('gone', { action: 'click', waitOptions: { visible: true, timeout: 1000 } })
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(run.state, run.why).toBe('fulfilled');
    const result = (await run.result) as ActionResult & {
      failureDetails?: { staleReason?: string };
    };
    expect(result.success).toBe(false);
    expect(result.failureDetails?.errorCode).toBe('UB-STALE-ELEMENT');
    expect(result.failureDetails?.staleReason).toBe('unmounted');
    expect(result.waitDurationMs).toBeUndefined();
    expect(clicks()).toBe(0);
  });

  it('with waitOptions, still refuses an id that resolves to nothing at once', async () => {
    const run = track(
      relay('never-registered', { action: 'click', waitOptions: { enabled: true, timeout: 1000 } })
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(run.state, run.why).toBe('fulfilled');
    const result = await run.result;
    expect(result.success).toBe(false);
    expect(result.failureDetails?.errorCode).toBe('ELEMENT_NOT_FOUND');
  });

  it.each([
    [
      'an off-screen element',
      (el: HTMLElement) => stubRect(el, { x: 50, y: 5000, width: 120, height: 32 }),
    ],
    ['an opacity: 0 element', (el: HTMLElement) => (el.style.opacity = '0')],
  ])('acts at once on %s waited on with {visible: true}', async (_name, make) => {
    const { el, clicks } = button('target');
    make(el);
    // The strict verdict reads it not visible: a wait on that reading would
    // run to its timeout. The action gate accepts it, and so does the wait.
    expect(getElementState(el).visible).toBe(false);

    const run = track(
      relay('target', { action: 'click', waitOptions: { visible: true, timeout: 1000 } })
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(run.state, run.why).toBe('fulfilled');
    const result = await run.result;
    expect(result.error, `unexpected error: ${result.error}`).toBeUndefined();
    expect(result.success).toBe(true);
    expect(result.waitDurationMs).toBe(0);
    expect(clicks()).toBe(1);
  });

  it('fails with UB-ACTION-TIMEOUT naming `visible` when a hidden element never shows, and does not click', async () => {
    const { el, clicks } = button('never');
    el.style.display = 'none';

    const run = track(
      relay('never', { action: 'click', waitOptions: { visible: true, timeout: 300 } })
    );
    await vi.advanceTimersByTimeAsync(299);
    expect(run.state, run.why).toBe('pending');
    await vi.advanceTimersByTimeAsync(1);
    expect(run.state, run.why).toBe('fulfilled');
    const result = await run.result;

    expect(result.success).toBe(false);
    expect(result.failureDetails?.errorCode).toBe('UB-ACTION-TIMEOUT');
    expect(result.failureDetails?.waitCondition).toBe('visible, enabled');
    expect(result.waitDurationMs).toBe(300);
    expect(clicks()).toBe(0);
  });

  it('waits while an overlay covers the element and clicks once it goes', async () => {
    const { el, clicks } = button('covered');
    const overlay = document.createElement('div');
    container.appendChild(overlay);
    // jsdom has no hit-testing: the overlay answers every point while it is
    // in the document, so the canonical reader reads the button occluded.
    const realElementFromPoint = document.elementFromPoint;
    document.elementFromPoint = (() =>
      overlay.isConnected ? overlay : el) as typeof document.elementFromPoint;
    try {
      setTimeout(() => overlay.remove(), 100);

      const run = track(
        relay('covered', { action: 'click', waitOptions: { visible: true, timeout: 1000 } })
      );
      await vi.advanceTimersByTimeAsync(99);
      expect(run.state, run.why).toBe('pending');
      expect(clicks()).toBe(0);

      await vi.advanceTimersByTimeAsync(1);
      expect(run.state, run.why).toBe('fulfilled');
      const result = await run.result;
      expect(result.error, `unexpected error: ${result.error}`).toBeUndefined();
      expect(result.success).toBe(true);
      expect(result.waitDurationMs).toBe(100);
      expect(clicks()).toBe(1);
    } finally {
      document.elementFromPoint = realElementFromPoint;
    }
  });

  it('waits for a not-rendered geometry element to render before acting on it', async () => {
    const host = makeSceneHost(container);
    let current: GeometryReading = reading({ visible: false, visibilityReason: 'hidden' });
    const calls: unknown[] = [];
    const select: CustomAction = {
      id: 'select',
      handler: (params?: unknown) => {
        calls.push(params);
        return { picked: 'plot-1' };
      },
    };
    getGlobalRegistry().registerElement('plot-1', host, {
      geometry: () => current,
      customActions: { select },
    });
    setTimeout(() => {
      current = reading();
    }, 100);

    const run = track(
      relay('plot-1', { action: 'select', waitOptions: { visible: true, timeout: 1000 } })
    );
    await vi.advanceTimersByTimeAsync(99);
    expect(run.state, run.why).toBe('pending');
    expect(calls).toEqual([]);

    await vi.advanceTimersByTimeAsync(1);
    expect(run.state, run.why).toBe('fulfilled');
    const result = await run.result;
    expect(result.error, `unexpected error: ${result.error}`).toBeUndefined();
    expect(result.success).toBe(true);
    expect(result.result).toEqual({ picked: 'plot-1' });
    expect(calls).toHaveLength(1);
  });

  it.each([
    ['a string', 'soon', 'waitOptions must be an object'],
    [
      'a non-finite timeout',
      { enabled: true, timeout: Number.POSITIVE_INFINITY },
      'waitOptions.timeout must be a finite number',
    ],
  ])(
    'refuses a malformed waitOptions (%s) as INVALID_REQUEST',
    async (_name, waitOptions, message) => {
      const { clicks } = button('save');

      const run = track(relay('save', { action: 'click', waitOptions }));
      await vi.advanceTimersByTimeAsync(0);
      expect(run.state, run.why).toBe('fulfilled');
      const result = await run.result;
      expect(result.success).toBe(false);
      expect(result.failureDetails?.errorCode).toBe('INVALID_REQUEST');
      expect(result.error).toBe(message);
      expect(clicks()).toBe(0);
    }
  );
});

describe('relay executeElementAction — waitOptions on a page sentinel', () => {
  const nativeScrollBy = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollBy');

  afterEach(() => {
    vi.restoreAllMocks();
    resetGlobalRegistry();
    // The scrollBy stand-in below defines an own `scrollTop` on whichever
    // element it scrolled; drop it so later tests read the prototype's.
    for (const el of [document.documentElement, document.body]) {
      delete (el as Partial<HTMLElement>).scrollTop;
    }
    if (nativeScrollBy) Object.defineProperty(HTMLElement.prototype, 'scrollBy', nativeScrollBy);
    else delete (HTMLElement.prototype as Partial<HTMLElement>).scrollBy;
  });

  it('scrolls the page at once: a sentinel has no element state to wait on', async () => {
    // jsdom has no layout: an overflowing body, and a scrollBy that moves it,
    // since a scroll that moves nothing is reported as NO_SCROLL_EFFECT.
    vi.spyOn(document.body, 'scrollHeight', 'get').mockReturnValue(5000);
    vi.spyOn(document.body, 'clientHeight', 'get').mockReturnValue(800);
    if (!nativeScrollBy) {
      HTMLElement.prototype.scrollBy = function () {} as HTMLElement['scrollBy'];
    }
    const scroll = vi.spyOn(HTMLElement.prototype, 'scrollBy').mockImplementation(function (
      this: HTMLElement,
      o?: ScrollToOptions | number
    ) {
      const top = typeof o === 'object' ? (o.top ?? 0) : 0;
      Object.defineProperty(this, 'scrollTop', { configurable: true, value: this.scrollTop + top });
    } as HTMLElement['scrollBy']);

    // A wait on `<html>` being focused could only run to its timeout, so a
    // success here means no wait ran.
    const result = await relay('document', {
      action: 'scroll',
      params: { direction: 'down' },
      waitOptions: { state: { focused: true }, timeout: 1000 },
    });

    expect(result.success, String(result.error)).toBe(true);
    expect(result.waitDurationMs).toBeUndefined();
    expect(scroll).toHaveBeenCalled();
  });
});

describe('relay controlBatch — action step waits', () => {
  afterEach(() => {
    resetGlobalRegistry();
    document.body.innerHTML = '';
  });

  it(`refuses a relayed batch whose waits total more than one relayed command's ${MAX_ACTION_WAIT_TIMEOUT_MS} ms`, async () => {
    const el = document.createElement('button');
    document.body.appendChild(el);
    stubRect(el, { x: 50, y: 50, width: 120, height: 32 });
    getGlobalRegistry().registerElement('batched', el, { type: 'button', label: 'batched' });
    let clicks = 0;
    el.addEventListener('click', () => clicks++);
    const waitingClick = {
      type: 'action',
      id: 'batched',
      request: { action: 'click', waitOptions: { timeout: 20_000 } },
    };

    const response = (await executeCommand(
      'controlBatch',
      { actions: [waitingClick, waitingClick] },
      emptyBridge
    )) as { success: boolean; code?: string; error?: string; results: unknown[] };

    expect(response.success).toBe(false);
    expect(response.code).toBe('UB-VALIDATION-ERROR');
    expect(response.error).toContain(
      `total 40000 ms, more than the ${MAX_ACTION_WAIT_TIMEOUT_MS} ms one batch may wait`
    );
    expect(response.results).toEqual([]);
    expect(clicks).toBe(0);
  });

  it('answers a 50000 ms action wait with the per-step cap error, not the batch budget refusal', async () => {
    const el = document.createElement('button');
    document.body.appendChild(el);
    stubRect(el, { x: 50, y: 50, width: 120, height: 32 });
    getGlobalRegistry().registerElement('batched', el, { type: 'button', label: 'batched' });
    let clicks = 0;
    el.addEventListener('click', () => clicks++);

    const response = (await executeCommand(
      'controlBatch',
      {
        actions: [
          {
            type: 'action',
            id: 'batched',
            request: { action: 'click', waitOptions: { timeout: 50_000 } },
          },
        ],
      },
      emptyBridge
    )) as {
      success: boolean;
      error?: string;
      results: Array<{ success: boolean; result?: ActionResult; error?: string }>;
    };

    expect(response.success).toBe(false);
    expect(response.error ?? '').not.toContain('one batch may wait');
    expect(response.results).toHaveLength(1);
    expect(JSON.stringify(response.results[0])).toContain(
      'waitOptions.timeout must be at most 29000 ms'
    );
    expect(clicks).toBe(0);
  });
});
