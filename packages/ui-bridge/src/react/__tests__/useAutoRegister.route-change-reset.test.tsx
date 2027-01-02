/**
 * A client route change (or an auth-complete) re-evaluates only what
 * `useAutoRegister` itself registered (plan
 * 2026-12-04-ui-bridge-route-change-reset-drops-useuielement-registrations).
 *
 * The reset used to call `registry.clear()`, which on every client navigation
 * dropped every `useUIElement` registration (a `div` never came back, a button
 * came back as a scraped `auto` row), every component, state and seeded row
 * another registrar owned, and every `registry.on` subscription, while emitting
 * no `element:unregistered` for the page that left. Now the reset releases this
 * hook's own rows that a fresh scan would no longer register (origin-guarded),
 * keeps the ones it would, and rescans.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, cleanup } from '@testing-library/react';
import { UIBridgeRegistry } from '../../core/registry';
import type { BridgeEvent, CustomAction } from '../../core/types';
import { useAutoRegister } from '../useAutoRegister';
import { useUIElement } from '../useUIElement';
import type { MediaDiscoveryOptions } from '../media-discovery';
import type { UIBridgeContextValue } from '../UIBridgeProvider';
import { makeUIBridgeContextValue } from '../__fixtures__/bridge-context';
import { makeImage, stubBox } from './media-fixture';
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

/** The untracker of the tracker this hook started for `element` under `id`. */
const untrackerOf = (id: string, element: HTMLElement) => {
  const entry = trackedBboxes.find((t) => t.id === id && t.element === element);
  if (!entry) throw new Error(`no bbox tracker started for ${id}`);
  return entry.untrack;
};

const onRegister = vi.fn();
const onUnregister = vi.fn();

const NO_SELECTORS: string[] = [];
const EXCLUDE_EXCLUDED: string[] = ['.excluded'];

const MEDIA_OFF: MediaDiscoveryOptions = { enabled: false };
const MEDIA_WITH_BACKGROUNDS: MediaDiscoveryOptions = {
  enabled: true,
  mediaDebounceMs: 0,
  includeBackgroundImages: true,
};

function AutoHarness({
  includeHidden = false,
  contentEnabled = false,
  excludeSelectors = NO_SELECTORS,
  media = MEDIA_OFF,
  root = null,
}: {
  includeHidden?: boolean;
  contentEnabled?: boolean;
  excludeSelectors?: string[];
  media?: MediaDiscoveryOptions;
  root?: HTMLElement | null;
}) {
  useAutoRegister({
    enabled: true,
    root,
    debounceMs: 0,
    includeHidden,
    excludeSelectors,
    contentDiscovery: { enabled: contentEnabled, contentDebounceMs: 0 },
    mediaDiscovery: media,
    onRegister,
    onUnregister,
  });
  return null;
}

function DevRegion() {
  const { ref } = useUIElement({ id: 'shell.status', type: 'custom', label: 'Status region' });
  return (
    <div ref={ref} data-testid="dev-region">
      All systems normal
    </div>
  );
}

const SAVE_ACTIONS: Record<string, CustomAction> = {
  saveDraft: { id: 'saveDraft', label: 'Save draft', handler: () => undefined },
};

function DevButton() {
  const { ref } = useUIElement({
    id: 'editor.save',
    type: 'button',
    label: 'Dev label',
    customActions: SAVE_ACTIONS,
  });
  return (
    <button ref={ref} data-testid="dev-button">
      Save
    </button>
  );
}

/**
 * Past both debounces (0 ms) and the observer's microtask, with headroom for a
 * loaded runner. Only a STAYS-PUT check settles on it, or a step with no
 * observable of its own: a check that a registration (or a release) DID happen
 * waits for it with `waitForScan` (the family's rule and timeout,
 * `./scan-wait`), so the wait is never the thing being tested.
 */
const flush = () => new Promise((r) => setTimeout(r, 150));

const routeChange = () => window.dispatchEvent(new Event('ui-bridge-route-change'));

const link = (testId: string, text: string) => {
  const a = document.createElement('a');
  a.setAttribute('href', `/${testId}`);
  a.setAttribute('data-ui-bridge-test-id', testId);
  a.textContent = text;
  return a;
};

const button = (testId: string, text: string) => {
  const b = document.createElement('button');
  b.setAttribute('data-ui-bridge-test-id', testId);
  b.textContent = text;
  return b;
};

const ids = (spy: ReturnType<typeof vi.fn>) =>
  spy.mock.calls.map(([event]) => (event as BridgeEvent<{ id: string }>).data.id);

