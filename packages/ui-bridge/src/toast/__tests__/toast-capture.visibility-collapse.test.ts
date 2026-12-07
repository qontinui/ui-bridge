/**
 * Toast capture refuses `visibility: collapse` as it refuses `hidden` (plan
 * `2026-12-07-ui-bridge-discovery-gates-refuse-visibility-collapse-and-toast-capture-honours-the-top-layer`,
 * Phase 1): both arms of its `isElementVisible` read `isHiddenVisibility`.
 *
 * The inline arm decides on the element's own `style` attribute alone, so it
 * is told apart from the computed arm by stubbing the COMPUTED value visible.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { ToastCapture } from '../toast-capture';

async function flushAndScan(): Promise<void> {
  await vi.advanceTimersByTimeAsync(0);
  await vi.advanceTimersByTimeAsync(50);
}

describe('ToastCapture: visibility: collapse hides a toast as hidden does', () => {
  let capture: ToastCapture;

  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    capture?.uninstall();
    document.body.innerHTML = '';
    document.head.innerHTML = '';
    vi.useRealTimers();
  });

  const toast = (text: string): HTMLElement => {
    const el = document.createElement('div');
    el.setAttribute('role', 'alert');
    el.textContent = text;
    document.body.appendChild(el);
    return el;
  };

  it('does not capture a toast whose computed visibility is collapse (computed arm)', async () => {
    const style = document.createElement('style');
    style.textContent = '.collapsed { visibility: collapse; }';
    document.head.appendChild(style);
    capture = new ToastCapture();
    capture.install();

    toast('Shown');
    const collapsed = toast('Collapsed');
    collapsed.className = 'collapsed';
    expect(getComputedStyle(collapsed).visibility).toBe('collapse');
    await flushAndScan();

    expect(capture.getSnapshot().active.map((t) => t.message)).toEqual(['Shown']);
  });

  it('does not capture a toast whose inline visibility is collapse (inline arm)', async () => {
    capture = new ToastCapture();
    capture.install();

    toast('Shown');
    const collapsed = toast('Collapsed');
    collapsed.style.visibility = 'collapse';
    // The premise: the computed value alone would admit it (as a stylesheet
    // `!important` overriding the inline value would), so only the inline arm
    // refuses. jsdom lets the inline value win, so the read is stubbed.
    const real = window.getComputedStyle.bind(window);
    vi.spyOn(window, 'getComputedStyle').mockImplementation((el, pseudo) => {
      const style = real(el, pseudo);
      if (el !== collapsed) return style;
      return new Proxy(style, {
        get: (target, prop) =>
          prop === 'visibility' ? 'visible' : Reflect.get(target, prop, target),
      });
    });
    expect(getComputedStyle(collapsed).visibility).toBe('visible');
    await flushAndScan();

    expect(capture.getSnapshot().active.map((t) => t.message)).toEqual(['Shown']);
  });
});
