/**
 * A route kept mounted but hidden (React `<Activity mode="hidden">`, Next
 * `cacheComponents`) does not keep a shared id from the live node
 * (ui-bridge#372 cause 1, plan
 * `2026-12-04-ui-bridge-hidden-route-incumbent-keeps-a-shared-id`).
 *
 * React hides an Activity subtree by writing
 * `style.setProperty('display', 'none', 'important')` on its nearest host
 * nodes; the nodes stay CONNECTED. #578 released a shared id only from a
 * holder that had left the DOM, so a cached route's header, nav link or
 * heading kept the id and the live route's node waited, was numbered, or was
 * never registered. The synthetic tests below write exactly that declaration;
 * T0 pins it against the installed react-dom, and T8 runs real `<Activity>`.
 *
 * The N tests pin the other half of the decision: a node hidden any other way
 * (the `hidden` attribute, a closed `<details>`, a CSS class, inline
 * `display:none` without `important`, `inert`, `aria-hidden`) is a legitimate
 * owner and keeps its id, as does an offscreen-hidden node nobody rendered
 * contests.
 */

import { Activity, act, type ReactNode } from 'react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, cleanup } from '@testing-library/react';
import { UIBridgeRegistry } from '../../core/registry';
import { useAutoRegister } from '../useAutoRegister';
import { useUIElement } from '../useUIElement';
import { generateContentId, registerContentInRegistry } from '../content-discovery';
import { isOffscreenHidden } from '../offscreen-hidden';
import type { UIBridgeContextValue } from '../UIBridgeProvider';
import { makeUIBridgeContextValue } from '../__fixtures__/bridge-context';
import { waitForScan } from './scan-wait';

let mockBridge: UIBridgeContextValue | null = null;
vi.mock('../UIBridgeProvider', () => ({
  useUIBridgeOptional: () => mockBridge,
}));

const onRegister = vi.fn();
const onUnregister = vi.fn();

function Harness({
  content = false,
  includeHidden = true,
}: {
  content?: boolean;
  includeHidden?: boolean;
}) {
  useAutoRegister({
    enabled: true,
    debounceMs: 0,
    includeHidden,
    contentDiscovery: { enabled: content, contentDebounceMs: 0 },
    mediaDiscovery: { enabled: false },
    onRegister,
    onUnregister,
  });
  return null;
}

/**
 * Past both debounces (0 ms) and the observer's microtask, with load headroom.
 * Only a check that something STAYS PUT settles on it: a check that a
 * registration DID happen (or that gates the next step on one) waits for it
 * with `waitForScan` (the family's rule and timeout, `./scan-wait`), so under
 * load the wait is never the thing being tested — and a wait on a stays-put
 * check would pass before the debounce ran. Every `flush()` below is such a
 * check, or lets a pass with no observable of its own run before the next step.
 */
const flush = () => new Promise((r) => setTimeout(r, 150));

/**
 * Wait until `id` is held by `element`. For an interactive node in an added
 * subtree this proves EVENTUAL registration: the hook's 500 ms deferred rescan
 * re-queues such a subtree, so a wait that runs past it may be answered by that
 * fallback rather than the first pass.
 */
const waitForHolder = (registry: UIBridgeRegistry, id: string, element: HTMLElement) =>
  waitForScan(() => expect(holderOf(registry, id)).toBe(element));

const HEADER_ID = 'shell.header.product';
const LINK_ID = 'shell.nav.link-products';

const header = (text = 'Products') => {
  const el = document.createElement('div');
  el.setAttribute('data-ui-bridge-content', HEADER_ID);
  el.textContent = text;
  return el;
};

/** A persistent shell nav link: it skips the visibility gate, as #372's do. */
const navLink = (text = 'Products') => {
  const a = document.createElement('a');
  a.setAttribute('href', '/products');
  a.setAttribute('data-ui-bridge-test-id', LINK_ID);
  a.setAttribute('data-ui-bridge-persist', 'true');
  a.textContent = text;
  return a;
};

/** A route root, so outgoing and incoming nodes sit at the same structural path. */
const page = (...children: HTMLElement[]) => {
  const main = document.createElement('main');
  children.forEach((c) => main.appendChild(c));
  return main;
};

