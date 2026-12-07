/**
 * The primary-click sequence's boundary with the synchronous `sdkDispatch`
 * scope (core/sdk-dispatch.ts), and how it reads `clickCount` and
 * `holdDuration`.
 *
 * Passive capture tells the SDK's events from a human's by that scope, and the
 * scope is a synchronous depth counter: work after an `await` runs outside it.
 * So a held click is two scopes with the hold between them, never one scope
 * held open across an `await`, and the synchronous entry has delivered the
 * whole sequence by the time it returns — a caller that must return `void`
 * (the relay's `clickByText` / `clickBySelector` adapters) is never left with a
 * click still in flight.
 *
 * The callers' own behaviour is proven where they are entered:
 * `action-executor.positioned-click.test.ts` (the executor) and
 * `react/commandHandlers.positioned-click.test.ts` (the relay).
 *
 * Plan 2026-12-06-ui-bridge-positioned-click-never-reaches-a-canvas-handler.
 */

import { describe, it, expect, afterEach, vi } from 'vitest';
import { isSdkDispatching } from '../core/sdk-dispatch';
import {
  MAX_CLICK_COUNT,
  MAX_HOLD_DURATION_MS,
  MOUSE_POINTER_ID,
  perPressHoldMs,
  primaryClick,
  primaryClickSync,
} from './pointer-input';

// jsdom has no `PointerEvent`; without one the module sends MouseEvents and
// there is no `pointerId` to assert on. This polyfill (the one
// `drag-sequence.test.ts` uses) defaults `pointerId` to 0, so an event built
// without the mouse's id fails the assertion below.
if (typeof globalThis.PointerEvent !== 'function') {
  class PointerEventPolyfill extends MouseEvent {
    readonly pointerId: number;
    readonly pointerType: string;
    readonly isPrimary: boolean;
    readonly pressure: number;
    constructor(type: string, init: PointerEventInit = {}) {
      super(type, init);
      this.pressure = init.pressure ?? 0;
      this.pointerId = init.pointerId ?? 0;
      this.pointerType = init.pointerType ?? '';
      this.isPrimary = init.isPrimary ?? false;
    }
  }
  (globalThis as { PointerEvent?: unknown }).PointerEvent = PointerEventPolyfill;
}

const SEQUENCE = ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click', 'dblclick'];

function target(): { el: HTMLButtonElement; seen: Array<[string, boolean]> } {
  const el = document.createElement('button');
  document.body.appendChild(el);
  const seen: Array<[string, boolean]> = [];
  for (const type of SEQUENCE) {
    el.addEventListener(type, () => seen.push([type, isSdkDispatching()]));
  }
  return { el, seen };
}

afterEach(() => {
  vi.useRealTimers();
  document.body.innerHTML = '';
});

describe('pointer-input — the sdkDispatch boundary', () => {
  it('primaryClickSync returns nothing, having delivered the whole sequence inside the scope', () => {
    const { el, seen } = target();

    const returned: unknown = primaryClickSync(el);

    expect(returned).toBeUndefined();
    expect(seen).toEqual([
      ['pointerdown', true],
      ['mousedown', true],
      ['pointerup', true],
      ['mouseup', true],
      ['click', true],
    ]);
    expect(isSdkDispatching()).toBe(false);
  });

  it('a held primaryClick delivers the release only after the hold, with no scope open during it', async () => {
    vi.useFakeTimers();
    const { el, seen } = target();

    const done = primaryClick(el, { holdDuration: 100 });

    expect(seen).toEqual([
      ['pointerdown', true],
      ['mousedown', true],
    ]);
    expect(isSdkDispatching()).toBe(false);

    await vi.advanceTimersByTimeAsync(99);
    expect(seen.map(([type]) => type)).toEqual(['pointerdown', 'mousedown']);
    expect(isSdkDispatching()).toBe(false);

    await vi.advanceTimersByTimeAsync(1);
    await done;
    expect(seen).toEqual([
      ['pointerdown', true],
      ['mousedown', true],
      ['pointerup', true],
      ['mouseup', true],
      ['click', true],
    ]);
    expect(isSdkDispatching()).toBe(false);
  });

  it('a held double click holds each press, and sends the dblclick inside the second release scope', async () => {
    vi.useFakeTimers();
    const { el, seen } = target();

    const done = primaryClick(el, { clickCount: 2, holdDuration: 50 });
    await vi.advanceTimersByTimeAsync(50);
    expect(seen.map(([type]) => type)).toEqual([
      'pointerdown',
      'mousedown',
      'pointerup',
      'mouseup',
      'click',
      'pointerdown',
      'mousedown',
    ]);
    await vi.advanceTimersByTimeAsync(50);
    await done;

    expect(seen.slice(7)).toEqual([
      ['pointerup', true],
      ['mouseup', true],
      ['click', true],
      ['dblclick', true],
    ]);
  });
});

