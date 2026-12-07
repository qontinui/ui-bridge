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
import { makeImage } from './media-fixture';
import { waitForScan } from './scan-wait';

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
    mockBridge = { registry } as unknown as UIBridgeContextValue;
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
