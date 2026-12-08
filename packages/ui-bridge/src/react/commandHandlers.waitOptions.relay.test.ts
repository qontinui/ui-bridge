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
import { getGlobalRegistry, resetGlobalRegistry } from '../core/registry';
import { getElementState } from '../core/element-state';
import type { CustomAction, GeometryReading } from '../core/types';
import { makeSceneHost, reading } from '../core/__fixtures__/geometry-scene';
import { track } from '../core/__tests__/tracked-run';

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
  el.getBoundingClientRect = () =>
    ({
      ...rect,
      top: rect.y,
      left: rect.x,
      right: rect.x + rect.width,
      bottom: rect.y + rect.height,
      toJSON() {
        return this;
      },
    }) as DOMRect;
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
