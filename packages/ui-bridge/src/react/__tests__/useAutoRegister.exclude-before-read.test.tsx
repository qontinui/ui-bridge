/**
 * An element the registration gate can refuse without a layout read is refused
 * without one.
 *
 * The gate read computed style and the bounding box before it tested
 * `excludeSelectors`, so a page that excluded an animated subtree still paid for
 * a style and layout read of every node its re-renders added. jsdom lays out
 * nothing, so each element gets a box from a stubbed `getBoundingClientRect`,
 * which is also the read being counted.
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

const EXCLUDE = ['[data-no-register]'];

function Harness() {
  useAutoRegister({ enabled: true, debounceMs: 0, excludeSelectors: EXCLUDE });
  return null;
}

const makeButton = (label: string, attribute?: string): HTMLButtonElement => {
  const el = document.createElement('button');
  el.textContent = label;
  if (attribute) el.setAttribute(attribute, 'true');
  return el;
};

describe('the registration gate refuses an excluded element before it reads layout', () => {
  let registry: UIBridgeRegistry;
  let read: Set<Element>;

  const rowOf = (el: HTMLElement) =>
    registry.getAllInteractiveElements().find((e) => e.element === el);

  beforeEach(() => {
    registry = new UIBridgeRegistry();
    mockBridge = makeUIBridgeContextValue({ registry });
    read = new Set();
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement
    ) {
      read.add(this);
      return new DOMRect(0, 0, 100, 20);
    });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    mockBridge = null;
    document.body.innerHTML = '';
  });

  it.each([
    ['an excludeSelectors match', 'data-no-register'],
    ['a data-bridge-invisible element', 'data-bridge-invisible'],
  ])('%s present at the first scan costs no layout read', async (_name, attribute) => {
    const refused = makeButton('Refused', attribute);
    const shown = makeButton('Shown');
    document.body.append(refused, shown);

    render(<Harness />);

    await waitForScan(() => expect(rowOf(shown)).toBeDefined());
    expect(rowOf(refused)).toBeUndefined();
    // The control: an admitted element is read, so the spy sees the gate.
    expect(read.has(shown)).toBe(true);
    expect(read.has(refused)).toBe(false);
  });

  it('an excluded element added later costs no layout read', async () => {
    const first = makeButton('First');
    document.body.append(first);
    render(<Harness />);
    await waitForScan(() => expect(rowOf(first)).toBeDefined());

    const refused = makeButton('Refused', 'data-no-register');
    const shown = makeButton('Shown');
    document.body.append(refused, shown);

    await waitForScan(() => expect(rowOf(shown)).toBeDefined());
    expect(rowOf(refused)).toBeUndefined();
    expect(read.has(shown)).toBe(true);
    expect(read.has(refused)).toBe(false);
  });
});
