/**
 * ARMING — plan 2026-12-04-ui-bridge-removal-paths-lack-origin-guard-and-discovery-returns-requested-id, Item 2.
 *
 * Under `preserveIdAcrossRemount` the registry files a node whose fingerprint
 * matches a recently removed row under THAT row's id. `registerContentInRegistry`
 * and `registerMediaInRegistry` used to return the id they asked for instead,
 * so the React scanner and the injected seeder recorded `node -> requestedId`:
 * the node's later removal unregistered an id it never held, and its real row
 * stayed in the registry pointing at a detached node.
 *
 * The fingerprint carries no sibling index, so a paragraph re-mounted at
 * sibling index 1 derives `…-1` while the registry gives it back `…-0`. Two
 * images sharing an alt both leave under one fingerprint; the one remounted
 * asks for the base id and is given back `…-2`.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, cleanup, waitFor } from '@testing-library/react';
import { UIBridgeRegistry } from '../../core/registry';
import { useAutoRegister } from '../useAutoRegister';
import { registerContentInRegistry } from '../content-discovery';
import { registerMediaInRegistry } from '../media-discovery';
import { observeAndSeed } from '../../injected/seed-registry';
import type { UIBridgeContextValue } from '../UIBridgeProvider';
import { makeUIBridgeContextValue } from '../__fixtures__/bridge-context';
import { makeImage } from './media-fixture';
import { SCAN_WAIT_TIMEOUT_MS } from './scan-wait';

let mockBridge: UIBridgeContextValue | null = null;
vi.mock('../UIBridgeProvider', () => ({
  useUIBridgeOptional: () => mockBridge,
}));

function Harness() {
  useAutoRegister({
    enabled: true,
    debounceMs: 0,
    includeHidden: true,
    contentDiscovery: { enabled: true, contentDebounceMs: 0 },
    mediaDiscovery: { enabled: true, mediaDebounceMs: 0 },
  });
  return null;
}

/**
 * Poll `assertion` until the debounced scan (or the seeder) has produced what
 * it checks. Every check in this file is positive, so none rests on a fixed
 * sleep (see `./scan-wait`). RTL `waitFor`, as the file drove the hook inside
 * `act` before.
 */
const scanned = (assertion: () => void) => waitFor(assertion, { timeout: SCAN_WAIT_TIMEOUT_MS });

const PARA = 'content-paragraph-feed-0';
const PARA_REQUESTED = 'content-paragraph-feed-1';

/** A feed holding one "Hello world" paragraph, at sibling index `index`. */
function mountFeed(index: 0 | 1): HTMLElement {
  const feed = document.createElement('div');
  feed.setAttribute('data-testid', 'feed');
  // An empty paragraph shifts the sibling index and registers no row.
  feed.innerHTML = index === 0 ? '<p>Hello world</p>' : '<p></p><p>Hello world</p>';
  document.body.appendChild(feed);
  return feed.querySelectorAll('p')[index] as HTMLElement;
}

/** A gallery holding `count` images that share the alt "Logo". */
function mountGallery(count: number): HTMLImageElement[] {
  const gallery = document.createElement('div');
  gallery.setAttribute('data-testid', 'gallery');
  document.body.appendChild(gallery);
  return Array.from({ length: count }, () =>
    makeImage({
      alt: 'Logo',
      src: '/logo.png',
      natural: [10, 10],
      rendered: [10, 10],
      parent: gallery,
    })
  );
}

const rowsFor = (registry: UIBridgeRegistry, element: HTMLElement) =>
  registry.getAllElements().filter((e) => e.element === element);

