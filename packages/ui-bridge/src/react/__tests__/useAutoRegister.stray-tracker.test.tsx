/**
 * ARMING — plan 2026-12-04-ui-bridge-forget-only-removal-leaves-a-stray-bbox-tracker-and-two-test-files-unhealthy, Item 1.
 *
 * Every path that makes `useAutoRegister` forget a node stops the bbox
 * tracker it started for that node, whoever holds the node's id by then; the
 * row is still unregistered only when the hook owns it. The forget-only
 * branches — the id another registrar took — used to leave the scanner's lazy
 * tracker running, and that tracker wrote the node's rect onto the new
 * holder's row while the node was connected, then `undefined` once it left.
 * The new holder here is a seeder-style row (the injected seeder registers
 * `origin: 'auto'` rows and starts no tracker).
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { useLayoutEffect } from 'react';
import { render, cleanup, act } from '@testing-library/react';
import { UIBridgeRegistry } from '../../core/registry';
import { useAutoRegister } from '../useAutoRegister';
import { useUIElement } from '../useUIElement';
import type { UIBridgeContextValue } from '../UIBridgeProvider';
import { makeUIBridgeContextValue } from '../__fixtures__/bridge-context';
import { waitForScan } from './scan-wait';

let mockBridge: UIBridgeContextValue | null = null;
vi.mock('../UIBridgeProvider', () => ({
  useUIBridgeOptional: () => mockBridge,
}));

// Every bbox tracker started, with a spy on the untracker it returned. The real
// tracker still runs: the wrapper only records.
const trackedBboxes = vi.hoisted(
  () =>
    [] as Array<{
      id: string;
      element: HTMLElement | SVGElement;
      untrack: ReturnType<typeof vi.fn>;
    }>
);
vi.mock('../bbox-tracker', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../bbox-tracker')>();
  return {
    ...actual,
    trackElementBbox: (...args: Parameters<typeof actual.trackElementBbox>) => {
      const untrack = vi.fn(actual.trackElementBbox(...args));
      trackedBboxes.push({ id: args[1], element: args[2], untrack });
      return untrack;
    },
  };
});

/** The untracker of the lazy tracker the scanner started for `element` under `id`. */
const scannerUntrackerOf = (id: string, element: HTMLElement) => {
  const entry = trackedBboxes.find((t) => t.id === id && t.element === element);
  if (!entry) throw new Error(`no bbox tracker started for ${id}`);
  return entry.untrack;
};

/**
 * Every ResizeObserver a bbox tracker attached: the node it observes and
 * whether it was disconnected. A tracker disconnects its observer when it
 * stops, so this sees a stop the untracker spy alone cannot: the spy says the
 * untracker was called, not that the call stopped anything.
 */
const resizeObservers: Array<{ target: Element | null; disconnected: boolean }> = [];
class FakeResizeObserver {
  private readonly record = { target: null as Element | null, disconnected: false };

  constructor() {
    resizeObservers.push(this.record);
  }

  observe(target: Element): void {
    this.record.target = target;
  }

  unobserve(): void {}

  disconnect(): void {
    this.record.disconnected = true;
  }
}

/** Every tracker started on `element` has stopped. */
const expectTrackerStopped = (element: HTMLElement) => {
  const observers = resizeObservers.filter((o) => o.target === element);
  expect(observers.length).toBeGreaterThan(0);
  expect(observers.every((o) => o.disconnected)).toBe(true);
};

const EXCLUDE_EXCLUDED: string[] = ['.excluded'];

function AutoHarness() {
  useAutoRegister({
    enabled: true,
    debounceMs: 0,
    includeHidden: true,
    excludeSelectors: EXCLUDE_EXCLUDED,
    // A new object every render re-runs the hook's effect (its cleanup, then a
    // scan): the inline-option shape the effect cleanup's prune exists for.
    contentDiscovery: { enabled: false, contentDebounceMs: 0 },
    mediaDiscovery: { enabled: false },
  });
  return null;
}

