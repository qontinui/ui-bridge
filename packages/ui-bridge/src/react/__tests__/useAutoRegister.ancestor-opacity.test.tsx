/**
 * `useAutoRegister`'s visibility gates refuse an element that an ANCESTOR's
 * `opacity: 0` paints away (plan
 * `2026-12-07-ui-bridge-auto-register-gate-admits-a-control-under-an-opacity-0-ancestor`,
 * Phase 2).
 *
 * CSS `opacity` is not inherited: a child of an `opacity: 0` container computes
 * its own opacity as `1` in a browser (`''` under jsdom), so a gate that read
 * only the element's own style admitted a control no user can see. The gates
 * now also read the effective opacity of the element's paint-parent chain
 * (`core/composed-tree.ts`), the arm `computeVisibilityVerdict` already runs.
 *
 * jsdom lays out nothing, so every element here gets a box from a stubbed
 * `getBoundingClientRect`: the ancestor's opacity is then the ONLY reason a
 * refused element is refused. jsdom has no transitions, no `:hover` and no top
 * layer; the real-Chromium cases (a transitioned reveal, a forced hover, a
 * modal dialog) are in `control/forced-hover.smoke.test.ts`.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, cleanup } from '@testing-library/react';
import { UIBridgeRegistry } from '../../core/registry';
import { useAutoRegister } from '../useAutoRegister';
import type { ContentDiscoveryOptions } from '../content-discovery';
import type { MediaDiscoveryOptions } from '../media-discovery';
import type { UIBridgeContextValue } from '../UIBridgeProvider';
import { makeUIBridgeContextValue } from '../__fixtures__/bridge-context';
import { makeImage } from './media-fixture';
import { waitForScan } from './scan-wait';
import { visibilityPassOpacityMemo } from '../../core/element-state';

let mockBridge: UIBridgeContextValue | null = null;
vi.mock('../UIBridgeProvider', () => ({
  useUIBridgeOptional: () => mockBridge,
}));

const CONTENT_OFF: ContentDiscoveryOptions = { enabled: false };
const MEDIA_OFF: MediaDiscoveryOptions = { enabled: false };
const CONTENT_ON: ContentDiscoveryOptions = { enabled: true, contentDebounceMs: 0 };
const MEDIA_ON: MediaDiscoveryOptions = { enabled: true, mediaDebounceMs: 0 };

function Harness({
  persistWhileMounted = false,
  discovery = false,
}: {
  persistWhileMounted?: boolean;
  /** Content and media discovery on (both off by default: the interactive gate alone). */
  discovery?: boolean;
}) {
  useAutoRegister({
    enabled: true,
    debounceMs: 0,
    persistWhileMounted,
    contentDiscovery: discovery ? CONTENT_ON : CONTENT_OFF,
    mediaDiscovery: discovery ? MEDIA_ON : MEDIA_OFF,
  });
  return null;
}

const button = (text: string, parent: HTMLElement = document.body): HTMLButtonElement => {
  const b = document.createElement('button');
  b.type = 'button';
  b.textContent = text;
  parent.appendChild(b);
  return b;
};

/** A wrapper whose INLINE style is `opacity: 0`. */
const fadedWrapper = (): HTMLDivElement => {
  const wrapper = document.createElement('div');
  wrapper.style.opacity = '0';
  document.body.appendChild(wrapper);
  return wrapper;
};

/** A `<style>` in `<head>`: outside `document.body`, so the observer never sees it change. */
const headSheet = (css: string): HTMLStyleElement => {
  const style = document.createElement('style');
  style.textContent = css;
  document.head.appendChild(style);
  return style;
};

/**
 * A bubbling `transitionend` carrying `propertyName`. jsdom implements no
 * `TransitionEvent`; the listener reads only `type` and `propertyName`.
 */
const transitionEnd = (propertyName: string): Event => {
  const event = new Event('transitionend', { bubbles: true });
  Object.defineProperty(event, 'propertyName', { value: propertyName });
  return event;
};

const routeChange = () => window.dispatchEvent(new Event('ui-bridge-route-change'));

