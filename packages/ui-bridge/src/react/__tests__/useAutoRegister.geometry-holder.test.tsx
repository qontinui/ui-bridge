/**
 * A geometry-backed element holding the media id of the canvas it is drawn in
 * (plan `2026-12-05-ui-bridge-scene-adapter-for-webgl-worlds`, Phase 1).
 *
 * An entity drawn in a canvas registers with that canvas as its host. When the
 * entity's id is the id media discovery derives for the canvas, the canvas's
 * own media row takes the next number (`registerMediaInRegistry`), and the
 * route-change reset must agree that the number is the canvas's to keep: the
 * entity holds the base id even though its `element` is this very canvas. A
 * reset that disagreed would release the canvas's row on every navigation and
 * register it again.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, cleanup } from '@testing-library/react';
import { UIBridgeRegistry } from '../../core/registry';
import type { BridgeEvent } from '../../core/types';
import { isGeometryRow } from '../../core/geometry-element';
import { useAutoRegister } from '../useAutoRegister';
import type { UIBridgeContextValue } from '../UIBridgeProvider';
import { makeUIBridgeContextValue } from '../__fixtures__/bridge-context';
import { makeSceneHost, reading } from '../../core/__fixtures__/geometry-scene';

let mockBridge: UIBridgeContextValue | null = null;
vi.mock('../UIBridgeProvider', () => ({
  useUIBridgeOptional: () => mockBridge,
}));

function AutoHarness() {
  useAutoRegister({
    enabled: true,
    root: null,
    debounceMs: 0,
    contentDiscovery: { enabled: false, contentDebounceMs: 0 },
    mediaDiscovery: { enabled: true, mediaDebounceMs: 0 },
  });
  return null;
}

/** Past both debounces (0 ms) and the observer's microtask, with headroom. */
const flush = () => new Promise((r) => setTimeout(r, 150));

const routeChange = () => window.dispatchEvent(new Event('ui-bridge-route-change'));

describe('useAutoRegister: a geometry entity holding its canvas media id', () => {
  let registry: UIBridgeRegistry;

  beforeEach(() => {
    registry = new UIBridgeRegistry();
    mockBridge = makeUIBridgeContextValue({ registry });
    window.history.replaceState(null, '', '/');
  });

  afterEach(() => {
    cleanup();
    mockBridge = null;
    document.body.innerHTML = '';
    window.history.replaceState(null, '', '/');
  });

  it("keeps the canvas's numbered media row across a route-change reset", async () => {
    const host = makeSceneHost();
    registry.registerElement('canvas-scene', host, { geometry: () => reading() });
    render(<AutoHarness />);
    await vi.waitFor(() => expect(registry.getElement('canvas-scene-2')?.element).toBe(host));

    const unregistered: string[] = [];
    registry.on('element:unregistered', (event) => {
      unregistered.push((event as BridgeEvent<{ id: string }>).data.id);
    });
    routeChange();
    await flush();

    expect(unregistered).toEqual([]);
    expect(registry.getElement('canvas-scene-2')?.element).toBe(host);
    expect(isGeometryRow(registry.getElement('canvas-scene'))).toBe(true);
  });
});
