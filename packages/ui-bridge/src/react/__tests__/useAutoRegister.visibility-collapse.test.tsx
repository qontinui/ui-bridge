/**
 * The discovery gates refuse `visibility: collapse` as they refuse `hidden`
 * (plan `2026-12-07-ui-bridge-discovery-gates-refuse-visibility-collapse-and-toast-capture-honours-the-top-layer`,
 * Phase 1).
 *
 * `isRenderedForAction` refuses `collapse` (outside a table it behaves as
 * `hidden`), while the three gates read `visibility === 'hidden'` alone, so a
 * collapsed control was registered and then failed its own readiness check.
 * Every gate now asks `isHiddenVisibility`. jsdom lays out nothing, so each
 * element gets a box from a stubbed `getBoundingClientRect`: the `collapse`
 * is then the ONLY reason a refused element is refused (a real table row
 * would already have a zero box).
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, cleanup } from '@testing-library/react';
import { UIBridgeRegistry } from '../../core/registry';
import { useAutoRegister } from '../useAutoRegister';
import { findBackgroundImageElements } from '../media-discovery';
import type { UIBridgeContextValue } from '../UIBridgeProvider';
import { makeUIBridgeContextValue } from '../__fixtures__/bridge-context';
import { makeImage } from './media-fixture';
import { waitForScan } from './scan-wait';

let mockBridge: UIBridgeContextValue | null = null;
vi.mock('../UIBridgeProvider', () => ({
  useUIBridgeOptional: () => mockBridge,
}));

function Harness() {
  useAutoRegister({
    enabled: true,
    debounceMs: 0,
    contentDiscovery: { enabled: true, contentDebounceMs: 0 },
    mediaDiscovery: { enabled: true, mediaDebounceMs: 0, includeBackgroundImages: true },
  });
  return null;
}

const collapse = <T extends HTMLElement>(el: T): T => {
  el.style.visibility = 'collapse';
  return el;
};

describe('discovery gates: an element whose own computed visibility is collapse is refused', () => {
  let registry: UIBridgeRegistry;

  const rowOf = (el: HTMLElement) =>
    registry.getAllInteractiveElements().find((e) => e.element === el);
  const contentRowOf = (el: HTMLElement) =>
    registry.getAllContentElements().find((e) => e.element === el);
  const mediaRowOf = (el: HTMLElement) =>
    registry.getAllMediaElements().find((e) => e.element === el);

  /** The premise: computed visibility is collapse, and the element has a box. */
  const expectCollapsedWithBox = (el: HTMLElement) => {
    expect(getComputedStyle(el).visibility).toBe('collapse');
    const rect = el.getBoundingClientRect();
    expect(rect.width).toBeGreaterThan(0);
    expect(rect.height).toBeGreaterThan(0);
  };

  beforeEach(() => {
    registry = new UIBridgeRegistry();
    mockBridge = makeUIBridgeContextValue({ registry });
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(0, 0, 100, 20)
    );
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    mockBridge = null;
    document.body.innerHTML = '';
  });

  it('a collapsed button is not registered (isElementVisible)', async () => {
    const collapsed = collapse(document.createElement('button'));
    collapsed.textContent = 'Collapsed';
    document.body.appendChild(collapsed);
    const shown = document.createElement('button');
    shown.textContent = 'Shown';
    document.body.appendChild(shown);
    expectCollapsedWithBox(collapsed);

    render(<Harness />);

    await waitForScan(() => expect(rowOf(shown)).toBeDefined());
    expect(rowOf(collapsed)).toBeUndefined();
  });

  it('a collapsed heading is not registered as content (isContentVisible)', async () => {
    const collapsed = collapse(document.createElement('h2'));
    collapsed.textContent = 'Collapsed heading';
    document.body.appendChild(collapsed);
    const shown = document.createElement('h2');
    shown.textContent = 'Shown heading';
    document.body.appendChild(shown);
    expectCollapsedWithBox(collapsed);

    render(<Harness />);

    await waitForScan(() => expect(contentRowOf(shown)).toBeDefined());
    expect(contentRowOf(collapsed)).toBeUndefined();
  });

  it('a collapsed image is not registered as media (isMediaVisible)', async () => {
    const collapsed = collapse(
      makeImage({ alt: 'Collapsed chart', src: '/collapsed.png', natural: [100, 100] })
    );
    const shown = makeImage({ alt: 'Shown chart', src: '/shown.png', natural: [100, 100] });
    expectCollapsedWithBox(collapsed);

    render(<Harness />);

    await waitForScan(() => expect(mediaRowOf(shown)).toBeDefined());
    expect(mediaRowOf(collapsed)).toBeUndefined();
  });

  it('a collapsed background-image element is not registered (the findBackgroundImageElements walker)', async () => {
    const collapsed = collapse(document.createElement('div'));
    collapsed.style.backgroundImage = 'url("/bg/collapsed.png")';
    document.body.appendChild(collapsed);
    const shown = document.createElement('div');
    shown.style.backgroundImage = 'url("/bg/shown.png")';
    document.body.appendChild(shown);
    expectCollapsedWithBox(collapsed);

    render(<Harness />);

    await waitForScan(() => expect(mediaRowOf(shown)).toBeDefined());
    expect(mediaRowOf(collapsed)).toBeUndefined();
  });

  it('findBackgroundImageElements skips a collapsed background element itself', () => {
    const collapsed = collapse(document.createElement('div'));
    collapsed.style.backgroundImage = 'url("/bg/collapsed.png")';
    const shown = document.createElement('div');
    shown.style.backgroundImage = 'url("/bg/shown.png")';
    document.body.append(collapsed, shown);
    expectCollapsedWithBox(collapsed);

    expect(findBackgroundImageElements(document.body)).toEqual([shown]);
  });
});