describe('useAutoRegister: an opacity-0 ancestor on the paint-parent chain refuses', () => {
  let registry: UIBridgeRegistry;

  const rowOf = (element: HTMLElement) =>
    registry.getAllInteractiveElements().find((e) => e.element === element);
  const contentRowOf = (element: HTMLElement) =>
    registry.getAllContentElements().find((e) => e.element === element);
  const mediaRowOf = (element: HTMLElement) =>
    registry.getAllMediaElements().find((e) => e.element === element);

  /** The premise of a refusal: the element's OWN opacity is not 0, and it has a box. */
  const expectOwnStyleAdmits = (element: HTMLElement) => {
    expect(parseFloat(getComputedStyle(element).opacity)).not.toBe(0);
    const rect = element.getBoundingClientRect();
    expect(rect.width).toBeGreaterThan(0);
    expect(rect.height).toBeGreaterThan(0);
  };

  beforeEach(() => {
    registry = new UIBridgeRegistry();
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
    document.head.innerHTML = '';
  });

  it('a control under an opacity-0 ancestor is not registered', async () => {
    const faded = button('Faded', fadedWrapper());
    const shown = button('Shown');
    expectOwnStyleAdmits(faded);

    render(<Harness />);

    // The mount scan's one debounced pass registers `shown`; it is the pass
    // that would have registered `faded`, had the gate admitted it.
    await waitForScan(() => expect(rowOf(shown)).toBeDefined());
    expect(rowOf(faded)).toBeUndefined();
    expect(faded.hasAttribute('data-ui-bridge-id')).toBe(false);
  });

  it('the same control carrying data-ui-bridge-persist="true" is registered', async () => {
    const persistent = button('Persistent', fadedWrapper());
    persistent.setAttribute('data-ui-bridge-persist', 'true');

    render(<Harness />);

    await waitForScan(() => expect(rowOf(persistent)).toBeDefined());
  });

  it('the same control under persistWhileMounted: true is registered', async () => {
    const faded = button('Faded', fadedWrapper());

    render(<Harness persistWhileMounted />);

    await waitForScan(() => expect(rowOf(faded)).toBeDefined());
  });

  const reveals: Array<[string, (wrapper: HTMLElement) => void]> = [
    [
      'a style mutation',
      (wrapper) => {
        wrapper.style.opacity = '1';
      },
    ],
    ['a class mutation', (wrapper) => wrapper.classList.remove('faded')],
  ];

  it.each(reveals)(
    'once the wrapper turns opaque through %s, its control is registered (the attribute arm)',
    async (_how, reveal) => {
      headSheet('.faded { opacity: 0; }');
      const wrapper = document.createElement('div');
      wrapper.className = 'faded';
      document.body.appendChild(wrapper);
      const faded = button('Faded', wrapper);
      const shown = button('Shown');
      expect(getComputedStyle(wrapper).opacity).toBe('0');

      render(<Harness />);
      await waitForScan(() => expect(rowOf(shown)).toBeDefined());
      expect(rowOf(faded)).toBeUndefined();

      reveal(wrapper);
      // jsdom serialises an undeclared opacity as `''`, which the gate reads as 1.
      expect(parseFloat(getComputedStyle(wrapper).opacity)).not.toBe(0);

      await waitForScan(() => expect(rowOf(faded)).toBeDefined());
    }
  );

  it('an opacity transitionend on an already-opaque wrapper registers its control, with no attribute change', async () => {
    const sheet = headSheet('.fading { opacity: 0; }');
    const wrapper = document.createElement('div');
    wrapper.className = 'fading';
    document.body.appendChild(wrapper);
    const faded = button('Faded', wrapper);
    const shown = button('Shown');

    render(<Harness />);
    await waitForScan(() => expect(rowOf(shown)).toBeDefined());
    expect(rowOf(faded)).toBeUndefined();

    // The fade lands with no mutation the observer sees: the RULE changes, in a
    // sheet outside the observed root, as a CSS transition's end value would.
    sheet.textContent = '.fading { opacity: 1; }';
    expect(getComputedStyle(wrapper).opacity).toBe('1');
    expect(wrapper.className).toBe('fading');

    wrapper.dispatchEvent(transitionEnd('opacity'));

    await waitForScan(() => expect(rowOf(faded)).toBeDefined());
  });

  it('a row whose wrapper fades to opacity 0 is released by the route-change reset; a persistent one is kept', async () => {
    const wrapper = document.createElement('div');
    document.body.appendChild(wrapper);
    const fading = button('Fading', wrapper);
    const kept = button('Kept', wrapper);
    kept.setAttribute('data-ui-bridge-persist', 'true');

    render(<Harness />);
    const [fadingId, keptId] = await waitForScan(() => {
      const fadingRow = rowOf(fading);
      const keptRow = rowOf(kept);
      expect(fadingRow).toBeDefined();
      expect(keptRow).toBeDefined();
      return [fadingRow!.id, keptRow!.id] as const;
    });

    wrapper.style.opacity = '0';
    expectOwnStyleAdmits(fading);
    // Synchronously after the fade: the observer's callback is a microtask, so
    // nothing but the reset itself can run before the assertions below. The
    // reset's sweep (`revalidateOwnRows`) releases inside routeChange().
    routeChange();

    expect(registry.getElement(fadingId)).toBeUndefined();
    expect(fading.isConnected).toBe(true);
    expect(registry.getElement(keptId)?.element).toBe(kept);
  });

  it('a heading and an image inside an opacity-0 wrapper are not registered as content or media rows', async () => {
    const wrapper = fadedWrapper();
    const fadedHeading = document.createElement('h2');
    fadedHeading.textContent = 'Faded heading';
    wrapper.appendChild(fadedHeading);
    const fadedImage = makeImage({
      alt: 'Faded chart',
      src: '/faded.png',
      natural: [100, 100],
      parent: wrapper,
    });
    // Still loading: the media gate admits a pending image with no box, but
    // only after the ancestor read, which refuses it first.
    const pendingImage = makeImage({
      alt: 'Faded pending',
      src: '/pending.png',
      complete: false,
      parent: wrapper,
    });
    const shownHeading = document.createElement('h2');
    shownHeading.textContent = 'Shown heading';
    document.body.appendChild(shownHeading);
    const shownImage = makeImage({ alt: 'Shown chart', src: '/shown.png', natural: [100, 100] });
    expectOwnStyleAdmits(fadedHeading);
    expectOwnStyleAdmits(fadedImage);

    render(<Harness discovery />);

    // One content pass and one media pass each: the passes that register the
    // shown heading and image are the ones that would have registered the faded.
    await waitForScan(() => {
      expect(contentRowOf(shownHeading)).toBeDefined();
      expect(mediaRowOf(shownImage)).toBeDefined();
    });
    expect(contentRowOf(fadedHeading)).toBeUndefined();
    expect(mediaRowOf(fadedImage)).toBeUndefined();
    expect(mediaRowOf(pendingImage)).toBeUndefined();
  });
});

