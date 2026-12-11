/**
 * An embedded `useAutoRegister` states how many content rows its cap refused
 * (plan 2026-11-02-text-over-image-contrast-cannot-see-what-the-snapshot-left-out,
 * Phase 1). Its `maxContentElements` cap (the runner and qontinui-web set 200)
 * returned silently, so a snapshot of a page past it looked like the whole page
 * and a check reading text rows passed on what remained. Now each refused element
 * is counted into the registry under this hook's own source, the count leaves
 * when the element gets a row or leaves the page, and the snapshot serves it as
 * `registration.contentDropped`.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, cleanup } from '@testing-library/react';
import { UIBridgeRegistry } from '../../core/registry';
import { useAutoRegister } from '../useAutoRegister';
import type { UIBridgeContextValue } from '../UIBridgeProvider';
import { makeUIBridgeContextValue } from '../__fixtures__/bridge-context';
import { waitForScan } from './scan-wait';

let mockBridge: UIBridgeContextValue | null = null;
vi.mock('../UIBridgeProvider', () => ({
  useUIBridgeOptional: () => mockBridge,
}));

function Harness({ enabled = true }: { enabled?: boolean }) {
  useAutoRegister({
    enabled,
    debounceMs: 0,
    includeHidden: true,
    contentDiscovery: { enabled: true, contentDebounceMs: 0, maxContentElements: 3 },
    mediaDiscovery: { enabled: false },
  });
  return null;
}

// Passes `contentDiscovery` inline, as hosts commonly do, so every re-render
// re-runs the scan effect; `option` only forces that re-render.
function SlowHarness({ option }: { option: number }) {
  void option;
  useAutoRegister({
    enabled: true,
    debounceMs: 0,
    includeHidden: true,
    contentDiscovery: { enabled: true, contentDebounceMs: 200, maxContentElements: 3 },
    mediaDiscovery: { enabled: false },
  });
  return null;
}

/**
 * Past both debounces (0 ms) and the observer's microtask, with headroom. Only a
 * STAYS-PUT check settles on it (see `./scan-wait`); a check that a pass ran
 * polls for what it produced with `waitForScan`.
 */
const settle = () => new Promise((resolve) => setTimeout(resolve, 150));