/** What react-dom `hideInstance` writes. */
const hide = (el: HTMLElement) => el.style.setProperty('display', 'none', 'important');
/** What react-dom `unhideInstance` leaves: no inline display, no priority. */
const reveal = (el: HTMLElement) => el.style.removeProperty('display');

const holderOf = (registry: UIBridgeRegistry, id: string) => registry.getElement(id)?.element;

describe('useAutoRegister: an offscreen-hidden route does not keep a shared id', () => {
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

  it('T0 mechanism pin: react-dom hides an Activity subtree with an inline display:none !important', async () => {
    const App = ({ mode }: { mode: 'visible' | 'hidden' }) => (
      <Activity mode={mode}>
        <section data-testid="route">
          <span>inside</span>
        </section>
      </Activity>
    );
    const { rerender, container } = render(<App mode="visible" />);
    const route = () => container.querySelector('[data-testid="route"]') as HTMLElement;
    expect(route().style.getPropertyPriority('display')).toBe('');

    await act(async () => rerender(<App mode="hidden" />));
    expect(route().isConnected).toBe(true);
    expect(route().style.getPropertyValue('display')).toBe('none');
    expect(route().style.getPropertyPriority('display')).toBe('important');
    expect(route().hasAttribute('hidden')).toBe(false);
    expect(route().hasAttribute('inert')).toBe(false);
    expect(route().hasAttribute('aria-hidden')).toBe(false);

    await act(async () => rerender(<App mode="visible" />));
    expect(route().style.getPropertyPriority('display')).toBe('');
    expect(route().style.getPropertyValue('display')).not.toBe('none');
  });

  it('T1 semantic, hide then mount: the live header takes the id from the hidden one', async () => {
    const outgoing = header();
    const oldPage = page(outgoing);
    document.body.appendChild(oldPage);
    render(<Harness />);
    await waitForHolder(registry, HEADER_ID, outgoing);

    hide(oldPage);
    const incoming = header();
    document.body.appendChild(page(incoming));

    await waitForHolder(registry, HEADER_ID, incoming);
  });

  it('T2 semantic, overlap then hide: the waiting header takes the id once the holder is hidden', async () => {
    const outgoing = header();
    const oldPage = page(outgoing);
    document.body.appendChild(oldPage);
    render(<Harness />);
    await waitForHolder(registry, HEADER_ID, outgoing);

    const incoming = header();
    document.body.appendChild(page(incoming));
    // Stays put: both rendered, the incoming header waits.
    await flush();
    expect(holderOf(registry, HEADER_ID)).toBe(outgoing);

    hide(oldPage);
    await waitForHolder(registry, HEADER_ID, incoming);
  });

  it('T2b the waiter the hidden holder was released for takes the id ahead of an earlier waiter that declines it', async () => {
    const outgoing = header();
    const oldPage = page(outgoing);
    document.body.appendChild(oldPage);
    render(<Harness />);
    await waitForHolder(registry, HEADER_ID, outgoing);

    // Two rendered headers wait for the id, in this order. The first then
    // stops naming it, so it no longer takes it; the second still does.
    const declines = header();
    const takes = header();
    document.body.appendChild(page(declines));
    document.body.appendChild(page(takes));
    // Stays put: both waiters are queued, and the holder keeps the id.
    await flush();
    expect(holderOf(registry, HEADER_ID)).toBe(outgoing);
    declines.setAttribute('data-ui-bridge-content', 'shell.header.other');
    // No observable: whatever the rename queues runs before the hide.
    await flush();

    hide(oldPage);
    await waitForHolder(registry, HEADER_ID, takes);
  });

  it('T2c a removed holder: a waiter that no longer names the id does not leave it held by nobody', async () => {
    const outgoing = header();
    const oldPage = page(outgoing);
    document.body.appendChild(oldPage);
    render(<Harness />);
    await waitForHolder(registry, HEADER_ID, outgoing);

    const declines = header();
    const takes = header();
    document.body.appendChild(page(declines));
    document.body.appendChild(page(takes));
    // No observable (stays put): both waiters are queued before the rename.
    await flush();
    declines.setAttribute('data-ui-bridge-content', 'shell.header.other');
    // No observable: whatever the rename queues runs before the removal.
    await flush();

    oldPage.remove();
    await waitForHolder(registry, HEADER_ID, takes);
  });

  it('T3 interactive, unstamped: the live nav link registers under the plain id, with no number', async () => {
    const outgoing = navLink();
    const oldPage = page(outgoing);
    document.body.appendChild(oldPage);
    render(<Harness />);
    await waitForHolder(registry, LINK_ID, outgoing);

    hide(oldPage);
    const incoming = navLink();
    document.body.appendChild(page(incoming));

    await waitForHolder(registry, LINK_ID, incoming);
    expect(registry.getElement(`${LINK_ID}-1`)).toBeUndefined();
  });

  it('T3b interactive, overlap order: the numbered link moves to the plain id once the holder is hidden', async () => {
    const outgoing = navLink();
    const oldPage = page(outgoing);
    document.body.appendChild(oldPage);
    render(<Harness />);
    await waitForHolder(registry, LINK_ID, outgoing);

    const incoming = navLink();
    document.body.appendChild(page(incoming));
    await waitForHolder(registry, `${LINK_ID}-1`, incoming);
    onRegister.mockClear();
    onUnregister.mockClear();

    hide(oldPage);

    await waitForHolder(registry, LINK_ID, incoming);
    expect(registry.getElement(`${LINK_ID}-1`)).toBeUndefined();
    expect(incoming.getAttribute('data-ui-bridge-id')).toBe(LINK_ID);
    expect(onUnregister).toHaveBeenCalledWith(`${LINK_ID}-1`);
    expect(onRegister.mock.calls.some(([id]) => id === LINK_ID)).toBe(true);
  });

  it('T4 interactive, stamped: a node stamped with an id a hidden node holds is registered under it', async () => {
    const outgoing = navLink();
    const oldPage = page(outgoing);
    document.body.appendChild(oldPage);
    render(<Harness />);
    await waitForHolder(registry, LINK_ID, outgoing);

    hide(oldPage);
    const incoming = document.createElement('button');
    incoming.setAttribute('data-ui-bridge-id', LINK_ID);
    incoming.setAttribute('data-ui-bridge-persist', 'true');
    incoming.textContent = 'Products';
    document.body.appendChild(page(incoming));

    await waitForHolder(registry, LINK_ID, incoming);
  });

  it('T5 route-change reset: a hidden cached route first in document order does not keep the ids', async () => {
    const oldHeader = header();
    const oldLink = navLink();
    const oldPage = page(oldHeader, oldLink);
    document.body.appendChild(oldPage);
    render(<Harness />);
    await waitForHolder(registry, HEADER_ID, oldHeader);
    await waitForHolder(registry, LINK_ID, oldLink);

    // The cached route is hidden, the live route mounts after it, and the
    // history patch fires the reset — all in one task.
    hide(oldPage);
    const newHeader = header();
    const newLink = navLink();
    document.body.appendChild(page(newHeader, newLink));
    window.dispatchEvent(new Event('ui-bridge-route-change'));

    await waitForHolder(registry, HEADER_ID, newHeader);
    await waitForHolder(registry, LINK_ID, newLink);
  });

  it('T6 reveal: a back navigation hands the id back to the revealed header', async () => {
    const outgoing = header();
    const oldPage = page(outgoing);
    document.body.appendChild(oldPage);
    render(<Harness />);
    await waitForHolder(registry, HEADER_ID, outgoing);
    hide(oldPage);
    const incoming = header();
    const newPage = page(incoming);
    document.body.appendChild(newPage);
    await waitForHolder(registry, HEADER_ID, incoming);

    hide(newPage);
    reveal(oldPage);
    await waitForHolder(registry, HEADER_ID, outgoing);
  });

  it('T7b content discovery: the live heading takes the base id, and the revealed one takes it back', async () => {
    const oldHeading = document.createElement('h2');
    oldHeading.textContent = 'Recommendations queue';
    const oldPage = page(oldHeading);
    document.body.appendChild(oldPage);
    render(<Harness content />);
    const id = await waitForScan(() => {
      const found = registry.getAllElements().find((e) => e.element === oldHeading)?.id;
      expect(found).toBeDefined();
      return found as string;
    });

    hide(oldPage);
    const newHeading = document.createElement('h2');
    newHeading.textContent = 'Recommendations queue';
    const newPage = page(newHeading);
    document.body.appendChild(newPage);
    await waitForHolder(registry, id, newHeading);
    expect(registry.getElement(`${id}-2`)).toBeUndefined();

    hide(newPage);
    reveal(oldPage);
    await waitForHolder(registry, id, oldHeading);
  });

  it('T10 the hidden holder gets the id back when its rival is removed', async () => {
    const outgoing = header();
    const oldPage = page(outgoing);
    document.body.appendChild(oldPage);
    render(<Harness />);
    await waitForHolder(registry, HEADER_ID, outgoing);
    hide(oldPage);
    const incoming = header();
    const newPage = page(incoming);
    document.body.appendChild(newPage);
    await waitForHolder(registry, HEADER_ID, incoming);

    newPage.remove();
    await waitForHolder(registry, HEADER_ID, outgoing);
  });

  it('T8 real React <Activity>: the id follows the visible route on every switch', async () => {
    const Routes = ({ route }: { route: 'a' | 'b' }) => (
      <>
        <Activity mode={route === 'a' ? 'visible' : 'hidden'}>
          <main>
            <div data-ui-bridge-content={HEADER_ID} data-testid="a">
              Products
            </div>
          </main>
        </Activity>
        <Activity mode={route === 'b' ? 'visible' : 'hidden'}>
          <main>
            <div data-ui-bridge-content={HEADER_ID} data-testid="b">
              Products
            </div>
          </main>
        </Activity>
      </>
    );
    const App = ({ route }: { route: 'a' | 'b' }) => (
      <>
        <Harness />
        <Routes route={route} />
      </>
    );
    const { rerender, container } = render(<App route="a" />);
    const a = container.querySelector('[data-testid="a"]') as HTMLElement;
    const b = () => container.querySelector('[data-testid="b"]') as HTMLElement;
    await waitForHolder(registry, HEADER_ID, a);

    await act(async () => rerender(<App route="b" />));
    await waitForHolder(registry, HEADER_ID, b());

    await act(async () => rerender(<App route="a" />));
    await waitForHolder(registry, HEADER_ID, a);
  });

  it('T9 a useUIElement holder is never displaced: Activity unregisters it on hide, and it returns on reveal', async () => {
    const DevRegion = () => {
      const { ref } = useUIElement({ id: 'shell.status', type: 'custom', label: 'Status' });
      return <div ref={ref}>All systems normal</div>;
    };
    const App = ({ mode }: { mode: 'visible' | 'hidden' }): ReactNode => (
      <Activity mode={mode}>
        <DevRegion />
      </Activity>
    );
    const { rerender } = render(<App mode="visible" />);
    await waitForScan(() => expect(registry.getElement('shell.status')).toBeDefined());
    await act(async () => rerender(<App mode="hidden" />));
    expect(registry.getElement('shell.status')).toBeUndefined();
    await act(async () => rerender(<App mode="visible" />));
    expect(registry.getElement('shell.status')).toBeDefined();
    cleanup();

    // An `origin: 'hook'` holder made offscreen-hidden by hand keeps its id.
    const held = document.createElement('div');
    const hiddenPage = page(held);
    document.body.appendChild(hiddenPage);
    registry.registerElement(HEADER_ID, held, { type: 'generic', actions: [], origin: 'hook' });
    render(<Harness />);
    // Stays put: the first scan runs, and the hook holder keeps its id.
    await flush();
    hide(hiddenPage);
    document.body.appendChild(page(header()));
    // Stays put: the rival's pass runs, and the hidden hook holder keeps its id.
    await flush();
    expect(holderOf(registry, HEADER_ID)).toBe(held);
  });

  describe('N1 a holder hidden any other way keeps the id from a visible competitor', () => {
    const cases: Array<[string, (container: HTMLElement) => HTMLElement]> = [
      [
        'the hidden attribute',
        (c) => {
          c.hidden = true;
          return c;
        },
      ],
      [
        'a closed <details>',
        (c) => {
          const details = document.createElement('details');
          const summary = document.createElement('summary');
          summary.textContent = 'More';
          details.append(summary, c);
          return details;
        },
      ],
      [
        'a CSS class with display:none',
        (c) => {
          const style = document.createElement('style');
          style.textContent = '.collapsed { display: none; }';
          document.head.appendChild(style);
          c.className = 'collapsed';
          return c;
        },
      ],
      [
        'inline display:none without important',
        (c) => {
          c.style.display = 'none';
          return c;
        },
      ],
      [
        'inert',
        (c) => {
          c.setAttribute('inert', '');
          return c;
        },
      ],
      [
        'aria-hidden',
        (c) => {
          c.setAttribute('aria-hidden', 'true');
          return c;
        },
      ],
    ];

    afterEach(() => {
      document.head.innerHTML = '';
    });

    for (const [name, hideBy] of cases) {
      it(`semantic and interactive holders hidden by ${name}`, async () => {
        const heldHeader = header();
        const heldLink = navLink();
        const wrapper = document.createElement('div');
        wrapper.append(heldHeader, heldLink);
        const oldPage = page(wrapper);
        document.body.appendChild(oldPage);
        render(<Harness />);
        await waitForHolder(registry, HEADER_ID, heldHeader);
        await waitForHolder(registry, LINK_ID, heldLink);

        const outer = hideBy(wrapper);
        if (outer !== wrapper) oldPage.appendChild(outer);
        const newLink = navLink();
        document.body.appendChild(page(header(), newLink));
        // No observable: the header's content pass has no co-signal of its own.
        await flush();
        // The co-signal that the hook processed the new page: the link is numbered.
        await waitForHolder(registry, `${LINK_ID}-1`, newLink);

        expect(holderOf(registry, HEADER_ID)).toBe(heldHeader);
        expect(holderOf(registry, LINK_ID)).toBe(heldLink);
      });
    }
  });

  it('N2 an offscreen-hidden holder with no rival keeps its registration', async () => {
    const held = header();
    const oldPage = page(held);
    document.body.appendChild(oldPage);
    render(<Harness />);
    await waitForHolder(registry, HEADER_ID, held);
    hide(oldPage);
    // Stays put: the hide's pass runs, and the holder keeps its registration.
    await flush();
    expect(holderOf(registry, HEADER_ID)).toBe(held);
  });

  it('N3 both hidden: the first keeps the id', async () => {
    const held = header();
    const oldPage = page(held);
    document.body.appendChild(oldPage);
    render(<Harness />);
    await waitForHolder(registry, HEADER_ID, held);
    hide(oldPage);
    const otherPage = page(header());
    hide(otherPage);
    document.body.appendChild(otherPage);
    // Stays put: the competitor's pass runs, and the holder keeps the id.
    await flush();
    expect(holderOf(registry, HEADER_ID)).toBe(held);
  });

  it('N4 a visible holder keeps the id from an offscreen-hidden competitor', async () => {
    const held = header();
    document.body.appendChild(page(held));
    render(<Harness />);
    await waitForHolder(registry, HEADER_ID, held);
    const otherPage = page(header());
    hide(otherPage);
    document.body.appendChild(otherPage);
    // Stays put: the competitor's pass runs, and the holder keeps the id.
    await flush();
    expect(holderOf(registry, HEADER_ID)).toBe(held);
  });
});