/** The debounced passes' windows; their timers are fake, so each runs exactly when advanced. */
const PASS_DEBOUNCE_MS = 50;
const CONTENT_PASS_ONLY: ContentDiscoveryOptions = {
  enabled: true,
  contentDebounceMs: PASS_DEBOUNCE_MS,
};
const MEDIA_PASS_ONLY: MediaDiscoveryOptions = { enabled: true, mediaDebounceMs: PASS_DEBOUNCE_MS };

function ContentPassHarness() {
  useAutoRegister({
    enabled: true,
    debounceMs: 0,
    contentDiscovery: CONTENT_PASS_ONLY,
    mediaDiscovery: MEDIA_OFF,
  });
  return null;
}

function InteractivePassHarness() {
  useAutoRegister({
    enabled: true,
    debounceMs: PASS_DEBOUNCE_MS,
    contentDiscovery: CONTENT_OFF,
    mediaDiscovery: MEDIA_OFF,
  });
  return null;
}

function MediaPassHarness() {
  useAutoRegister({
    enabled: true,
    debounceMs: 0,
    contentDiscovery: CONTENT_OFF,
    mediaDiscovery: MEDIA_PASS_ONLY,
  });
  return null;
}

describe('useAutoRegister: a debounced pass reads a shared ancestor once', () => {
  const SIBLINGS = 5;
  let registry: UIBridgeRegistry;

  /** How many times `getComputedStyle` read `element` while `run` ran. */
  const styleReadsOf = (element: Element, run: () => void): number => {
    const spy = vi.spyOn(window, 'getComputedStyle');
    run();
    const reads = spy.mock.calls.filter(([read]) => read === element).length;
    spy.mockRestore();
    return reads;
  };

  beforeEach(() => {
    registry = new UIBridgeRegistry();
    mockBridge = makeUIBridgeContextValue({ registry });
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(0, 0, 100, 20)
    );
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  });

  afterEach(() => {
    try {
      cleanup();
    } finally {
      vi.useRealTimers();
      vi.restoreAllMocks();
      mockBridge = null;
      document.body.innerHTML = '';
    }
  });

  it('the interactive flush reads the wrapper of N sibling controls once, and registers all N', () => {
    const wrapper = document.createElement('div');
    document.body.appendChild(wrapper);
    const controls = Array.from({ length: SIBLINGS }, (_, i) => button(`Control ${i}`, wrapper));
    render(<InteractivePassHarness />);
    // The mount scan queued every control; the flush has not run yet.
    expect(registry.getAllInteractiveElements()).toHaveLength(0);

    const reads = styleReadsOf(wrapper, () => vi.advanceTimersByTime(PASS_DEBOUNCE_MS));

    for (const control of controls) {
      expect(registry.getAllInteractiveElements().some((e) => e.element === control)).toBe(true);
    }
    expect(reads).toBe(1);
  });

  it('the content pass reads the wrapper of N sibling headings once, and registers all N', () => {
    const wrapper = document.createElement('section');
    document.body.appendChild(wrapper);
    const headings = Array.from({ length: SIBLINGS }, (_, i) => {
      const h = document.createElement('h2');
      h.textContent = `Heading ${i}`;
      wrapper.appendChild(h);
      return h;
    });
    render(<ContentPassHarness />);
    // The mount scan queued every heading; the content pass has not run yet.
    expect(registry.getAllContentElements()).toHaveLength(0);

    const reads = styleReadsOf(wrapper, () => vi.advanceTimersByTime(PASS_DEBOUNCE_MS));

    for (const h of headings) {
      expect(registry.getAllContentElements().some((e) => e.element === h)).toBe(true);
    }
    expect(reads).toBe(1);
  });

  it('the media pass reads the wrapper of N sibling images once, and registers all N', () => {
    const wrapper = document.createElement('figure');
    document.body.appendChild(wrapper);
    const images = Array.from({ length: SIBLINGS }, (_, i) =>
      makeImage({ alt: `Chart ${i}`, src: `/chart-${i}.png`, natural: [100, 100], parent: wrapper })
    );
    render(<MediaPassHarness />);
    // The mount scan queued every image; the media pass has not run yet.
    expect(registry.getAllMediaElements()).toHaveLength(0);

    const reads = styleReadsOf(wrapper, () => vi.advanceTimersByTime(PASS_DEBOUNCE_MS));

    for (const img of images) {
      expect(registry.getAllMediaElements().some((e) => e.element === img)).toBe(true);
    }
    expect(reads).toBe(1);
  });
});

