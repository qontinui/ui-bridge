/**
 * ARMING — plan 2026-12-04-ui-bridge-route-change-reset-drops-useuielement-registrations.
 *
 * This test enters where the embedded population enters. qontinui-web
 * (`frontend/src/lib/ui-bridge/provider.tsx`) and qontinui-runner (`src/App.tsx`)
 * both mount the real `UIBridgeProvider` with an `AutoRegisterProvider` inside
 * it. A client navigation in those hosts dispatches `ui-bridge-route-change`.
 * That used to wipe the whole registry: every `useUIElement` row was dropped
 * and every `registry.on` subscriber went deaf. Now a developer-registered row
 * survives the navigation, and so does a subscriber.
 *
 * Nothing here is mocked except layout, because jsdom lays nothing out.
 */

import { it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, cleanup, act, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { UIBridgeProvider } from '../UIBridgeProvider';
import { AutoRegisterProvider } from '../AutoRegisterProvider';
import { useUIBridge } from '../useUIBridge';
import { useUIElement } from '../useUIElement';
import { resetGlobalRegistry } from '../../core/registry';
import type { BridgeEvent } from '../../core/types';
import { SCAN_WAIT_TIMEOUT_MS } from './scan-wait';

beforeEach(() => {
  resetGlobalRegistry();
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(
    new DOMRect(0, 0, 100, 20)
  );
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  resetGlobalRegistry();
});

let bridge: ReturnType<typeof useUIBridge> | null = null;
let showSecondPage: (() => void) | null = null;

function BridgeProbe() {
  bridge = useUIBridge();
  return null;
}

function StatusRegion() {
  const { ref } = useUIElement({ id: 'shell.status', type: 'custom', label: 'Status region' });
  return (
    <div ref={ref} data-testid="status">
      All systems normal
    </div>
  );
}

function Pages() {
  const [second, setSecond] = useState(false);
  showSecondPage = () => setSecond(true);
  // Keyed, so the incoming page mounts new nodes the way a routed page does.
  return second ? (
    <main key="orders">
      <button type="button" data-ui-bridge-test-id="orders.refresh">
        Refresh orders
      </button>
    </main>
  ) : (
    <main key="products">
      <button type="button" data-ui-bridge-test-id="products.add">
        Add product
      </button>
    </main>
  );
}

/**
 * Wait until each control on the page now showing has a registry row that holds
 * that control. A positive check under the family's rule and timeout
 * (`./scan-wait`): the fixed 300 ms sleep that stood here lost the race on a
 * loaded machine, so `orders.refresh` was still unregistered when the test
 * asserted it.
 *
 * The incoming page is an added subtree, so the hook's 500 ms deferred rescan
 * also re-queues it: this proves eventual registration, not the first pass's.
 * The reset this test arms runs synchronously inside the route-change dispatch,
 * so by the time the wait ends it has already run.
 */
const settle = () =>
  waitFor(
    () => {
      const controls = document.querySelectorAll('[data-ui-bridge-test-id]');
      // An empty page would make this wait assert nothing and pass at once.
      expect(controls.length).toBeGreaterThan(0);
      controls.forEach((control) => {
        const id = control.getAttribute('data-ui-bridge-test-id') ?? '';
        expect(bridge?.registry?.getElement(id)?.element, id).toBe(control);
      });
    },
    { timeout: SCAN_WAIT_TIMEOUT_MS }
  );

it('a host navigation keeps a useUIElement row and a registry.on subscriber', async () => {
  const view = render(
    <UIBridgeProvider features={{ control: true }}>
      <AutoRegisterProvider enabled={true} idStrategy="prefer-existing" debounceMs={100}>
        <BridgeProbe />
        <StatusRegion />
        <Pages />
      </AutoRegisterProvider>
    </UIBridgeProvider>
  );
  await settle();
  const registry = bridge?.registry;
  if (!registry) throw new Error('UIBridgeProvider exposed no registry to the probe');
  const status = view.getByTestId('status');
  expect(registry.getElement('shell.status')?.element).toBe(status);
  expect(registry.getElement('products.add')).toBeDefined();

  const registered = vi.fn();
  registry.on('element:registered', registered);

  // The host's client navigation: the page swaps, then the route-change event.
  act(() => showSecondPage!());
  window.dispatchEvent(new Event('ui-bridge-route-change'));
  await settle();

  const kept = registry.getElement('shell.status');
  expect(kept?.element).toBe(status);
  expect(kept?.origin).toBe('hook');
  expect(kept?.label).toBe('Status region');
  expect(registry.getElement('orders.refresh')).toBeDefined();
  expect(
    registered.mock.calls.map(([event]) => (event as BridgeEvent<{ id: string }>).data.id)
  ).toContain('orders.refresh');
});