describe('useAutoRegister: a route-change reset re-evaluates only its own rows', () => {
  let registry: UIBridgeRegistry;

  /** Swap in a registry built with `options`, before anything renders. */
  const swapRegistry = (options: ConstructorParameters<typeof UIBridgeRegistry>[0]) => {
    registry = new UIBridgeRegistry(options);
    mockBridge = makeUIBridgeContextValue({ registry });
  };

  const contentRowsOf = (element: HTMLElement) =>
    registry.getAllElements().filter((e) => e.element === element);

  beforeEach(() => {
    registry = new UIBridgeRegistry();
    mockBridge = makeUIBridgeContextValue({ registry });
    trackedBboxes.length = 0;
    window.history.replaceState(null, '', '/');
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
    window.history.replaceState(null, '', '/');
  });

  it('R1 a useUIElement on a div survives the route change with its developer fields', async () => {
    const view = render(
      <>
        <AutoHarness />
        <DevRegion />
      </>
    );
    const node = view.getByTestId('dev-region');
    await waitForScan(() => expect(registry.getElement('shell.status')?.element).toBe(node));
    // The scanner's own record of the row has no observable, so its pass gets the flush.
    await flush();

    routeChange();
    // Stays put: the developer's row and fields survive the reset's pass.
    await flush();

    const entry = registry.getElement('shell.status');
    expect(entry).toBeDefined();
    expect(entry?.element).toBe(node);
    expect(entry?.origin).toBe('hook');
    expect(entry?.type).toBe('custom');
    expect(entry?.label).toBe('Status region');
  });

  it('R2 a useUIElement button keeps origin, label and customActions with no re-render', async () => {
    const view = render(
      <>
        <AutoHarness />
        <DevButton />
      </>
    );
    const node = view.getByTestId('dev-button');
    await waitForScan(() => expect(registry.getElement('editor.save')?.origin).toBe('hook'));
    // The scanner's own record of the row has no observable, so its pass gets the flush.
    await flush();

    routeChange();
    // Stays put: the developer's row and fields survive the reset's pass.
    await flush();

    const entry = registry.getElement('editor.save');
    expect(entry?.element).toBe(node);
    expect(entry?.origin).toBe('hook');
    expect(entry?.label).toBe('Dev label');
    expect(entry?.customActions?.saveDraft).toBeDefined();
  });

  it('R3 a registry.on listener added before the route change still hears later registrations', async () => {
    document.body.appendChild(button('page.first', 'First'));
    render(<AutoHarness />);
    await waitForScan(() => expect(registry.getElement('page.first')).toBeDefined());
    const spy = vi.fn();
    registry.on('element:registered', spy);

    routeChange();
    // No observable (stays put): the reset's own rescan runs before the spy is cleared.
    await flush();
    spy.mockClear();

    document.body.appendChild(button('page.appended', 'Appended'));

    await waitForScan(() => expect(registry.getElement('page.appended')).toBeDefined());
    expect(ids(spy)).toContain('page.appended');
  });

  it('R4 the outgoing page removed in the same task as the route change is reported as unregistered', async () => {
    const oldPage = document.createElement('main');
    oldPage.appendChild(link('out.a', 'Alpha'));
    oldPage.appendChild(link('out.b', 'Beta'));
    const card = document.createElement('div');
    card.setAttribute('data-ui-bridge-content', 'out.card');
    card.textContent = 'Card';
    oldPage.appendChild(card);
    document.body.appendChild(oldPage);
    render(<AutoHarness />);
    await waitForScan(() => {
      expect(registry.getElement('out.a')).toBeDefined();
      expect(registry.getElement('out.card')).toBeDefined();
    });
    const spy = vi.fn();
    registry.on('element:unregistered', spy);

    // The page leaves in the same task as the route change, so the observer's
    // removal handler never runs first: the reset's own pass (or the scan's
    // prune) must emit the events, to a listener that is still subscribed.
    oldPage.remove();
    routeChange();
    // The reset's sweep releases synchronously inside routeChange(), so these
    // hold at once; a wait here would pass before any rescan ran.
    expect(ids(spy)).toEqual(expect.arrayContaining(['out.a', 'out.b', 'out.card']));
    expect(registry.getElement('out.a')).toBeUndefined();
    expect(registry.getElement('out.b')).toBeUndefined();
    expect(registry.getElement('out.card')).toBeUndefined();
  });

  it('R5 a connected shell link keeps its id and is not re-reported', async () => {
    const shell = document.createElement('nav');
    const navLink = link('shell.nav.link-products', 'Products');
    shell.appendChild(navLink);
    document.body.appendChild(shell);
    render(<AutoHarness />);
    await waitForScan(() =>
      expect(registry.getElement('shell.nav.link-products')?.element).toBe(navLink)
    );

    routeChange();
    // Stays put: the kept link is neither released nor re-reported by the reset's pass.
    await flush();

    expect(registry.getElement('shell.nav.link-products')?.element).toBe(navLink);
    // A kept row keeps its bbox tracker.
    expect(untrackerOf('shell.nav.link-products', navLink)).not.toHaveBeenCalled();
    const registeredAs = onRegister.mock.calls.filter(([id]) => id === 'shell.nav.link-products');
    expect(registeredAs).toHaveLength(1);
    expect(onUnregister).not.toHaveBeenCalledWith('shell.nav.link-products');
  });

  it("R6 another registrar's auto row, a component and a state survive the route change", async () => {
    const seededNode = document.createElement('div');
    seededNode.textContent = 'Seeded';
    document.body.appendChild(seededNode);
    render(<AutoHarness />);
    // No observable: the first scan registers nothing here, and runs before the other registrar's rows arrive.
    await flush();
    registry.registerElement('seeded', seededNode, { origin: 'auto' });
    registry.registerComponent('comp.cart', { name: 'Cart' });
    registry.registerState({ id: 'state.checkout', name: 'Checkout', elements: [] });

    routeChange();
    // Stays put: the other registrar's rows survive the reset's pass.
    await flush();

    expect(registry.getElement('seeded')?.element).toBe(seededNode);
    expect(registry.getComponent('comp.cart')).toBeDefined();
    expect(registry.getState('state.checkout')).toBeDefined();
  });

  it('R7 a useUIElement button that went hidden is not unregistered by the reset', async () => {
    const view = render(
      <>
        <AutoHarness />
        <DevButton />
      </>
    );
    const node = view.getByTestId('dev-button');
    await waitForScan(() => expect(registry.getElement('editor.save')?.origin).toBe('hook'));
    // The scanner's own record of the row has no observable, so its pass gets the flush.
    await flush();
    node.style.display = 'none';
    // No observable: the style change's pass runs before the reset.
    await flush();

    routeChange();
    // Stays put: the hidden developer row survives the reset's pass.
    await flush();

    const entry = registry.getElement('editor.save');
    expect(entry?.element).toBe(node);
    expect(entry?.origin).toBe('hook');
    expect(entry?.label).toBe('Dev label');
  });

  it('R9 a row this hook registered that is still connected but now hidden or excluded is released', async () => {
    const hidden = button('page.hidden', 'Hidden later');
    const wrapper = document.createElement('section');
    const excluded = button('page.excluded', 'Excluded later');
    wrapper.appendChild(excluded);
    const classed = button('page.classed', 'Classed later');
    document.body.append(hidden, wrapper, classed);
    render(<AutoHarness excludeSelectors={EXCLUDE_EXCLUDED} />);
    await waitForScan(() => {
      expect(registry.getElement('page.hidden')?.element).toBe(hidden);
      expect(registry.getElement('page.excluded')?.element).toBe(excluded);
      expect(registry.getElement('page.classed')?.element).toBe(classed);
    });

    hidden.style.display = 'none';
    wrapper.setAttribute('data-bridge-invisible', 'true');
    classed.classList.add('excluded');
    // No observable: the changes' passes run before the reset (nothing is released yet).
    await flush();

    routeChange();
    // The reset's sweep (revalidateOwnRows) releases synchronously inside
    // routeChange(), so the release is asserted at once, not waited for.
    expect(registry.getElement('page.hidden')).toBeUndefined();
    expect(registry.getElement('page.excluded')).toBeUndefined();
    expect(registry.getElement('page.classed')).toBeUndefined();
    // Released rows are reported and their trackers stopped.
    expect(onUnregister).toHaveBeenCalledWith('page.hidden');
    expect(onUnregister).toHaveBeenCalledWith('page.excluded');
    expect(onUnregister).toHaveBeenCalledWith('page.classed');
    expect(untrackerOf('page.hidden', hidden)).toHaveBeenCalled();
    expect(untrackerOf('page.excluded', excluded)).toHaveBeenCalled();
    expect(untrackerOf('page.classed', classed)).toHaveBeenCalled();
    // Stays put: the reset's own rescan does not register the released rows again.
    await flush();
    expect(registry.getElement('page.hidden')).toBeUndefined();
    expect(registry.getElement('page.excluded')).toBeUndefined();
    expect(registry.getElement('page.classed')).toBeUndefined();
  });

  it('a semantic card that became data-bridge-invisible is released by the reset', async () => {
    const card = document.createElement('div');
    card.setAttribute('data-ui-bridge-content', 'page.card');
    card.textContent = 'Card';
    document.body.appendChild(card);
    render(<AutoHarness />);
    await waitForScan(() => expect(registry.getElement('page.card')?.element).toBe(card));

    card.setAttribute('data-bridge-invisible', 'true');
    routeChange();
    expect(registry.getElement('page.card')).toBeUndefined();
  });

  it('R10 a heading re-texted in place is re-registered under its current id', async () => {
    const heading = document.createElement('h1');
    heading.textContent = 'Products';
    document.body.appendChild(heading);
    render(<AutoHarness contentEnabled />);
    await waitForScan(() =>
      expect(registry.getElement('heading-1-products')?.element).toBe(heading)
    );

    heading.textContent = 'Orders';
    routeChange();
    await waitForScan(() => {
      expect(registry.getElement('heading-1-orders')?.element).toBe(heading);
      expect(registry.getElement('heading-1-products')).toBeUndefined();
    });
  });

  it('R11 a semantic content node whose authored id changed is re-registered under it', async () => {
    const card = document.createElement('div');
    card.setAttribute('data-ui-bridge-content', 'a');
    card.textContent = 'Card';
    document.body.appendChild(card);
    render(<AutoHarness />);
    await waitForScan(() => expect(registry.getElement('a')?.element).toBe(card));

    card.setAttribute('data-ui-bridge-content', 'b');
    routeChange();
    await waitForScan(() => {
      expect(registry.getElement('b')?.element).toBe(card);
      expect(registry.getElement('a')).toBeUndefined();
    });
  });

  it('A1 R10 under preserveIdAcrossRemount: the re-texted heading moves, and holds one row', async () => {
    swapRegistry({ preserveIdAcrossRemount: true });
    const heading = document.createElement('h1');
    heading.textContent = 'Products';
    document.body.appendChild(heading);
    render(<AutoHarness contentEnabled />);
    await waitForScan(() =>
      expect(registry.getElement('heading-1-products')?.element).toBe(heading)
    );

    heading.textContent = 'Orders';
    routeChange();
    await waitForScan(() => expect(registry.getElement('heading-1-orders')?.element).toBe(heading));
    routeChange();
    // Stays put: a second reset leaves the heading with its one row.
    await flush();

    expect(registry.getElement('heading-1-orders')?.element).toBe(heading);
    expect(registry.getElement('heading-1-products')).toBeUndefined();
    expect(contentRowsOf(heading).map((e) => e.id)).toEqual(['heading-1-orders']);
  });

  it('A1 R11 under preserveIdAcrossRemount: the semantic node moves to its new id, with no churn after', async () => {
    swapRegistry({ preserveIdAcrossRemount: true });
    const card = document.createElement('div');
    card.setAttribute('data-ui-bridge-content', 'a');
    card.textContent = 'Card';
    document.body.appendChild(card);
    render(<AutoHarness />);
    await waitForScan(() => expect(registry.getElement('a')?.element).toBe(card));

    card.setAttribute('data-ui-bridge-content', 'b');
    routeChange();
    await waitForScan(() => {
      expect(registry.getElement('b')?.element).toBe(card);
      expect(registry.getElement('a')).toBeUndefined();
    });

    const unregistered = vi.fn();
    registry.on('element:unregistered', unregistered);
    routeChange();
    // Stays put: no churn once the second reset's pass has run.
    await flush();

    expect(registry.getElement('b')?.element).toBe(card);
    expect(unregistered).not.toHaveBeenCalled();
  });

  it('A2 a numbered heading takes the base id once its holder has left', async () => {
    const shell = document.createElement('nav');
    const main = document.createElement('main');
    const pageHeading = document.createElement('h2');
    pageHeading.textContent = 'Featured';
    main.appendChild(pageHeading);
    const shellHeading = document.createElement('h2');
    shellHeading.textContent = 'Featured';
    shell.appendChild(shellHeading);
    document.body.append(main, shell);
    render(<AutoHarness contentEnabled />);
    await waitForScan(() => {
      expect(registry.getElement('heading-2-featured')?.element).toBe(pageHeading);
      expect(registry.getElement('heading-2-featured-2')?.element).toBe(shellHeading);
    });

    main.remove();
    routeChange();
    await waitForScan(() => {
      expect(registry.getElement('heading-2-featured')?.element).toBe(shellHeading);
      expect(registry.getElement('heading-2-featured-2')).toBeUndefined();
    });
  });

  it('A2 a heading whose new text derives an id it reads as a numbered form of moves to that base', async () => {
    const heading = document.createElement('h2');
    heading.textContent = 'Step 2';
    document.body.appendChild(heading);
    render(<AutoHarness contentEnabled />);
    await waitForScan(() => expect(registry.getElement('heading-2-step-2')?.element).toBe(heading));

    // `heading-2-step-2` reads as the numbered form `<base>-2` of the new base
    // `heading-2-step`, but nothing holds that base: a fresh scan gives it.
    heading.textContent = 'Step';
    routeChange();
    await waitForScan(() => {
      expect(registry.getElement('heading-2-step')?.element).toBe(heading);
      expect(registry.getElement('heading-2-step-2')).toBeUndefined();
    });
  });

  it('A2 a numbered heading keeps its number while every lower id is still held', async () => {
    const a = document.createElement('h2');
    const b = document.createElement('h2');
    const c = document.createElement('h2');
    for (const h of [a, b, c]) h.textContent = 'Featured';
    document.body.append(a, b, c);
    render(<AutoHarness contentEnabled />);
    await waitForScan(() => expect(registry.getElement('heading-2-featured-3')?.element).toBe(c));

    routeChange();
    // Stays put: every heading keeps its number through the reset's pass.
    await flush();

    expect(registry.getElement('heading-2-featured')?.element).toBe(a);
    expect(registry.getElement('heading-2-featured-2')?.element).toBe(b);
    expect(registry.getElement('heading-2-featured-3')?.element).toBe(c);
    expect(onRegister).not.toHaveBeenCalledWith('heading-2-featured-3', expect.anything());
  });

  it('A2 a numbered heading takes a freed LOWER number, not only a freed base', async () => {
    const a = document.createElement('h2');
    const b = document.createElement('h2');
    const c = document.createElement('h2');
    for (const h of [a, b, c]) h.textContent = 'Featured';
    const wrapB = document.createElement('div');
    wrapB.appendChild(b);
    document.body.append(a, wrapB, c);
    render(<AutoHarness contentEnabled />);
    await waitForScan(() => expect(registry.getElement('heading-2-featured-3')?.element).toBe(c));

    wrapB.remove();
    routeChange();
    await waitForScan(() => {
      expect(registry.getElement('heading-2-featured')?.element).toBe(a);
      expect(registry.getElement('heading-2-featured-2')?.element).toBe(c);
      expect(registry.getElement('heading-2-featured-3')).toBeUndefined();
    });
  });

  it('A2 releasing one row re-checks the rows checked before it (repeat until stable)', async () => {
    const leaving = document.createElement('h2');
    leaving.textContent = 'Featured';
    const leavingWrap = document.createElement('div');
    leavingWrap.appendChild(leaving);
    const numbered = document.createElement('h2');
    numbered.textContent = 'Featured';
    document.body.append(leavingWrap, numbered);
    render(<AutoHarness contentEnabled />);
    await waitForScan(() =>
      expect(registry.getElement('heading-2-featured-2')?.element).toBe(numbered)
    );

    // The base holder leaves and a new node takes the base, so the hook now
    // holds the numbered row BEFORE the base row.
    leavingWrap.remove();
    // The base row has left before the new holder arrives.
    await waitForScan(() => expect(registry.getElement('heading-2-featured')).toBeUndefined());
    const newHolder = document.createElement('h2');
    newHolder.textContent = 'Featured';
    document.body.prepend(newHolder);
    await waitForScan(() =>
      expect(registry.getElement('heading-2-featured')?.element).toBe(newHolder)
    );

    // The base row's id moves; only then is the numbered row's number stale.
    newHolder.textContent = 'Other';
    routeChange();

    await waitForScan(() => {
      expect(registry.getElement('heading-2-featured')?.element).toBe(numbered);
      expect(registry.getElement('heading-2-featured-2')).toBeUndefined();
      expect(registry.getElement('heading-2-other')?.element).toBe(newHolder);
    });
  });

  it("A2 a base held by another registrar's row of a node that left does not keep a heading numbered", async () => {
    const departed = document.createElement('div');
    document.body.appendChild(departed);
    registry.registerElement('heading-2-featured', departed, { origin: 'auto' });
    const heading = document.createElement('h2');
    heading.textContent = 'Featured';
    document.body.appendChild(heading);
    render(<AutoHarness contentEnabled />);
    await waitForScan(() =>
      expect(registry.getElement('heading-2-featured-2')?.element).toBe(heading)
    );

    // Not this hook's row, so nothing here unregisters it when it leaves; the
    // content registration takes such an id over.
    departed.remove();
    routeChange();
    await waitForScan(() => {
      expect(registry.getElement('heading-2-featured')?.element).toBe(heading);
      expect(registry.getElement('heading-2-featured-2')).toBeUndefined();
    });
  });

  it('A3 a useUIElement row keeps the route its component registered it on', async () => {
    window.history.replaceState(null, '', '/products');
    render(
      <>
        <AutoHarness />
        <DevButton />
      </>
    );
    await waitForScan(() => expect(registry.getElement('editor.save')?.route).toBe('/products'));
    // The scanner's own record of the row has no observable, so its pass gets the flush.
    await flush();

    window.history.pushState(null, '', '/orders');
    routeChange();
    // Stays put: the developer row keeps its own route through the reset's pass.
    await flush();

    expect(registry.getElement('editor.save')?.origin).toBe('hook');
    expect(registry.getElement('editor.save')?.route).toBe('/products');
  });

  it('A3 a kept row is re-tagged with the route the reset ran on', async () => {
    window.history.replaceState(null, '', '/products');
    const shellButton = button('shell.search', 'Search');
    document.body.appendChild(shellButton);
    render(<AutoHarness />);
    await waitForScan(() => expect(registry.getElement('shell.search')?.route).toBe('/products'));

    window.history.pushState(null, '', '/orders');
    routeChange();
    await waitForScan(() => expect(registry.getElement('shell.search')?.route).toBe('/orders'));
    // Stays put: still one row, on one route, once the reset's pass has run.
    await flush();

    expect(registry.getElement('shell.search')?.element).toBe(shellButton);
    expect(registry.getElement('shell.search')?.route).toBe('/orders');
    expect(registry.getCountsByRoute()).toEqual({
      '/orders': { count: 1, ids: ['shell.search'] },
    });
  });

  it('A4a a node moved out of a custom root is released by the reset', async () => {
    const root = document.createElement('section');
    const inside = button('root.inside', 'Inside');
    root.appendChild(inside);
    document.body.appendChild(root);
    render(<AutoHarness root={root} />);
    await waitForScan(() => expect(registry.getElement('root.inside')?.element).toBe(inside));

    // Still connected, no longer under the root. Asserted before the
    // observer's microtask, whose removal handler would unregister it anyway.
    document.body.appendChild(inside);
    routeChange();

    expect(registry.getElement('root.inside')).toBeUndefined();
    // Stays put: not registered again once the reset's pass has run.
    await flush();
    expect(registry.getElement('root.inside')).toBeUndefined();
  });

  it('A4b media rows: an image whose alt changed moves; a hidden image and a background that lost its url() are released', async () => {
    const img = makeImage({ alt: 'Logo', src: '/logo.png', natural: [10, 10] });
    const badge = makeImage({ alt: 'Badge', src: '/badge.png', natural: [10, 10] });
    // An authored id, so the released row is refused on registrability alone:
    // its id would still derive the same.
    const banner = document.createElement('div');
    banner.setAttribute('data-media-id', 'hero-banner');
    banner.style.backgroundImage = 'url("/bg/sunrise.jpg")';
    stubBox(banner, 600, 200);
    document.body.appendChild(banner);
    render(<AutoHarness media={MEDIA_WITH_BACKGROUNDS} />);
    await waitForScan(() => {
      expect(registry.getElement('img-logo')?.element).toBe(img);
      expect(registry.getElement('img-badge')?.element).toBe(badge);
      expect(registry.getElement('hero-banner')?.element).toBe(banner);
    });

    img.setAttribute('alt', 'Brand');
    badge.style.display = 'none';
    banner.style.backgroundImage = '';
    // No observable: the changes' passes run before the reset (nothing is released yet).
    await flush();
    routeChange();
    await waitForScan(() => {
      expect(registry.getElement('img-brand')?.element).toBe(img);
      expect(registry.getElement('img-logo')).toBeUndefined();
      expect(registry.getElement('img-badge')).toBeUndefined();
      expect(registry.getElement('hero-banner')).toBeUndefined();
    });
  });
});