/**
 * A STAYS-PUT flush (scan-wait.ts): every harness here runs its passes at a
 * 0 ms debounce, so a rescan that was going to register has done so by now.
 */
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 100));

describe('useAutoRegister: what re-reads a control an opacity-0 ancestor refused', () => {
  let registry: UIBridgeRegistry;

  const rowOf = (element: HTMLElement) =>
    registry.getAllInteractiveElements().find((e) => e.element === element);

  beforeEach(() => {
    registry = new UIBridgeRegistry();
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
    document.head.innerHTML = '';
    document.documentElement.removeAttribute('class');
  });

  it('a control under a display: contents; opacity: 0 wrapper IS registered: the wrapper has no box, so its opacity fades nothing', async () => {
    const wrapper = document.createElement('div');
    wrapper.setAttribute('style', 'display: contents; opacity: 0');
    document.body.appendChild(wrapper);
    const inside = button('Inside', wrapper);
    expect(getComputedStyle(wrapper).display).toBe('contents');
    expect(getComputedStyle(wrapper).opacity).toBe('0');

    render(<Harness />);

    await waitForScan(() => expect(rowOf(inside)).toBeDefined());
  });

  it('a page hidden by a class on <html> registers its control once the class is removed', async () => {
    headSheet('.async-hide { opacity: 0; }');
    document.documentElement.classList.add('async-hide');
    const control = button('Control');
    expect(getComputedStyle(document.documentElement).opacity).toBe('0');

    render(<Harness />);
    // Stays put: every control on the page is under <html>, so none can mark the pass.
    await settle();
    expect(rowOf(control)).toBeUndefined();

    // <html> is above the root (document.body): only the watcher on the
    // root's ancestors hears this.
    document.documentElement.classList.remove('async-hide');

    await waitForScan(() => expect(rowOf(control)).toBeDefined());
  });

  it('a page hidden by a <style>body { opacity: 0 }</style> in <head> registers its control once the style is removed', async () => {
    const hide = headSheet('body { opacity: 0; }');
    const control = button('Control');
    expect(getComputedStyle(document.body).opacity).toBe('0');

    render(<Harness />);
    await settle();
    expect(rowOf(control)).toBeUndefined();

    // The blocker is the root itself, and the change is in <head>: only the
    // watcher on <head> hears it.
    hide.remove();
    expect(parseFloat(getComputedStyle(document.body).opacity)).not.toBe(0);

    await waitForScan(() => expect(rowOf(control)).toBeDefined());
  });

  it('an opacity transitionend on <html> registers a control a rule faded it by, with no mutation any observer hears', async () => {
    // A <style> under <body>: its text change is a mutation under the root
    // that queues nothing, and the <head> watcher does not see it.
    const sheet = document.createElement('style');
    sheet.textContent = 'html { opacity: 0; }';
    document.body.appendChild(sheet);
    const control = button('Control');
    expect(getComputedStyle(document.documentElement).opacity).toBe('0');

    render(<Harness />);
    await settle();
    expect(rowOf(control)).toBeUndefined();

    sheet.textContent = 'html { opacity: 1; }';
    expect(getComputedStyle(document.documentElement).opacity).toBe('1');
    await settle();
    expect(rowOf(control)).toBeUndefined();

    // Only the document's capture listener, filtered to the root's ancestors, hears this.
    document.documentElement.dispatchEvent(transitionEnd('opacity'));

    await waitForScan(() => expect(rowOf(control)).toBeDefined());
  });

  it('a control slotted under a faded shadow-internal wrapper registers once the wrapper is revealed', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const shadow = host.attachShadow({ mode: 'open' });
    shadow.innerHTML = '<div id="wrap" style="opacity: 0"><slot></slot></div>';
    const wrap = shadow.getElementById('wrap') as HTMLElement;
    const slotted = button('Slotted', host);
    const shown = button('Shown');
    // The premise: the paint-parent chain runs through the slot into the wrapper.
    expect(slotted.assignedSlot?.parentElement).toBe(wrap);

    render(<Harness />);
    await waitForScan(() => expect(rowOf(shown)).toBeDefined());
    expect(rowOf(slotted)).toBeUndefined();

    // jsdom applies no stylesheet inside a shadow root, so the reveal here is
    // the wrapper's style attribute (Chromium's (e5) reveals by a class). The
    // root's observer does not enter the shadow tree; the shadow root's watcher does.
    wrap.style.opacity = '1';

    await waitForScan(() => expect(rowOf(slotted)).toBeDefined());
  });

  it('a page with no refusal arms no watcher', async () => {
    const observe = vi.spyOn(MutationObserver.prototype, 'observe');
    const listen = vi.spyOn(document, 'addEventListener');
    const shown = button('Shown');

    render(<Harness discovery />);
    await waitForScan(() => expect(rowOf(shown)).toBeDefined());

    // The root observer is the only one, and nothing listens on the document.
    expect(observe.mock.calls.map(([target]) => target)).toEqual([document.body]);
    expect(
      listen.mock.calls.filter(([type]) => type === 'transitionend' || type === 'animationend')
    ).toEqual([]);
  });

  it('a page whose only refusal sits under the root arms the <head> watcher alone', async () => {
    const observe = vi.spyOn(MutationObserver.prototype, 'observe');
    const listen = vi.spyOn(document, 'addEventListener');
    const faded = button('Faded', fadedWrapper());
    const shown = button('Shown');

    render(<Harness discovery />);
    await waitForScan(() => expect(rowOf(shown)).toBeDefined());
    expect(rowOf(faded)).toBeUndefined();

    // A <head> stylesheet may be what holds any blocker at 0, so <head> is
    // watched; the root's ancestors are not, and nothing listens on the document.
    const observed = observe.mock.calls.map(([target]) => target);
    expect(observed).toHaveLength(2);
    expect(observed).toEqual(expect.arrayContaining([document.body, document.head]));
    expect(
      listen.mock.calls.filter(([type]) => type === 'transitionend' || type === 'animationend')
    ).toEqual([]);
  });

  it('a wrapper inside the root a <head> style fades (#shell { opacity: 0 }) registers its control once the style is removed', async () => {
    const hide = headSheet('#shell { opacity: 0; }');
    const shell = document.createElement('div');
    shell.id = 'shell';
    document.body.appendChild(shell);
    const control = button('Control', shell);
    const shown = button('Shown');
    expect(getComputedStyle(shell).opacity).toBe('0');

    render(<Harness />);
    await waitForScan(() => expect(rowOf(shown)).toBeDefined());
    expect(rowOf(control)).toBeUndefined();

    // The blocker is under the root, but the change is in <head>, which the
    // root's observer never sees: only the <head> watcher hears it.
    hide.remove();
    expect(getComputedStyle(shell).opacity).not.toBe('0');

    await waitForScan(() => expect(rowOf(control)).toBeDefined());
  });

  /** Counts the rescans that read `wrapper` (each reads a refused control's chain once). */
  const wrapperReads = (wrapper: Element) => {
    const spy = vi.spyOn(window, 'getComputedStyle');
    return () => spy.mock.calls.filter(([read]) => read === wrapper).length;
  };

  it('a stylesheet added to <head>, or text appended to one, does not rescan while a blocker exists; one removed does', async () => {
    const cssInJs = headSheet('.a { color: red; }');
    const wrapper = fadedWrapper();
    const faded = button('Faded', wrapper);
    const shown = button('Shown');

    render(<Harness />);
    await waitForScan(() => expect(rowOf(shown)).toBeDefined());
    expect(rowOf(faded)).toBeUndefined();
    const rescans = wrapperReads(wrapper);

    headSheet('.b { color: blue; }');
    cssInJs.appendChild(document.createTextNode('.c { color: green; }'));
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = 'data:text/css,';
    document.head.appendChild(link);
    await settle();
    expect(rescans()).toBe(0);

    // Which stylesheet held a blocker is not known, so any one removed is heard.
    cssInJs.remove();
    await waitForScan(() => expect(rescans()).toBeGreaterThan(0));
  });

  /** A control slotted under a shadow-internal wrapper held at `opacity: 0`, plus a text node in the same tree. */
  const shadowFadedControl = () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const shadow = host.attachShadow({ mode: 'open' });
    shadow.innerHTML =
      '<span id="clock">0</span><div id="wrap" style="opacity: 0"><slot></slot></div>';
    const slotted = button('Slotted', host);
    return {
      host,
      shadow,
      slotted,
      wrap: shadow.getElementById('wrap') as HTMLElement,
      clock: shadow.getElementById('clock') as HTMLElement,
    };
  };

  it('a text tick inside a watched shadow tree does not rescan; an attribute change there does', async () => {
    const { slotted, wrap, clock } = shadowFadedControl();
    const shown = button('Shown');

    render(<Harness />);
    await waitForScan(() => expect(rowOf(shown)).toBeDefined());
    expect(rowOf(slotted)).toBeUndefined();
    const rescans = wrapperReads(wrap);

    clock.textContent = '1';
    (clock.firstChild as Text).data = '2';
    clock.appendChild(document.createElement('b'));
    await settle();
    expect(rescans()).toBe(0);

    clock.setAttribute('data-tick', '3');
    await waitForScan(() => expect(rescans()).toBeGreaterThan(0));
  });

  it('a shadow tree that swaps its faded wrapper for an opaque one registers the slotted control', async () => {
    const { slotted, wrap } = shadowFadedControl();
    const shown = button('Shown');

    render(<Harness />);
    await waitForScan(() => expect(rowOf(shown)).toBeDefined());
    expect(rowOf(slotted)).toBeUndefined();

    // A template switch: the new wrapper holds the slot, and no attribute changes.
    const opaque = document.createElement('div');
    opaque.appendChild(document.createElement('slot'));
    wrap.replaceWith(opaque);
    expect(slotted.assignedSlot?.parentElement).toBe(opaque);

    await waitForScan(() => expect(rowOf(slotted)).toBeDefined());
  });

  it("a removed host's shadow watcher is released by the next pass, though that pass is partial", async () => {
    const observe = vi.spyOn(MutationObserver.prototype, 'observe');
    const disconnect = vi.spyOn(MutationObserver.prototype, 'disconnect');
    const unlisten = vi.spyOn(EventTarget.prototype, 'removeEventListener');
    const { host, shadow, slotted } = shadowFadedControl();
    const shown = button('Shown');

    render(<Harness />);
    await waitForScan(() => expect(rowOf(shown)).toBeDefined());
    expect(rowOf(slotted)).toBeUndefined();
    const shadowObserver =
      observe.mock.contexts[observe.mock.calls.findIndex(([t]) => t === shadow)];
    expect(shadowObserver).toBeDefined();
    expect(disconnect.mock.contexts).not.toContain(shadowObserver);

    // The host leaves, and a new control arrives in the same batch: the
    // mutation batch and the flush each read only what changed.
    host.remove();
    const next = button('Next');
    await waitForScan(() => expect(rowOf(next)).toBeDefined());

    expect(disconnect.mock.contexts).toContain(shadowObserver);
    expect(unlisten.mock.contexts).toContain(shadow);
  });

  it('once the blocker is gone, a later <head> or ancestor change does not rescan', async () => {
    const sheet = headSheet('.async-hide { opacity: 0; }');
    document.documentElement.classList.add('async-hide');
    const control = button('Control');

    render(<Harness />);
    await settle();
    expect(rowOf(control)).toBeUndefined();
    document.documentElement.classList.remove('async-hide');
    // The rescan that registers it read every candidate and met no blocker.
    await waitForScan(() => expect(rowOf(control)).toBeDefined());

    const scans = vi.spyOn(document.body, 'querySelectorAll');
    document.documentElement.setAttribute('data-theme', 'dark');
    sheet.remove();
    await settle();
    expect(scans).not.toHaveBeenCalled();

    // The positive control: a route change does scan.
    routeChange();
    await waitForScan(() => expect(scans).toHaveBeenCalled());
  });

  it.each([
    [
      'a class on <html>',
      () => {
        headSheet('.async-hide { opacity: 0; }');
        document.documentElement.classList.add('async-hide');
        button('Control');
        return [document.documentElement, document.head, document] as const;
      },
    ],
    [
      'a shadow-internal wrapper',
      () => {
        const { host, shadow } = shadowFadedControl();
        return [shadow, host, shadow] as const;
      },
    ],
  ])(
    'unmounting releases every observer and fade listener the watch armed for %s',
    async (_, arrange) => {
      const observe = vi.spyOn(MutationObserver.prototype, 'observe');
      const disconnect = vi.spyOn(MutationObserver.prototype, 'disconnect');
      const listen = vi.spyOn(EventTarget.prototype, 'addEventListener');
      const unlisten = vi.spyOn(EventTarget.prototype, 'removeEventListener');
      const [observed, alsoObserved, listened] = arrange();

      render(<Harness />);
      await waitForScan(() =>
        expect(observe.mock.calls.map(([target]) => target)).toEqual(
          expect.arrayContaining([observed, alsoObserved, document.head])
        )
      );
      const isFade = (type: unknown) => type === 'transitionend' || type === 'animationend';
      expect(
        listen.mock.contexts.filter((t, i) => t === listened && isFade(listen.mock.calls[i][0]))
      ).toHaveLength(2);

      cleanup();

      const disconnected = new Set(disconnect.mock.contexts);
      for (const observer of observe.mock.contexts) expect(disconnected.has(observer)).toBe(true);
      // The watch's own, and the root's: React's listeners on its container
      // stay for the container's life, and are not the hook's.
      const fadeCalls = (spy: typeof listen) =>
        spy.mock.calls
          .map((call, i) => [spy.mock.contexts[i], ...call] as const)
          .filter(
            ([target, type]) => isFade(type) && (target === listened || target === document.body)
          )
          .map(([target, type, handler, capture]) => [target, type, handler, capture]);
      expect(fadeCalls(unlisten)).toEqual(expect.arrayContaining(fadeCalls(listen)));
      expect(fadeCalls(unlisten)).toHaveLength(fadeCalls(listen).length);
    }
  );

  /**
   * A control under a wrapper a <head> rule fades. The rule then lifts by an
   * edit to the <style>'s text, which the root's observer never sees (it is in
   * <head>) and the <head> watcher does not hear (it hears a stylesheet
   * removed, not one edited): only a fade-end event can make discovery read
   * the control again.
   */
  const ruleFadedControl = async (parent: HTMLElement = document.body) => {
    const sheet = headSheet('.fading { opacity: 0; }');
    const wrapper = document.createElement('div');
    wrapper.className = 'fading';
    parent.appendChild(wrapper);
    const faded = button('Faded', wrapper);
    const shown = button('Shown');

    render(<Harness />);
    await waitForScan(() => expect(rowOf(shown)).toBeDefined());
    expect(rowOf(faded)).toBeUndefined();

    sheet.textContent = '.fading { opacity: 1; }';
    expect(getComputedStyle(wrapper).opacity).toBe('1');
    return { wrapper, faded };
  };

  it('an animationend on the wrapper registers its control', async () => {
    const { wrapper, faded } = await ruleFadedControl();

    wrapper.dispatchEvent(new Event('animationend', { bubbles: true }));

    await waitForScan(() => expect(rowOf(faded)).toBeDefined());
  });

  it('a transform transitionend does not rescan; an opacity transitionend then does', async () => {
    const { wrapper, faded } = await ruleFadedControl();

    wrapper.dispatchEvent(transitionEnd('transform'));
    await settle();
    expect(rowOf(faded)).toBeUndefined();

    wrapper.dispatchEvent(transitionEnd('opacity'));
    await waitForScan(() => expect(rowOf(faded)).toBeDefined());
  });

  it('a handler below the root that stops the transitionend does not hide it: the listener is in the capture phase', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    container.addEventListener('transitionend', (event) => event.stopPropagation());
    const { wrapper, faded } = await ruleFadedControl(container);

    wrapper.dispatchEvent(transitionEnd('opacity'));

    await waitForScan(() => expect(rowOf(faded)).toBeDefined());
  });
});

