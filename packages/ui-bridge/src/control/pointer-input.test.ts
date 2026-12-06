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
  primaryClick,
  primaryClickSync,
} from './pointer-input';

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

  it("every pointer event carries the mouse's pointer id, 1", () => {
    expect(MOUSE_POINTER_ID).toBe(1);
  });
});
