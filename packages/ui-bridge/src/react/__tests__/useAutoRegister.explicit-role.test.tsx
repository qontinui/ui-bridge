/**
 * Auto-registration reads an element's role by ARIA's token rule
 * (`hasExplicitAriaRole`: case-insensitive, first recognised token wins), not
 * by an exact, case-sensitive `[role="button"]` selector — so a `role="Button"`
 * div is registered like a `role="button"` one.
 *
 * jsdom's selector engine matches `[role="x"]` case-INSENSITIVELY (browsers
 * compare `role` case-sensitively), so a mixed-case role alone passes the old
 * selector here; the token-list form (`role="x-custom …"`), which no exact
 * `[role="x"]` match accepts anywhere, is what fails without the change.
 *
 * Plan: 2026-12-01-ui-bridge-semantic-role-reads-go-through-explicit-aria-role
 * (Phase 3).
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

function AutoRegisterHarness() {
  useAutoRegister({
    enabled: true,
    debounceMs: 0,
    includeHidden: true,
    contentDiscovery: { enabled: false },
    mediaDiscovery: { enabled: false },
  });
  return null;
}

describe('useAutoRegister — explicit roles by the ARIA token rule', () => {
  let registry: UIBridgeRegistry;

  beforeEach(() => {
    registry = new UIBridgeRegistry();
    mockBridge = makeUIBridgeContextValue({ registry });
  });

  afterEach(() => {
    cleanup();
    mockBridge = null;
    document.body.innerHTML = '';
  });

  it('auto-registers a div with role="Button" (and role="x-custom Button")', async () => {
    const divs = ['Button', 'x-custom Button'].map((role) => {
      const div = document.createElement('div');
      div.setAttribute('role', role);
      div.textContent = role;
      document.body.appendChild(div);
      return div;
    });

    render(<AutoRegisterHarness />);

    await waitForScan(() => {
      const registered = registry.getAllElements().map((e) => e.element);
      for (const div of divs) {
        expect(registered).toContain(div);
        expect(div.getAttribute('data-ui-bridge-id')).toBeTruthy();
      }
    });
  });
});