describe('useAutoRegister: content rows a cap refused', () => {
  let registry: UIBridgeRegistry;
  const contentRows = () => registry.getAllElements().filter((e) => e.category === 'content');
  const dropped = () =>
    (registry.createSnapshot().registration as { contentDropped?: number }).contentDropped;
  const paragraphs = () => Array.from(document.querySelectorAll<HTMLElement>('p'));
  const hasRow = (el: HTMLElement) => contentRows().some((e) => e.element === el);

  beforeEach(() => {
    registry = new UIBridgeRegistry();
    mockBridge = makeUIBridgeContextValue({ registry });
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      x: 0,
      y: 0,
      width: 100,
      height: 20,
      top: 0,
      left: 0,
      right: 100,
      bottom: 20,
      toJSON: () => ({}),
    });
  });
  afterEach(() => {
    // The restore must run even when cleanup() throws, or the prototype spy
    // leaks into the file's next test.
    try {
      cleanup();
    } finally {
      vi.restoreAllMocks();
      mockBridge = null;
      document.body.innerHTML = '';
    }
  });

  it('before the first content pass the field is ABSENT; under the cap the pass states 0', async () => {
    document.body.innerHTML = '<p>One</p><p>Two</p>';
    render(<Harness />);
    // Mounted, content queued, no pass yet: UNKNOWN, not 0.
    expect(dropped()).toBeUndefined();
    await waitForScan(() => {
      expect(contentRows()).toHaveLength(2);
      expect(dropped()).toBe(0);
    });
  });

  it('a page with no content to queue is measured at once', () => {
    document.body.innerHTML = '<div></div>';
    render(<Harness />);
    expect(dropped()).toBe(0);
  });

  it('a re-scan before the first content pass still measures, though it queues nothing new', async () => {
    document.body.innerHTML = '<p>Only</p>';
    // A long debounce, so the re-render below lands before the first pass.
    const view = render(<SlowHarness option={1} />);
    expect(dropped()).toBeUndefined();
    // The queued element stops being registrable, then the host re-renders with
    // a new inline option: the scan effect re-runs (its cleanup clears the
    // content timer) and the re-scan queues nothing.
    document.querySelector('p')!.textContent = '';
    view.rerender(<SlowHarness option={2} />);
    // The re-armed pass measures: UNKNOWN becomes 0 once it has run.
    await waitForScan(() => expect(dropped()).toBe(0));
  });

  it('an unmounted hook withdraws its count', async () => {
    document.body.innerHTML = '<p>One</p><p>Two</p><p>Three</p><p>Four</p><p>Five</p>';
    const view = render(<Harness />);
    await waitForScan(() => expect(dropped()).toBe(2));
    view.unmount();
    expect(dropped()).toBe(0);
  });

  it('a disabled hook withdraws its count', async () => {
    document.body.innerHTML = '<p>One</p><p>Two</p><p>Three</p><p>Four</p><p>Five</p>';
    const view = render(<Harness />);
    await waitForScan(() => expect(dropped()).toBe(2));
    view.rerender(<Harness enabled={false} />);
    expect(dropped()).toBe(0);
  });

  it('two hooks over one page do not count a row the other holds', async () => {
    document.body.innerHTML = '<p>One</p><p>Two</p><p>Three</p><p>Four</p><p>Five</p>';
    render(
      <>
        <Harness />
        <Harness />
      </>
    );
    // Between them the two caps (3 + 3) hold all five, so nothing is dropped,
    // though the first hook refused two the second then registered.
    await waitForScan(() => {
      expect(contentRows()).toHaveLength(5);
      expect(dropped()).toBe(0);
    });
  });

  it('after auth-complete clears the registry, the count is UNKNOWN until re-measured', async () => {
    document.body.innerHTML = '<p>One</p><p>Two</p><p>Three</p><p>Four</p><p>Five</p>';
    render(<Harness />);
    await waitForScan(() => expect(dropped()).toBe(2));
    window.dispatchEvent(new Event('ui-bridge-auth-complete'));
    expect(dropped()).toBeUndefined();
    // The reset kept the hook's three rows and re-queued the two it refused, so
    // the content pass it armed measures them again.
    await waitForScan(() => {
      expect(contentRows()).toHaveLength(3);
      expect(dropped()).toBe(2);
    });
  });

  it('at the cap, the snapshot states exactly how many registrable rows were refused', async () => {
    document.body.innerHTML = '<p>One</p><p>Two</p><p>Three</p><p>Four</p><p>Five</p>';
    render(<Harness />);
    await waitForScan(() => {
      expect(contentRows()).toHaveLength(3);
      expect(dropped()).toBe(2);
    });

    // A rescan that changes nothing counts the same two again, not four.
    document.body.setAttribute('class', 'rescan');
    // Stays put: the count is still two once the rescan's pass has run.
    await settle();
    expect(dropped()).toBe(2);

    // Text added past the cap is refused and counted too.
    const late = document.createElement('p');
    late.textContent = 'Six';
    document.body.appendChild(late);
    await waitForScan(() => expect(dropped()).toBe(3));
    // Stays put: the refused element still has no row once the passes have run.
    await settle();
    expect(hasRow(late)).toBe(false);
  });

  it('when the cap frees up, a refused row gets a row and leaves the count', async () => {
    document.body.innerHTML = '<p>One</p><p>Two</p><p>Three</p><p>Four</p><p>Five</p>';
    render(<Harness />);
    await waitForScan(() => expect(dropped()).toBe(2));
    const refused = paragraphs().filter((el) => !hasRow(el));
    expect(refused).toHaveLength(2);
    expect(dropped()).toBe(2);

    // Removing a held row frees one place; a refused element takes it.
    paragraphs().find(hasRow)!.remove();
    await waitForScan(() => {
      expect(contentRows()).toHaveLength(3);
      expect(refused.filter(hasRow)).toHaveLength(1);
      expect(dropped()).toBe(1);
    });

    // A refused element that leaves the page leaves the count.
    refused.find((el) => !hasRow(el))!.remove();
    await waitForScan(() => expect(dropped()).toBe(0));
  });
});