describe('the discovery helpers return the id the registry kept', () => {
  let registry: UIBridgeRegistry;

  beforeEach(() => {
    registry = new UIBridgeRegistry({ preserveIdAcrossRemount: true });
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

  it('registerContentInRegistry returns the substituted id', () => {
    const first = mountFeed(0);
    expect(registerContentInRegistry(registry, first)).toBe(PARA);
    registry.unregisterElement(PARA, undefined, first); // records the fingerprint
    document.body.innerHTML = '';
    const again = mountFeed(1);
    expect(registerContentInRegistry(registry, again)).toBe(PARA);
    expect(registry.getElement(PARA)?.element).toBe(again);
    expect(registry.getElement(PARA_REQUESTED)).toBeUndefined();
  });

  it('registerMediaInRegistry returns the substituted id', () => {
    const [a, b] = mountGallery(2);
    expect([registerMediaInRegistry(registry, a), registerMediaInRegistry(registry, b)]).toEqual([
      'img-logo',
      'img-logo-2',
    ]);
    registry.unregisterElement('img-logo', undefined, a);
    registry.unregisterElement('img-logo-2', undefined, b); // the fingerprint's last id
    document.body.innerHTML = '';
    const [again] = mountGallery(1);
    expect(registerMediaInRegistry(registry, again)).toBe('img-logo-2');
    expect(registry.getElement('img-logo-2')?.element).toBe(again);
  });

  it('useAutoRegister records the kept content id, so the removal leaves no row', async () => {
    mountFeed(0);
    render(<Harness />);
    await scanned(() => expect(registry.getElement(PARA)).toBeDefined());

    document.body.querySelector('[data-testid="feed"]')!.remove();
    // The row has left (recording its fingerprint) before the remount.
    await scanned(() => expect(registry.getElement(PARA)).toBeUndefined());
    const again = mountFeed(1);
    await scanned(() => expect(registry.getElement(PARA)?.element).toBe(again));

    again.parentElement!.remove();
    await scanned(() => expect(rowsFor(registry, again)).toEqual([]));
  });

  it('useAutoRegister records the kept media id, so the removal leaves no row', async () => {
    mountGallery(2);
    render(<Harness />);
    await scanned(() => expect(registry.getElement('img-logo-2')).toBeDefined());

    document.body.querySelector('[data-testid="gallery"]')!.remove();
    // Both rows have left (recording their fingerprint) before the remount.
    await scanned(() => {
      expect(registry.getElement('img-logo')).toBeUndefined();
      expect(registry.getElement('img-logo-2')).toBeUndefined();
    });
    const [again] = mountGallery(1);
    await scanned(() => expect(registry.getElement('img-logo-2')?.element).toBe(again));

    again.parentElement!.remove();
    await scanned(() => expect(rowsFor(registry, again)).toEqual([]));
  });

  it('the injected seeder records the kept content id, so the removal leaves no row', async () => {
    mountFeed(0);
    const stop = observeAndSeed(registry, document.body, { debounceMs: 0 });
    try {
      expect(registry.getElement(PARA)).toBeDefined();
      document.body.querySelector('[data-testid="feed"]')!.remove();
      // The row has left (recording its fingerprint) before the remount.
      await scanned(() => expect(registry.getElement(PARA)).toBeUndefined());
      const again = mountFeed(1);
      await scanned(() => expect(registry.getElement(PARA)?.element).toBe(again));

      again.parentElement!.remove();
      await scanned(() => expect(rowsFor(registry, again)).toEqual([]));
    } finally {
      stop();
    }
  });

  it('the injected seeder records the kept media id, so the removal leaves no row', async () => {
    mountGallery(2);
    const stop = observeAndSeed(registry, document.body, { debounceMs: 0 });
    try {
      expect(registry.getElement('img-logo-2')).toBeDefined();
      document.body.querySelector('[data-testid="gallery"]')!.remove();
      // Both rows have left (recording their fingerprint) before the remount.
      await scanned(() => {
        expect(registry.getElement('img-logo')).toBeUndefined();
        expect(registry.getElement('img-logo-2')).toBeUndefined();
      });
      const [again] = mountGallery(1);
      await scanned(() => expect(registry.getElement('img-logo-2')?.element).toBe(again));

      again.parentElement!.remove();
      await scanned(() => expect(rowsFor(registry, again)).toEqual([]));
    } finally {
      stop();
    }
  });
});