describe('useAutoRegister: a callback that throws mid-flush', () => {
  let registry: UIBridgeRegistry;
  const rowOf = (element: HTMLElement) =>
    registry.getAllInteractiveElements().find((e) => e.element === element);

  beforeEach(() => {
    registry = new UIBridgeRegistry();
    mockBridge = makeUIBridgeContextValue({ registry });
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(0, 0, 100, 20)
    );
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  });

  afterEach(() => {
    try {
      cleanup();
    } finally {
      vi.useRealTimers();
      vi.restoreAllMocks();
      mockBridge = null;
      document.body.innerHTML = '';
    }
  });

  it('an onRegister that throws leaves the rest of the batch queued, and the next flush registers it', async () => {
    let throwsLeft = 1;
    const onRegister = () => {
      if (throwsLeft-- > 0) throw new Error('onRegister failed');
    };
    function ThrowingHarness() {
      useAutoRegister({
        enabled: true,
        debounceMs: 0,
        contentDiscovery: CONTENT_OFF,
        mediaDiscovery: MEDIA_OFF,
        onRegister,
      });
      return null;
    }
    const [first, second, third] = ['First', 'Second', 'Third'].map((text) => button(text));

    render(<ThrowingHarness />);
    expect(() => vi.advanceTimersByTime(1)).toThrow('onRegister failed');
    // The first registered, then its callback threw; the other two did not run.
    expect(rowOf(first)).toBeDefined();
    expect(rowOf(second)).toBeUndefined();
    expect(rowOf(third)).toBeUndefined();

    // The next flush (a new control queues one) takes what the throw left.
    const fourth = button('Fourth');
    await Promise.resolve();
    vi.advanceTimersByTime(1);

    for (const control of [second, third, fourth]) expect(rowOf(control)).toBeDefined();
  });
});