/** A `useUIElement` registered onto a node the scanner already registered. */
function AdoptWithUIElement({ node, id }: { node: HTMLElement; id: string }) {
  const { ref } = useUIElement({ id, type: 'button', label: 'Dev label' });
  useLayoutEffect(() => {
    ref(node);
  }, [ref, node]);
  return null;
}

/** The scanner, and (with `adopt`) a `useUIElement` registered onto `adopt.node`. */
function App({ adopt }: { adopt?: { node: HTMLElement; id: string } }) {
  return (
    <>
      <AutoHarness />
      {adopt && <AdoptWithUIElement node={adopt.node} id={adopt.id} />}
    </>
  );
}

/**
 * Past both debounces (0 ms) and the observer's microtask, with headroom. Only a
 * STAYS-PUT check settles on it (see `./scan-wait`); a positive one polls with
 * `waitForScan`.
 */
const flush = () => act(() => new Promise<void>((r) => setTimeout(r, 150)));

const routeChange = () => window.dispatchEvent(new Event('ui-bridge-route-change'));

const SENTINEL = { x: 900, y: 900, width: 9, height: 9 };
const E_RECT = new DOMRect(10, 20, 50, 30);

describe('useAutoRegister: a forgotten node leaves no bbox tracker writing another row', () => {
  let registry: UIBridgeRegistry;
  let node: HTMLElement;
  let holder: HTMLDivElement;
  let control: HTMLButtonElement;
  const rects = new Map<Element, DOMRect>();
  let frame = 0;

  /**
   * Fire a scroll and wait until the frame it schedules has measured the
   * control row (a scanner row that keeps its id). Every tracker of the
   * registry is measured in that one pass, so once the control moved, the
   * forgotten node's tracker has had its chance to write too.
   */
  const measureFrame = async () => {
    frame += 1;
    rects.set(control, new DOMRect(frame, 0, 10, 10));
    window.dispatchEvent(new Event('scroll'));
    await waitForScan(() => expect(registry.getElement('page.ctl')?.bbox?.x).toBe(frame));
  };

  /** Mount the scanner over `node` and the control, and wait for both rows. */
  const mount = async (id: string) => {
    const view = render(<App />);
    await waitForScan(() => {
      expect(registry.getElement(id)?.element).toBe(node);
      expect(registry.getElement('page.ctl')?.element).toBe(control);
    });
    expect(registry.getElement(id)?.bbox).toEqual({ x: 10, y: 20, width: 50, height: 30 });
    return view;
  };

  /** A seeder-style registration takes `id` on another node. */
  const takeId = (id: string) => {
    registry.registerElement(id, holder, { origin: 'auto' });
    registry.updateElementBbox(id, SENTINEL, true);
  };

  const expectHolderUntouched = (id: string) => {
    const row = registry.getElement(id);
    expect(row?.element).toBe(holder);
    expect(row?.bbox).toEqual(SENTINEL);
    expect(row?.visible).toBe(true);
  };

  const interactiveNode = () => {
    const b = document.createElement('button');
    b.setAttribute('data-ui-bridge-test-id', 'page.e');
    b.textContent = 'Edit';
    return b;
  };

  const semanticNode = () => {
    const d = document.createElement('div');
    d.setAttribute('data-ui-bridge-content', 'card.e');
    d.textContent = 'Card body';
    return d;
  };

  const setup = (make: () => HTMLElement) => {
    node = make();
    holder = document.createElement('div');
    control = document.createElement('button');
    control.setAttribute('data-ui-bridge-test-id', 'page.ctl');
    control.textContent = 'Control';
    document.body.append(node, holder, control);
    rects.set(node, E_RECT);
    rects.set(holder, new DOMRect(300, 300, 40, 40));
  };

  beforeEach(() => {
    // jsdom has no IntersectionObserver, so the lazy trackers run eagerly,
    // each with its own ResizeObserver.
    vi.stubGlobal('IntersectionObserver', undefined);
    vi.stubGlobal('ResizeObserver', FakeResizeObserver);
    resizeObservers.length = 0;
    registry = new UIBridgeRegistry();
    mockBridge = makeUIBridgeContextValue({ registry });
    trackedBboxes.length = 0;
    window.history.replaceState(null, '', '/');
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement
    ) {
      return rects.get(this) ?? new DOMRect(0, 0, 0, 0);
    });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    mockBridge = null;
    rects.clear();
    document.body.innerHTML = '';
    window.history.replaceState(null, '', '/');
  });

  it('the removal handler: an interactive node whose id was taken', async () => {
    setup(interactiveNode);
    await mount('page.e');
    takeId('page.e');

    // While the node is still connected.
    await measureFrame();
    expectHolderUntouched('page.e');

    node.remove();
    await waitForScan(() => expect(scannerUntrackerOf('page.e', node)).toHaveBeenCalled());
    expectTrackerStopped(node);
    await measureFrame();
    expectHolderUntouched('page.e');
  });

  it('the removal handler: a data-ui-bridge-content node whose id was taken', async () => {
    setup(semanticNode);
    await mount('card.e');
    takeId('card.e');

    await measureFrame();
    expectHolderUntouched('card.e');

    node.remove();
    await waitForScan(() => expect(scannerUntrackerOf('card.e', node)).toHaveBeenCalled());
    expectTrackerStopped(node);
    await measureFrame();
    expectHolderUntouched('card.e');
  });

  it("scanAndRegister's prune: a scan before the observer flushes", async () => {
    setup(interactiveNode);
    await mount('page.e');
    takeId('page.e');

    // Detach and scan in one task: the scan's prune sees the node disconnected
    // before the observer's callback runs, so the prune is what forgets it.
    node.remove();
    void registry.requestDiscoveryRescan();
    expect(scannerUntrackerOf('page.e', node)).toHaveBeenCalled();
    expectTrackerStopped(node);
    await measureFrame();
    expectHolderUntouched('page.e');
  });

  it("the effect cleanup: a re-run effect forgets a detached node's tracker", async () => {
    setup(interactiveNode);
    const view = await mount('page.e');
    takeId('page.e');

    // Detach and re-render in one act: the effect's cleanup runs before the
    // observer's callback does.
    act(() => {
      node.remove();
      view.rerender(<App />);
    });
    expect(scannerUntrackerOf('page.e', node)).toHaveBeenCalled();
    expectTrackerStopped(node);
    await measureFrame();
    expectHolderUntouched('page.e');
  });

  it('the route-change reset: the sweep forgets a connected node whose id was taken', async () => {
    setup(interactiveNode);
    await mount('page.e');
    takeId('page.e');

    routeChange();
    expect(scannerUntrackerOf('page.e', node)).toHaveBeenCalled();
    expectTrackerStopped(node);
    // The node is still connected: its rect must not land on the holder's row.
    expect(node.isConnected).toBe(true);
    await measureFrame();
    expectHolderUntouched('page.e');

    node.remove();
    await measureFrame();
    expectHolderUntouched('page.e');
  });

  it('a useUIElement on the same node keeps measuring after the scanner forgets the node', async () => {
    setup(interactiveNode);
    const view = await mount('page.e');

    // A developer registration takes the row on this same node and starts its
    // own (eager) tracker, replacing the scanner's under the id.
    view.rerender(<App adopt={{ node, id: 'page.e' }} />);
    await waitForScan(() => expect(registry.getElement('page.e')?.origin).toBe('hook'));

    // A fresh scan would no longer register the node: the route-change sweep
    // forgets it, calling the scanner's untracker.
    node.classList.add('excluded');
    routeChange();
    expect(scannerUntrackerOf('page.e', node)).toHaveBeenCalled();
    // Stays put: the developer's row must still be there once the debounced
    // passes the reset and the class change queued have run.
    await flush();
    expect(registry.getElement('page.e')?.element).toBe(node);
    expect(registry.getElement('page.e')?.origin).toBe('hook');

    // The hook's tracker still measures the node.
    rects.set(node, new DOMRect(70, 80, 50, 30));
    await measureFrame();
    expect(registry.getElement('page.e')?.bbox).toEqual({ x: 70, y: 80, width: 50, height: 30 });
  });
});
