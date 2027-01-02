/**
 * An id belongs to a connected node (ui-bridge#372).
 *
 * During a client route change the outgoing page can stay mounted past the
 * hook's debounce (an exit animation, a view transition), so the incoming
 * page's node registers while the outgoing node still holds the shared id.
 * Before this fix:
 * - a `data-ui-bridge-content` node was refused outright, and no later pass
 *   offered it the id again;
 * - an unstamped interactive node was registered as `<id>-1` and never moved
 *   back to `<id>`;
 * - a node stamped `<id>` was recorded as registered while the registry entry
 *   pointed at another node, so it was never registered.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, cleanup } from '@testing-library/react';
import { UIBridgeRegistry } from '../../core/registry';
import { useAutoRegister } from '../useAutoRegister';
import { registerContentInRegistry } from '../content-discovery';
import type { UIBridgeContextValue } from '../UIBridgeProvider';
import { makeUIBridgeContextValue } from '../__fixtures__/bridge-context';
import { waitForScan } from './scan-wait';

let mockBridge: UIBridgeContextValue | null = null;
vi.mock('../UIBridgeProvider', () => ({
  useUIBridgeOptional: () => mockBridge,
}));

const onRegister = vi.fn();
const onUnregister = vi.fn();

function Harness({ writeStableAttribute }: { writeStableAttribute?: boolean }) {
  useAutoRegister({
    enabled: true,
    debounceMs: 0,
    includeHidden: true,
    contentDiscovery: { enabled: false, contentDebounceMs: 0 },
    mediaDiscovery: { enabled: false },
    onRegister,
    onUnregister,
    writeStableAttribute,
  });
  return null;
}

/**
 * Past both debounces (0 ms) and the observer's microtask, with headroom. Only a
 * STAYS-PUT check settles on it (a holder keeps its id, a waiter waits), or a
 * step with no observable of its own. A step that relies on the previous step's
 * registration having landed waits for it with `waitForScan` (the family's rule
 * and timeout, `./scan-wait`): a fixed sleep lost that race on a loaded runner,
 * at 20 ms (T3, T3d and T7 at eac92178); the same family's 150 ms settle later
 * failed in useAutoRegister.content-duplicates.
 *
 * An incoming page here is an added subtree holding a candidate, so the hook's
 * 500 ms deferred rescan also re-queues it: a wait for its link proves EVENTUAL
 * registration, not the first pass's. No test here claims the first pass; T5's
 * "first sight" is the mount scan, which schedules no deferred rescan.
 */
const flush = () => new Promise((r) => setTimeout(r, 150));

const header = (text: string) => {
  const el = document.createElement('div');
  el.setAttribute('data-ui-bridge-content', 'shell.header.product');
  el.textContent = text;
  return el;
};

const navLink = (text = 'Products') => {
  const a = document.createElement('a');
  a.setAttribute('href', '/products');
  a.setAttribute('data-ui-bridge-test-id', 'shell.nav.link-products');
  a.textContent = text;
  return a;
};

/** A page root, so outgoing and incoming nodes sit at the same structural path. */
const page = (child: HTMLElement) => {
  const main = document.createElement('main');
  main.appendChild(child);
  return main;
};