describe('useAutoRegister: no registry event is emitted inside a visibility pass', () => {
  let registry: UIBridgeRegistry;
  const rowOf = (element: HTMLElement) =>
    registry.getAllInteractiveElements().find((e) => e.element === element);
  const contentRowOf = (element: HTMLElement) =>
    registry.getAllContentElements().find((e) => e.element === element);

  beforeEach(() => {
    registry = new UIBridgeRegistry();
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

  it('a register or unregister listener never sees a pass memo: a scan, a mutation batch, a content flush', async () => {
    const seen: Array<{ type: string; id: string; memo: unknown }> = [];
    for (const type of ['element:registered', 'element:unregistered'] as const) {
      registry.on<{ id: string }>(type, (event) => {
        seen.push({ type, id: event.data.id, memo: visibilityPassOpacityMemo() });
      });
    }
    const wrapper = document.createElement('div');
    document.body.appendChild(wrapper);
    const inWrapper = button('In wrapper', wrapper);
    const removed = button('Removed');
    const heading = document.createElement('h2');
    heading.textContent = 'A heading';
    document.body.appendChild(heading);

    // The mount scan, then the interactive flush and the content flush.
    render(<Harness discovery />);
    const [wrapperId, removedId, headingId] = await waitForScan(() => {
      expect(rowOf(inWrapper)).toBeDefined();
      expect(rowOf(removed)).toBeDefined();
      expect(contentRowOf(heading)).toBeDefined();
      return [rowOf(inWrapper)!.id, rowOf(removed)!.id, contentRowOf(heading)!.id];
    });

    // A mutation batch: one removal (unregistered in the batch) and one addition.
    removed.remove();
    const added = button('Added');
    const addedId = await waitForScan(() => {
      expect(rowOf(added)).toBeDefined();
      return rowOf(added)!.id;
    });

    // A scan: the route-change reset releases the row a faded wrapper paints
    // away, then rescans.
    wrapper.style.opacity = '0';
    routeChange();
    expect(rowOf(inWrapper)).toBeUndefined();

    const events = seen.map(({ type, id }) => `${type} ${id}`);
    expect(events).toEqual(
      expect.arrayContaining([
        `element:registered ${wrapperId}`,
        `element:registered ${headingId}`,
        `element:unregistered ${removedId}`,
        `element:registered ${addedId}`,
        `element:unregistered ${wrapperId}`,
      ])
    );
    expect(seen.filter(({ memo }) => memo !== undefined)).toEqual([]);
  });
});