/**
 * The default config: `includeHidden` off, and a node inside an offscreen-hidden
 * subtree lays out as a 0x0 box, as it does in a browser — so the scan refuses a
 * hidden non-persistent interactive node.
 */
describe('useAutoRegister (default includeHidden): offscreen-hidden holders and interactive rows', () => {
  let registry: UIBridgeRegistry;

  beforeEach(() => {
    registry = new UIBridgeRegistry();
    mockBridge = makeUIBridgeContextValue({ registry });
    onRegister.mockReset();
    onUnregister.mockReset();
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement
    ) {
      return isOffscreenHidden(this) ? new DOMRect(0, 0, 0, 0) : new DOMRect(0, 0, 100, 20);
    });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    mockBridge = null;
    document.body.innerHTML = '';
  });

  const link = (text: string, testId = 'x.link') => {
    const a = document.createElement('a');
    a.setAttribute('href', '/x');
    a.setAttribute('data-ui-bridge-test-id', testId);
    a.textContent = text;
    return a;
  };

  it('a rendered waiter that would not take the id does not strip a hidden holder of its row', async () => {
    const held = link('Products');
    const route = page(held);
    document.body.appendChild(route);
    render(<Harness includeHidden={false} />);
    await waitForHolder(registry, 'x.link', held);

    // A shell link with the same test id and another label: a real duplicate,
    // numbered, which never takes the base id.
    const nav = document.createElement('nav');
    const dup = link('Other products');
    nav.appendChild(dup);
    document.body.appendChild(nav);
    await waitForHolder(registry, 'x.link-1', dup);
    onUnregister.mockClear();

    hide(route);
    // Stays put: the hide's pass runs, and neither row moves.
    await flush();
    expect(holderOf(registry, 'x.link')).toBe(held);
    expect(holderOf(registry, 'x.link-1')).toBe(dup);
    expect(onUnregister).not.toHaveBeenCalledWith('x.link');
  });

  it('a numbered duplicate re-inserted while the base holder is hidden does not strip it', async () => {
    const held = link('Products');
    const route = page(held);
    document.body.appendChild(route);
    render(<Harness includeHidden={false} />);
    await waitForHolder(registry, 'x.link', held);
    const nav = document.createElement('nav');
    const dup = link('Other products');
    nav.appendChild(dup);
    document.body.appendChild(nav);
    await waitForHolder(registry, 'x.link-1', dup);

    hide(route);
    // Stays put: the hide's pass runs (no row moves) before the removal.
    await flush();
    dup.remove();
    await waitForScan(() => expect(registry.getElement('x.link-1')).toBeUndefined());
    nav.appendChild(dup);
    // Stays put: the re-insertion's pass runs; the co-signal below confirms it.
    await flush();
    // The co-signal that the hook processed the re-insertion: dup is numbered again.
    await waitForHolder(registry, 'x.link-1', dup);

    expect(holderOf(registry, 'x.link')).toBe(held);
  });

  it('interactive reveal: the link follows the visible route both ways', async () => {
    const outgoing = link('Products');
    const oldPage = page(outgoing);
    document.body.appendChild(oldPage);
    render(<Harness includeHidden={false} />);
    await waitForHolder(registry, 'x.link', outgoing);

    hide(oldPage);
    const incoming = link('Products');
    const newPage = page(incoming);
    document.body.appendChild(newPage);
    await waitForHolder(registry, 'x.link', incoming);
    expect(registry.getElement('x.link-1')).toBeUndefined();

    hide(newPage);
    reveal(oldPage);
    await waitForHolder(registry, 'x.link', outgoing);
  });
});

describe('registerContentInRegistry: an offscreen-hidden holder loses its id to a rendered element', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('T7 the live heading takes the base id, not -2, and onDisplaced names the hidden holder', () => {
    const registry = new UIBridgeRegistry();
    const hidden = document.createElement('h2');
    hidden.textContent = 'Overview';
    const hiddenPage = page(hidden);
    document.body.appendChild(hiddenPage);
    const baseId = generateContentId(hidden);
    expect(registerContentInRegistry(registry, hidden)).toBe(baseId);
    hide(hiddenPage);

    const live = document.createElement('h2');
    live.textContent = 'Overview';
    document.body.appendChild(page(live));
    const displaced: (HTMLElement | SVGElement)[] = [];
    const id = registerContentInRegistry(registry, live, (el) => displaced.push(el));

    expect(id).toBe(baseId);
    expect(holderOf(registry, baseId)).toBe(live);
    expect(registry.getElement(`${baseId}-2`)).toBeUndefined();
    expect(displaced).toEqual([hidden]);
  });
});