describe('useAutoRegister: a client route change hands a shared id to the live node', () => {
  let registry: UIBridgeRegistry;

  beforeEach(() => {
    registry = new UIBridgeRegistry();
    mockBridge = makeUIBridgeContextValue({ registry });
    onRegister.mockReset();
    onUnregister.mockReset();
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

  it('T1 semantic content: the incoming header takes the id once the outgoing one leaves', async () => {
    const outgoing = header('Products');
    const oldPage = page(outgoing);
    document.body.appendChild(oldPage);
    render(<Harness />);
    await waitForScan(() =>
      expect(registry.getElement('shell.header.product')?.element).toBe(outgoing)
    );

    // The incoming page mounts and flushes while the outgoing one is still up.
    const incoming = header('Products');
    document.body.appendChild(page(incoming));
    // Stays put: the incoming header waits while the outgoing one holds the id.
    await flush();
    oldPage.remove();
    await waitForScan(() => {
      const entry = registry.getElement('shell.header.product');
      expect(entry?.element).toBe(incoming);
      expect(incoming.isConnected).toBe(true);
    });
  });

  it('T2 the ui-bridge-route-change sequence: rescan, overlap, then the outgoing page leaves', async () => {
    const outgoing = header('Products');
    const oldPage = page(outgoing);
    document.body.appendChild(oldPage);
    render(<Harness />);
    await waitForScan(() =>
      expect(registry.getElement('shell.header.product')?.element).toBe(outgoing)
    );

    window.dispatchEvent(new Event('ui-bridge-route-change'));
    // Stays put: the reset keeps the still-mounted outgoing header's row.
    await flush();
    // The rescan registered the outgoing page again: it is still mounted.
    expect(registry.getElement('shell.header.product')?.element).toBe(outgoing);

    const incoming = header('Products');
    document.body.appendChild(page(incoming));
    // Stays put: the incoming header waits while the outgoing one holds the id.
    await flush();
    oldPage.remove();
    await waitForScan(() =>
      expect(registry.getElement('shell.header.product')?.element).toBe(incoming)
    );
  });

  it('T3 interactive, unstamped: the numbered nav link moves back to the plain id', async () => {
    const outgoing = navLink();
    const oldPage = page(outgoing);
    document.body.appendChild(oldPage);
    render(<Harness />);
    await waitForScan(() =>
      expect(registry.getElement('shell.nav.link-products')?.element).toBe(outgoing)
    );

    const incoming = navLink();
    document.body.appendChild(page(incoming));
    await waitForScan(() => {
      expect(registry.getElement('shell.nav.link-products-1')?.element).toBe(incoming);
      expect(incoming.getAttribute('data-ui-bridge-id')).toBe('shell.nav.link-products-1');
    });

    onRegister.mockClear();
    onUnregister.mockClear();
    oldPage.remove();
    await waitForScan(() => {
      expect(registry.getElement('shell.nav.link-products')?.element).toBe(incoming);
      expect(registry.getElement('shell.nav.link-products-1')).toBeUndefined();
      expect(incoming.getAttribute('data-ui-bridge-id')).toBe('shell.nav.link-products');
      expect(onUnregister).toHaveBeenCalledWith('shell.nav.link-products-1');
      expect(onRegister).toHaveBeenCalledWith('shell.nav.link-products', incoming);
    });
  });

  it('T3b with stamping off, the move writes no stamp', async () => {
    const oldPage = page(navLink());
    document.body.appendChild(oldPage);
    render(<Harness writeStableAttribute={false} />);
    await waitForScan(() =>
      expect(registry.getElement('shell.nav.link-products')?.element).toBe(
        oldPage.firstElementChild
      )
    );
    const incoming = navLink();
    document.body.appendChild(page(incoming));
    await waitForScan(() =>
      expect(registry.getElement('shell.nav.link-products-1')?.element).toBe(incoming)
    );
    oldPage.remove();
    await waitForScan(() => {
      expect(registry.getElement('shell.nav.link-products')?.element).toBe(incoming);
      expect(incoming.hasAttribute('data-ui-bridge-id')).toBe(false);
    });
  });

  it('T4 interactive, stamped: a node stamped with an id a detached node holds gets registered', async () => {
    const detached = navLink();
    registry.registerElement('shell.nav.link-products', detached, { origin: 'auto' });
    const live = navLink();
    live.setAttribute('data-ui-bridge-id', 'shell.nav.link-products');
    document.body.appendChild(page(live));

    render(<Harness />);
    await waitForScan(() =>
      expect(registry.getElement('shell.nav.link-products')?.element).toBe(live)
    );
  });

  it('T4b a node stamped with an id a CONNECTED node holds is not recorded as registered; it takes the id when that node leaves', async () => {
    const holder = navLink();
    const holderPage = page(holder);
    document.body.appendChild(holderPage);
    registry.registerElement('shell.nav.link-products', holder, { origin: 'auto' });
    const live = navLink();
    live.setAttribute('data-ui-bridge-id', 'shell.nav.link-products');
    document.body.appendChild(page(live));

    render(<Harness />);
    // Stays put: the connected holder keeps the id, and the stamped node is not recorded.
    await flush();
    expect(registry.getElement('shell.nav.link-products')?.element).toBe(holder);

    holderPage.remove();
    registry.unregisterElement('shell.nav.link-products', undefined, holder);
    // Any later pass offers the freed id.
    document.body.appendChild(document.createElement('span'));
    await waitForScan(() =>
      expect(registry.getElement('shell.nav.link-products')?.element).toBe(live)
    );
  });

  it('T5 a disconnected scanner registration is replaced on first sight, with no number', async () => {
    registry.registerElement('shell.header.product', header('old'), { origin: 'auto' });
    registry.registerElement('shell.nav.link-products', navLink(), { origin: 'auto' });
    const liveHeader = header('new');
    const liveLink = navLink();
    document.body.appendChild(page(liveHeader));
    document.body.appendChild(page(liveLink));

    render(<Harness />);
    await waitForScan(() => {
      expect(registry.getElement('shell.header.product')?.element).toBe(liveHeader);
      expect(registry.getElement('shell.nav.link-products')?.element).toBe(liveLink);
      expect(registry.getElement('shell.nav.link-products-1')).toBeUndefined();
    });
  });

  it("T5b a disconnected useUIElement registration is its component's to remove: never replaced", async () => {
    const detached = header('hook');
    registry.registerElement('shell.header.product', detached, { origin: 'hook' });
    document.body.appendChild(page(header('live')));
    render(<Harness />);
    // Stays put: the detached hook row is never replaced.
    await flush();
    expect(registry.getElement('shell.header.product')?.element).toBe(detached);
  });

  it('T6 real duplicates: two connected semantic nodes keep one row on the first', async () => {
    const first = header('A');
    const second = header('B');
    document.body.appendChild(first);
    document.body.appendChild(second);
    render(<Harness />);
    await waitForScan(() =>
      expect(registry.getElement('shell.header.product')?.element).toBe(first)
    );
    // Stays put: the second node still has no row once the passes have run.
    await flush();
    expect(registry.getAllElements().filter((e) => e.element === second)).toHaveLength(0);
  });

  it('T6b real duplicates: a different interactive node keeps its number when the first leaves', async () => {
    const list = document.createElement('ul');
    const rowA = navLink('Alpha');
    const rowB = navLink('Beta');
    list.append(rowA, rowB);
    document.body.appendChild(list);
    render(<Harness />);
    await waitForScan(() => {
      expect(registry.getElement('shell.nav.link-products')?.element).toBe(rowA);
      expect(registry.getElement('shell.nav.link-products-1')?.element).toBe(rowB);
    });

    rowA.remove();
    await waitForScan(() => expect(registry.getElement('shell.nav.link-products')).toBeUndefined());
    // Beta is not Alpha re-rendered: its id does not change under a consumer.
    // Stays put: Beta keeps its number once the passes have run.
    await flush();
    expect(registry.getElement('shell.nav.link-products-1')?.element).toBe(rowB);
    expect(registry.getElement('shell.nav.link-products')).toBeUndefined();
  });

  it('T3c preserveIdAcrossRemount: the numbered nav link still moves to the plain id', async () => {
    registry = new UIBridgeRegistry({ preserveIdAcrossRemount: true });
    mockBridge = makeUIBridgeContextValue({ registry });
    const oldPage = page(navLink());
    document.body.appendChild(oldPage);
    render(<Harness />);
    await waitForScan(() =>
      expect(registry.getElement('shell.nav.link-products')?.element).toBe(
        oldPage.firstElementChild
      )
    );
    const incoming = navLink();
    document.body.appendChild(page(incoming));
    await waitForScan(() =>
      expect(registry.getElement('shell.nav.link-products-1')?.element).toBe(incoming)
    );
    oldPage.remove();
    await waitForScan(() => {
      expect(registry.getElement('shell.nav.link-products')?.element).toBe(incoming);
      expect(registry.getElement('shell.nav.link-products-1')).toBeUndefined();
      expect(incoming.getAttribute('data-ui-bridge-id')).toBe('shell.nav.link-products');
    });
  });

  it("T3d preserveIdAcrossRemount: after a move, the next page's copy of the link gets the plain id, not the old number", async () => {
    // Browser-like layout: a detached node has a zero rect, so its fingerprint
    // differs from the mounted one.
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement
    ) {
      return this.isConnected ? new DOMRect(300, 300, 100, 20) : new DOMRect(0, 0, 0, 0);
    });
    registry = new UIBridgeRegistry({ preserveIdAcrossRemount: true });
    mockBridge = makeUIBridgeContextValue({ registry });
    const firstPage = page(navLink());
    document.body.appendChild(firstPage);
    render(<Harness />);
    await waitForScan(() =>
      expect(registry.getElement('shell.nav.link-products')?.element).toBe(
        firstPage.firstElementChild
      )
    );
    const secondPage = page(navLink());
    document.body.appendChild(secondPage);
    await waitForScan(() =>
      expect(registry.getElement('shell.nav.link-products-1')?.element).toBe(
        secondPage.firstElementChild
      )
    );
    firstPage.remove();
    await waitForScan(() =>
      expect(registry.getElement('shell.nav.link-products')?.element).toBe(
        secondPage.firstElementChild
      )
    );

    // A second navigation with no overlap: the base id is free.
    secondPage.remove();
    await waitForScan(() => expect(registry.getElement('shell.nav.link-products')).toBeUndefined());
    const third = navLink();
    document.body.appendChild(page(third));
    await waitForScan(() => {
      expect(registry.getElement('shell.nav.link-products')?.element).toBe(third);
      expect(third.getAttribute('data-ui-bridge-id')).toBe('shell.nav.link-products');
    });
  });

  it('T3e an exit-animation swap inside one container: the incoming sibling still takes the plain id', async () => {
    const container = document.createElement('div');
    const outgoing = navLink();
    container.appendChild(outgoing);
    document.body.appendChild(container);
    render(<Harness />);
    await waitForScan(() =>
      expect(registry.getElement('shell.nav.link-products')?.element).toBe(outgoing)
    );
    // The incoming node renders beside the outgoing one, in a later flush.
    const incoming = navLink();
    container.appendChild(incoming);
    await waitForScan(() =>
      expect(registry.getElement('shell.nav.link-products-1')?.element).toBe(incoming)
    );
    outgoing.remove();
    await waitForScan(() =>
      expect(registry.getElement('shell.nav.link-products')?.element).toBe(incoming)
    );
  });

  it('T6c direct siblings rendered together with the same name and id are duplicates: the second keeps its number', async () => {
    const list = document.createElement('div');
    const first = navLink('Edit');
    const second = navLink('Edit');
    list.append(first, second);
    document.body.appendChild(list);
    render(<Harness />);
    await waitForScan(() =>
      expect(registry.getElement('shell.nav.link-products-1')?.element).toBe(second)
    );
    first.remove();
    // Stays put: the second keeps its number once the removal's passes have run.
    await flush();
    expect(registry.getElement('shell.nav.link-products-1')?.element).toBe(second);
  });

  it('T6d non-siblings that read the same in every respect are indistinguishable: the second takes the plain id', async () => {
    const rowA = page(navLink('Edit'));
    const rowB = page(navLink('Edit'));
    document.body.append(rowA, rowB);
    render(<Harness />);
    const second = rowB.firstElementChild as HTMLElement;
    await waitForScan(() =>
      expect(registry.getElement('shell.nav.link-products-1')?.element).toBe(second)
    );
    rowA.remove();
    // Pinned on purpose: the fingerprint carries no sibling index.
    await waitForScan(() =>
      expect(registry.getElement('shell.nav.link-products')?.element).toBe(second)
    );
  });

  it('a stamped waiter that became excluded is not registered when the id frees', async () => {
    const holder = navLink();
    const holderPage = page(holder);
    document.body.appendChild(holderPage);
    registry.registerElement('shell.nav.link-products', holder, { origin: 'auto' });
    const live = navLink();
    live.setAttribute('data-ui-bridge-id', 'shell.nav.link-products');
    document.body.appendChild(page(live));
    render(<Harness />);
    // No observable: the stamped node waits while the holder holds the id.
    await flush();
    live.setAttribute('data-bridge-invisible', 'true');
    holderPage.remove();
    registry.unregisterElement('shell.nav.link-products', undefined, holder);
    document.body.appendChild(document.createElement('span'));
    // Stays put: the excluded waiter is still not registered once the passes have run.
    await flush();
    expect(registry.getElement('shell.nav.link-products')).toBeUndefined();
  });

  it('a hidden holder keeps its id from a card that became data-bridge-invisible', async () => {
    const holder = header('Old');
    const holderPage = page(holder);
    document.body.appendChild(holderPage);
    registry.registerElement('shell.header.product', holder, { origin: 'auto' });
    const live = header('New');
    document.body.appendChild(page(live));
    render(<Harness />);
    // No observable: the card waits while the holder holds the id.
    await flush();
    live.setAttribute('data-bridge-invisible', 'true');
    const released = vi.spyOn(registry, 'unregisterElement');
    // How React hides a cached route.
    holderPage.style.setProperty('display', 'none', 'important');
    // A new control makes a pass run, which offers the awaited ids.
    const other = document.createElement('button');
    other.setAttribute('data-ui-bridge-test-id', 'shell.other');
    document.body.appendChild(other);
    await waitForScan(() => expect(registry.getElement('shell.other')).toBeDefined());
    // The holder is never released, not even to be handed the id back.
    expect(released).not.toHaveBeenCalled();
    expect(registry.getElement('shell.header.product')?.element).toBe(holder);
  });

  it('T6e an identical sibling appended in a later flush is indistinguishable from a swap: it takes the plain id', async () => {
    const list = document.createElement('div');
    const first = navLink('Edit');
    list.appendChild(first);
    document.body.appendChild(list);
    render(<Harness />);
    await waitForScan(() =>
      expect(registry.getElement('shell.nav.link-products')?.element).toBe(first)
    );
    const appended = navLink('Edit');
    list.appendChild(appended);
    await waitForScan(() =>
      expect(registry.getElement('shell.nav.link-products-1')?.element).toBe(appended)
    );
    first.remove();
    // Pinned on purpose: same label, same id, later flush reads as T3e's swap.
    await waitForScan(() =>
      expect(registry.getElement('shell.nav.link-products')?.element).toBe(appended)
    );
  });

  it('T7 a numbered stamp the hook wrote takes its base id back after a route-change reset', async () => {
    const outgoing = navLink();
    const oldPage = page(outgoing);
    document.body.appendChild(oldPage);
    render(<Harness />);
    await waitForScan(() =>
      expect(registry.getElement('shell.nav.link-products')?.element).toBe(outgoing)
    );
    const incoming = navLink();
    document.body.appendChild(page(incoming));
    await waitForScan(() =>
      expect(incoming.getAttribute('data-ui-bridge-id')).toBe('shell.nav.link-products-1')
    );

    // The outgoing page leaves with the observer blind to it, then a reset.
    oldPage.remove();
    window.dispatchEvent(new Event('ui-bridge-route-change'));
    await waitForScan(() => {
      expect(registry.getElement('shell.nav.link-products')?.element).toBe(incoming);
      expect(registry.getElement('shell.nav.link-products-1')).toBeUndefined();
      expect(incoming.getAttribute('data-ui-bridge-id')).toBe('shell.nav.link-products');
    });
  });

  it('a waiter that leaves the page is not offered the id later', async () => {
    const holder = header('A');
    const holderPage = page(holder);
    document.body.appendChild(holderPage);
    render(<Harness />);
    await waitForScan(() =>
      expect(registry.getElement('shell.header.product')?.element).toBe(holder)
    );
    const waiterPage = page(header('B'));
    document.body.appendChild(waiterPage);
    // Stays put: the waiter waits while the holder holds the id.
    await flush();

    waiterPage.remove();
    // No observable: the waiter's removal is handled before the holder leaves.
    await flush();
    holderPage.remove();
    await waitForScan(() => expect(registry.getElement('shell.header.product')).toBeUndefined());
    // Stays put: the departed waiter is not offered the freed id.
    await flush();
    expect(registry.getElement('shell.header.product')).toBeUndefined();
  });

  it('preserveIdAcrossRemount: the semantic row is mapped under the id the registry registered', async () => {
    registry = new UIBridgeRegistry({ preserveIdAcrossRemount: true });
    mockBridge = makeUIBridgeContextValue({ registry });
    const outgoing = header('Products');
    const oldPage = page(outgoing);
    document.body.appendChild(oldPage);
    render(<Harness />);
    await waitForScan(() =>
      expect(registry.getElement('shell.header.product')?.element).toBe(outgoing)
    );
    const incoming = header('Products');
    document.body.appendChild(page(incoming));
    // Stays put: the incoming header waits while the outgoing one holds the id.
    await flush();
    oldPage.remove();
    await waitForScan(() =>
      expect(registry.getAllElements().find((e) => e.element === incoming)).toBeDefined()
    );
    // Leaving the page unregisters whatever id the row was registered under.
    incoming.parentElement!.remove();
    await waitForScan(() =>
      expect(registry.getAllElements().find((e) => e.element === incoming)).toBeUndefined()
    );
  });
});

describe('registerContentInRegistry: a detached scanner holder does not number the live node', () => {
  it('takes over the id of a disconnected auto registration', () => {
    const registry = new UIBridgeRegistry();
    const stale = document.createElement('h2');
    stale.textContent = 'Featured';
    const live = document.createElement('h2');
    live.textContent = 'Featured';
    // Register the stale node while it is mounted, then detach it; the live
    // node mounts in its place, so both derive the same id.
    document.body.appendChild(stale);
    const staleId = registerContentInRegistry(registry, stale)!;
    stale.remove();
    document.body.appendChild(live);

    const liveId = registerContentInRegistry(registry, live);
    expect(liveId).toBe(staleId);
    expect(registry.getElement(liveId!)?.element).toBe(live);
    expect(registry.getAllElements().some((e) => e.element === stale)).toBe(false);
    expect(staleId).toBeTruthy();
    document.body.innerHTML = '';
  });
});
