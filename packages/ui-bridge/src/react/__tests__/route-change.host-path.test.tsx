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
import { render, cleanup, act } from '@testing-library/react';
import { useState } from 'react';
import { UIBridgeProvider } from '../UIBridgeProvider';
import { AutoRegisterProvider } from '../AutoRegisterProvider';
import { useUIBridge } from '../useUIBridge';
import { useUIElement } from '../useUIElement';
import { resetGlobalRegistry } from '../../core/registry';
import type { BridgeEvent } from '../../core/types';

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

const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 300)));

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
  const registry = bridge!.registry;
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
