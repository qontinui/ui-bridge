/**
 * `computeVisibilityVerdict` (through `getElementState`) and `UIQuery.visible()`
 * agree with `isRenderedForAction` on `visibility: collapse` (plan
 * `2026-12-07-ui-bridge-discovery-gates-refuse-visibility-collapse-and-toast-capture-honours-the-top-layer`,
 * Phase 1): all three refuse it, as they refuse `hidden`.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { UIBridgeRegistry } from '../registry';
import { UIQuery } from '../query-builder';
import { getElementState, isRenderedForAction } from '../element-state';

describe('visibility: collapse is refused as hidden is', () => {
  let registry: UIBridgeRegistry;

  beforeEach(() => {
    registry = new UIBridgeRegistry();
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(0, 0, 100, 20)
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
    document.body.innerHTML = '';
  });

  const make = (visibility: string): HTMLButtonElement => {
    const b = document.createElement('button');
    b.textContent = visibility;
    b.style.visibility = visibility;
    b.style.opacity = '1'; // jsdom computes '' (NaN) otherwise, which UIQuery.visible() refuses
    document.body.appendChild(b);
    registry.registerElement(`b-${visibility}`, b, { type: 'button' });
    return b;
  };

  it('computeVisibilityVerdict refuses a collapsed element, as isRenderedForAction does', () => {
    const collapsed = make('collapse');
    const shown = make('visible');
    expect(isRenderedForAction(collapsed)).toBe(false);
    expect(getElementState(collapsed).visible).toBe(false);
    expect(getElementState(collapsed).visibilityReason).toBe('hidden');
    expect(isRenderedForAction(shown)).toBe(true);
    expect(getElementState(shown).visible).toBe(true);
  });

  it('UIQuery.visible() refuses a collapsed element, as isRenderedForAction does', () => {
    const collapsed = make('collapse');
    const shown = make('visible');
    expect(isRenderedForAction(collapsed)).toBe(false);
    expect(UIQuery.from(registry).visible().allDom()).toEqual([shown]);
  });
});