describe('pointer-input — clickCount and holdDuration', () => {
  it('an absent, non-finite or sub-1 clickCount is one click; a fractional one rounds', async () => {
    for (const [clickCount, clicks] of [
      [undefined, 1],
      [Number.NaN, 1],
      [Number.POSITIVE_INFINITY, 1],
      [0, 1],
      [-3, 1],
      [2.4, 2],
    ] as const) {
      const { el, seen } = target();
      await primaryClick(el, { clickCount });
      expect(
        seen.filter(([type]) => type === 'click'),
        String(clickCount)
      ).toHaveLength(clicks);
      el.remove();
    }
  });

  it('a clickCount above the ceiling is held to it', async () => {
    const { el, seen } = target();

    await primaryClick(el, { clickCount: MAX_CLICK_COUNT + 50 });

    expect(seen.filter(([type]) => type === 'click')).toHaveLength(MAX_CLICK_COUNT);
    expect(seen.filter(([type]) => type === 'dblclick')).toHaveLength(1);
  });

  it('a holdDuration that is not a positive finite number holds nothing; a long one is held to the ceiling', async () => {
    vi.useFakeTimers();
    for (const holdDuration of [Number.NaN, Number.POSITIVE_INFINITY, -20, 0]) {
      const { el, seen } = target();
      const done = primaryClick(el, { holdDuration });
      // No time passes: a hold of even 1 ms would leave the release undelivered.
      await vi.advanceTimersByTimeAsync(0);
      expect(
        seen.map(([type]) => type),
        String(holdDuration)
      ).toContain('click');
      await done;
      el.remove();
    }

    const { el, seen } = target();
    const done = primaryClick(el, { holdDuration: MAX_HOLD_DURATION_MS * 10 });
    await vi.advanceTimersByTimeAsync(MAX_HOLD_DURATION_MS - 1);
    expect(seen.map(([type]) => type)).not.toContain('pointerup');
    await vi.advanceTimersByTimeAsync(1);
    await done;
    expect(seen.map(([type]) => type)).toContain('click');
  });

  it('the TOTAL hold of one action is bounded to MAX_HOLD_DURATION_MS, however many clicks', async () => {
    // 10 clicks asking for the full single-press maximum each would hold for
    // 100 s; each press is held to floor(MAX / 10) instead.
    expect(perPressHoldMs(MAX_HOLD_DURATION_MS, MAX_CLICK_COUNT)).toBe(
      Math.floor(MAX_HOLD_DURATION_MS / MAX_CLICK_COUNT)
    );
    expect(perPressHoldMs(MAX_HOLD_DURATION_MS * 10, 3)).toBe(Math.floor(MAX_HOLD_DURATION_MS / 3));
    // Under the bound, the asked-for hold is kept.
    expect(perPressHoldMs(50, 2)).toBe(50);

    vi.useFakeTimers();
    const { el, seen } = target();
    let resolved = false;
    const done = primaryClick(el, {
      clickCount: MAX_CLICK_COUNT,
      holdDuration: MAX_HOLD_DURATION_MS,
    }).then(() => {
      resolved = true;
    });

    await vi.advanceTimersByTimeAsync(MAX_HOLD_DURATION_MS - 1);
    expect(resolved).toBe(false);
    expect(seen.filter(([type]) => type === 'click')).toHaveLength(MAX_CLICK_COUNT - 1);

    await vi.advanceTimersByTimeAsync(1);
    await done;
    expect(resolved).toBe(true);
    expect(seen.filter(([type]) => type === 'click')).toHaveLength(MAX_CLICK_COUNT);
  });

  it("every pointer event of a click sequence carries the mouse's pointer id, 1", async () => {
    const el = document.createElement('button');
    document.body.appendChild(el);
    const pointerIds: number[] = [];
    // Recorded here and asserted after dispatch: an `expect` that threw inside
    // the listener would go to jsdom's error reporting, not fail this test.
    const isPointerEvent: boolean[] = [];
    for (const type of ['pointerdown', 'pointerup']) {
      el.addEventListener(type, (e) => {
        isPointerEvent.push(e instanceof PointerEvent);
        pointerIds.push((e as PointerEvent).pointerId);
      });
    }

    primaryClickSync(el);
    await primaryClick(el, { clickCount: 2 });

    // One click, then two: three presses and three releases.
    expect(isPointerEvent).toEqual(Array(6).fill(true));
    expect(pointerIds).toHaveLength(6);
    expect(pointerIds).toEqual(Array(6).fill(MOUSE_POINTER_ID));
    expect(MOUSE_POINTER_ID).toBe(1);
  });
});
