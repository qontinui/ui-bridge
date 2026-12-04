/**
 * @vitest-environment jsdom
 */
/**
 * The React error-boundary heuristic finds its `alert` fallback by ARIA's
 * token rule (any case, first recognised token), through the framework-overlay
 * capture's entry points — `getActiveOverlays` and
 * `installFrameworkOverlayCapture`. jsdom matches `[role="alert"]`
 * case-insensitively, so a token list (`x-custom alert`) is what an exact
 * attribute selector misses.
 *
 * Plan: 2026-12-01-ui-bridge-semantic-role-reads-go-through-explicit-aria-role
 * (review round 1).
 */
import { afterEach, describe, expect, it } from 'vitest';
import { getActiveOverlays, installFrameworkOverlayCapture } from './framework-overlays';
import type { AnyCapturedEvent } from '../browser-capture-types';

afterEach(() => {
  document.body.innerHTML = '';
});

/** A fallback large enough for the heuristic (jsdom lays nothing out). */
function mountFallback(role: string): HTMLElement {
  const el = document.createElement('div');
  el.setAttribute('role', role);
  el.textContent = 'Something went wrong while rendering this page.';
  el.getBoundingClientRect = () =>
    ({ x: 0, y: 0, top: 0, left: 0, right: 600, bottom: 400, width: 600, height: 400 }) as DOMRect;
  document.body.appendChild(el);
  return el;
}

describe('framework overlays: the React error-boundary alert is read by the token rule', () => {
  it('reports a role="x-custom alert" fallback as a React error boundary', () => {
    mountFallback('x-custom alert');

    const overlays = getActiveOverlays();
    expect(overlays.map((o) => o.framework)).toEqual(['react-error-boundary']);
    expect(overlays[0].message).toBe('Something went wrong while rendering this page.');

    const events: AnyCapturedEvent[] = [];
    const stop = installFrameworkOverlayCapture((e) => events.push(e));
    stop();
    expect(events).toHaveLength(1);
    expect(JSON.stringify(events)).toContain('Something went wrong');
  });

  it('does not report a fallback whose first recognised token is not alert', () => {
    mountFallback('status alert');
    expect(getActiveOverlays()).toEqual([]);
  });
});
